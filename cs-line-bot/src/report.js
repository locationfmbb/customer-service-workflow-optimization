import { bkkDayStart, bkkDateTime, businessMinutes } from './time.js';

const DAY = 86400000;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

const STATUS_TH = { open: 'เปิดอยู่', pending_confirm: 'รอสาขายืนยัน', closed: 'ปิดแล้ว' };

export function dailyStats(db, date, cfg, nowMs) {
  const from = bkkDayStart(date);
  const to = from + DAY;
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);

  const resp = one(`SELECT COUNT(*) n, SUM(within_sla) ok, AVG(minutes) avg, MAX(minutes) max
    FROM responses WHERE responded_at >= ? AND responded_at < ?`, from, to);

  const open = all(`SELECT t.*, g.name group_name FROM tickets t LEFT JOIN groups g ON g.group_id = t.group_id
    WHERE t.status <> 'closed' ORDER BY t.id`);
  const waitingOver = open.filter((t) => t.status === 'open' && t.waiting_since && businessMinutes(t.waiting_since, nowMs, cfg) >= cfg.slaMinutes);

  return {
    date,
    newTickets: one('SELECT COUNT(*) n FROM tickets WHERE created_at >= ? AND created_at < ?', from, to).n,
    resolved: one('SELECT COUNT(*) n FROM tickets WHERE resolved_at >= ? AND resolved_at < ?', from, to).n
      + one('SELECT COUNT(*) n FROM tickets WHERE resolved_at IS NULL AND closed_at >= ? AND closed_at < ?', from, to).n,
    closedConfirmed: one('SELECT COUNT(*) n FROM tickets WHERE confirmed = 1 AND closed_at >= ? AND closed_at < ?', from, to).n,
    reopened: one('SELECT COUNT(*) n FROM tickets WHERE confirmed = 0 AND created_at >= ? AND created_at < ?', from, to).n,
    openNow: open.length,
    responses: resp.n,
    withinSla: resp.ok || 0,
    withinSlaPct: pct(resp.ok || 0, resp.n),
    avgResponseMin: round1(resp.avg),
    maxResponseMin: round1(resp.max),
    waitingOverSla: waitingOver.length,
    csatAvg: round1(one('SELECT AVG(csat) a FROM tickets WHERE csat IS NOT NULL AND closed_at >= ? AND closed_at < ?', from, to).a),
    csatCount: one('SELECT COUNT(*) n FROM tickets WHERE csat IS NOT NULL AND closed_at >= ? AND closed_at < ?', from, to).n,
    byCategory: all(`SELECT category, COUNT(*) n FROM tickets WHERE created_at >= ? AND created_at < ?
      GROUP BY category ORDER BY n DESC`, from, to),
    byBranch: all(`SELECT COALESCE(g.name, t.group_id) branch, COUNT(*) n FROM tickets t LEFT JOIN groups g ON g.group_id = t.group_id
      WHERE t.created_at >= ? AND t.created_at < ? GROUP BY branch ORDER BY n DESC`, from, to),
    byStaff: all(`SELECT COALESCE(s.display_name, r.staff_id) staff, COUNT(*) n, SUM(r.within_sla) ok, AVG(r.minutes) avg
      FROM responses r LEFT JOIN staff s ON s.user_id = r.staff_id
      WHERE r.responded_at >= ? AND r.responded_at < ? GROUP BY r.staff_id ORDER BY n DESC`, from, to)
      .map((r) => ({ ...r, pct: pct(r.ok || 0, r.n), avg: round1(r.avg) })),
    open,
  };
}

export function summaryText(s, cfg) {
  const lines = [
    `📊 สรุปงาน CS วันที่ ${s.date}`,
    '',
    `เรื่องใหม่: ${s.newTickets} | แก้เสร็จ: ${s.resolved} | ค้างทั้งหมด: ${s.openNow}`,
    s.responses
      ? `ตอบภายใน ${cfg.slaMinutes} นาที: ${s.withinSla}/${s.responses} (${s.withinSlaPct}%) · เฉลี่ย ${s.avgResponseMin} นาที · นานสุด ${s.maxResponseMin} นาที`
      : 'ยังไม่มีการตอบที่ต้องจับเวลาวันนี้',
    `กำลังรอเกิน ${cfg.slaMinutes} นาทีตอนนี้: ${s.waitingOverSla}`,
  ];
  if (s.csatCount) lines.push(`ความพึงพอใจ: ${s.csatAvg}/5 (${s.csatCount} คะแนน)`);
  if (s.byCategory.length) lines.push('', '📂 ปัญหาตามหมวด', ...s.byCategory.map((r) => `• ${r.category}: ${r.n}`));
  if (s.byBranch.length) lines.push('', '🏪 สาขาที่แจ้งมากสุด', ...s.byBranch.slice(0, 5).map((r) => `• ${r.branch}: ${r.n}`));
  if (s.byStaff.length) lines.push('', '👤 พนักงาน', ...s.byStaff.map((r) => `• ${r.staff}: ตอบ ${r.n} ครั้ง · ทันเวลา ${r.pct}% · เฉลี่ย ${r.avg} นาที`));
  if (s.open.length) {
    lines.push('', `📌 เรื่องค้าง (${s.open.length})`);
    lines.push(...s.open.slice(0, 15).map((t) => `• #${t.id} ${t.group_name || '-'} · ${t.category} · ${STATUS_TH[t.status]}`));
    if (s.open.length > 15) lines.push(`…และอีก ${s.open.length - 15} เรื่อง (ดูใน Dashboard)`);
  }
  return lines.join('\n');
}

export function pendingText(db, cfg, nowMs) {
  const rows = db.prepare(`SELECT t.*, g.name group_name FROM tickets t LEFT JOIN groups g ON g.group_id = t.group_id
    WHERE t.status <> 'closed' ORDER BY t.priority = 'ด่วน' DESC, t.id`).all();
  if (!rows.length) return 'ไม่มีเรื่องค้างค่ะ ✅';
  return [`📌 เรื่องค้าง ${rows.length} เรื่อง`, ...rows.map((t) => {
    const wait = t.waiting_since ? ` · รอตอบ ${Math.floor(businessMinutes(t.waiting_since, nowMs, cfg))} นาที` : '';
    return `#${t.id} ${t.group_name || '-'}${t.priority === 'ด่วน' ? ' 🔴' : ''} · ${t.category} · ${STATUS_TH[t.status]}${wait}\n   ${t.summary}`;
  })].join('\n');
}

// ---------- Dashboard (HTML) ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function dashboardHtml(db, date, cfg, nowMs) {
  const s = dailyStats(db, date, cfg, nowMs);
  const from = bkkDayStart(date);
  const tickets = db.prepare(`SELECT t.*, g.name group_name, s.display_name responder FROM tickets t
    LEFT JOIN groups g ON g.group_id = t.group_id LEFT JOIN staff s ON s.user_id = t.first_responder
    WHERE (t.created_at >= ? AND t.created_at < ?) OR t.status <> 'closed' ORDER BY t.id DESC`).all(from, from + DAY);

  const kpi = (label, value, note = '') => `<div class="kpi"><div class="kl">${esc(label)}</div><div class="kv">${esc(value ?? '–')}</div><div class="kn">${esc(note)}</div></div>`;
  const table = (head, rows) => rows.length
    ? `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<p class="empty">ไม่มีข้อมูล</p>';

  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CS Dashboard ${esc(date)}</title>
<style>
body{font-family:system-ui,"Noto Sans Thai",sans-serif;margin:0;background:#f6f7f9;color:#1f2328}
header{background:#fff;border-bottom:1px solid #e5e7eb;padding:16px 24px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
h1{font-size:20px;margin:0;flex:1}h2{font-size:16px;margin:28px 0 10px}
main{padding:8px 24px 40px;max-width:1200px;margin:auto}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-top:16px}
.kpi{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px}
.kl{font-size:13px;color:#57606a}.kv{font-size:28px;font-weight:600;margin-top:4px}.kn{font-size:12px;color:#8c959f}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:20px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid #eef0f2;text-align:left;vertical-align:top}th{background:#f3f4f6;font-weight:600;font-size:13px}
.empty{color:#8c959f}.tag{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;background:#eef0f2}
.open{background:#fff4e5;color:#9a5b00}.pending_confirm{background:#e8f0fe;color:#1a56db}.closed{background:#e7f6ec;color:#16794a}.bad{color:#c62828;font-weight:600}
a.btn{font-size:14px;text-decoration:none;border:1px solid #d0d7de;padding:6px 12px;border-radius:6px;color:#1f2328;background:#fff}
</style></head><body>
<header><h1>Customer Service Dashboard</h1>
<form method="get"><input type="date" name="date" value="${esc(date)}" onchange="this.form.submit()"></form>
<a class="btn" href="leads">ลีด →</a>
<a class="btn" href="export/tickets.csv?from=${esc(date)}&to=${esc(date)}">ดาวน์โหลด CSV</a></header>
<main>
<div class="kpis">
${kpi('เรื่องใหม่วันนี้', s.newTickets)}
${kpi('แก้เสร็จวันนี้', s.resolved, `สาขายืนยัน ${s.closedConfirmed}`)}
${kpi('ค้างทั้งหมดตอนนี้', s.openNow)}
${kpi(`ตอบภายใน ${cfg.slaMinutes} นาที`, s.withinSlaPct == null ? '–' : `${s.withinSlaPct}%`, `${s.withinSla}/${s.responses} ครั้ง`)}
${kpi('เวลาตอบเฉลี่ย', s.avgResponseMin == null ? '–' : `${s.avgResponseMin} นาที`, s.maxResponseMin == null ? '' : `นานสุด ${s.maxResponseMin} นาที`)}
${kpi('รอเกิน SLA ตอนนี้', s.waitingOverSla)}
${kpi('ความพึงพอใจ', s.csatAvg == null ? '–' : `${s.csatAvg}/5`, `${s.csatCount} คะแนน`)}
</div>
<div class="cols">
<div><h2>ปัญหาตามหมวด</h2>${table(['หมวด', 'จำนวน'], s.byCategory.map((r) => [esc(r.category), r.n]))}</div>
<div><h2>ตามสาขา</h2>${table(['สาขา', 'จำนวน'], s.byBranch.map((r) => [esc(r.branch), r.n]))}</div>
<div><h2>พนักงาน</h2>${table(['ชื่อ', 'ตอบ', 'ทันเวลา', 'เฉลี่ย (นาที)'], s.byStaff.map((r) => [esc(r.staff), r.n, `${r.pct}%`, r.avg]))}</div>
</div>
<h2>ตั๋ววันนี้ + ที่ยังค้าง</h2>
${table(['#', 'สาขา', 'หมวด', 'ความด่วน', 'สรุป', 'สถานะ', 'เปิดเมื่อ', 'ตอบครั้งแรก', 'ผู้ตอบ', 'ปิดเมื่อ', 'คะแนน'], tickets.map((t) => [
    t.id, esc(t.group_name || '-'), esc(t.category), t.priority === 'ด่วน' ? '<span class="bad">ด่วน</span>' : esc(t.priority), esc(t.summary),
    `<span class="tag ${t.status}">${STATUS_TH[t.status]}</span>${t.auto_closed ? ' <span class="tag">ปิดอัตโนมัติ</span>' : ''}${t.reopen_count ? ` <span class="tag">เปิดซ้ำ ${t.reopen_count}</span>` : ''}`,
    esc(bkkDateTime(t.created_at)),
    t.first_response_min == null ? '–' : `<span class="${t.first_response_min > cfg.slaMinutes ? 'bad' : ''}">${t.first_response_min} นาที</span>`,
    esc(t.responder || ''), esc(bkkDateTime(t.closed_at || t.resolved_at)), t.csat ? '⭐'.repeat(t.csat) : '',
  ]))}
<p class="empty">เวลาตอบนับเฉพาะเวลาทำการ · อัปเดต ${esc(bkkDateTime(nowMs))}</p>
</main></body></html>`;
}

export function ticketsCsv(db, fromDate, toDate) {
  const from = bkkDayStart(fromDate);
  const to = bkkDayStart(toDate) + DAY;
  const rows = db.prepare(`SELECT t.*, g.name group_name, s.display_name responder FROM tickets t
    LEFT JOIN groups g ON g.group_id = t.group_id LEFT JOIN staff s ON s.user_id = t.first_responder
    WHERE t.created_at >= ? AND t.created_at < ? ORDER BY t.id`).all(from, to);
  const head = ['เลขที่', 'สาขา', 'ผู้แจ้ง', 'หมวด', 'ความด่วน', 'สรุป', 'ข้อความแรก', 'สถานะ', 'เปิดเมื่อ', 'ตอบครั้งแรก (นาที)', 'ผู้ตอบครั้งแรก',
    'เคยเกิน SLA', 'แก้เสร็จเมื่อ', 'หมายเหตุปิด', 'ปิดเมื่อ', 'สาขายืนยัน', 'ปิดอัตโนมัติ', 'เปิดซ้ำ', 'คะแนน'];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map((t) => [t.id, t.group_name, t.opened_by_name, t.category, t.priority, t.summary, t.first_message, STATUS_TH[t.status],
    bkkDateTime(t.created_at), t.first_response_min, t.responder, t.sla_breached_ever ? 'ใช่' : '', bkkDateTime(t.resolved_at), t.close_note,
    bkkDateTime(t.closed_at), t.confirmed === 1 ? 'ใช่' : t.confirmed === 0 ? 'ไม่' : '', t.auto_closed ? 'ใช่' : '', t.reopen_count, t.csat].map(cell).join(','));
  return `﻿${[head.map(cell).join(','), ...lines].join('\r\n')}`; // BOM ให้ Excel อ่านภาษาไทยถูก
}
