import { bkkDayStart, bkkDateTime, businessMinutes } from './time.js';

const DAY = 86400000;
const STATUS = { new: 'ใหม่ ยังไม่ติดต่อ', contacted: 'โทรแล้ว', meeting: 'นัดคุยแล้ว', won: 'ปิดการขาย', lost: 'ไม่สนใจ/ติดต่อไม่ได้', invalid: 'ข้อมูลผิด/ซ้ำ' };
const SRC = { facebook: 'Facebook', instagram: 'Instagram', tiktok: 'TikTok', website: 'เว็บไซต์', line: 'LINE', phone: 'โทรศัพท์', manual: 'บันทึกเอง', other: 'อื่นๆ' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function countBy(rows, key) {
  const m = new Map();
  for (const r of rows) m.set(key(r), (m.get(key(r)) || 0) + 1);
  return [...m.entries()].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n);
}

export function leadStats(db, fromDate, toDate, cfg, nowMs) {
  const from = bkkDayStart(fromDate);
  const to = bkkDayStart(toDate) + DAY;
  const rows = db.prepare('SELECT * FROM leads WHERE received_at >= ? AND received_at < ? ORDER BY id DESC').all(from, to);
  const real = rows.filter((l) => !l.duplicate_of && l.status !== 'invalid');
  const contacted = real.filter((l) => l.contacted_at);
  const mins = contacted.map((l) => businessMinutes(l.received_at, l.contacted_at, cfg));
  const within = mins.filter((m) => m <= cfg.leadFollowupMinutes).length;
  return {
    fromDate, toDate, rows,
    total: rows.length,
    unique: real.length,
    duplicates: rows.filter((l) => l.duplicate_of).length,
    contacted: contacted.length,
    contactedPct: real.length ? Math.round((contacted.length / real.length) * 100) : null,
    withinFollowup: within,
    avgContactMin: mins.length ? Math.round((mins.reduce((a, b) => a + b, 0) / mins.length) * 10) / 10 : null,
    meeting: real.filter((l) => ['meeting', 'won'].includes(l.status)).length,
    won: real.filter((l) => l.status === 'won').length,
    bySource: countBy(rows, (l) => SRC[l.source] || l.source),
    byType: countBy(rows, (l) => l.lead_type),
    byStatus: countBy(rows, (l) => STATUS[l.status]),
    byLocation: countBy(real.filter((l) => l.location), (l) => l.location.split(/[,\n]/)[0].trim()).slice(0, 10),
    pendingNow: db.prepare("SELECT * FROM leads WHERE status = 'new' AND duplicate_of IS NULL ORDER BY id").all()
      .map((l) => ({ ...l, waitMin: Math.floor(businessMinutes(l.received_at, nowMs, cfg)) })),
  };
}

export function leadDigestText(s, cfg) {
  const range = s.fromDate === s.toDate ? s.fromDate : `${s.fromDate} ถึง ${s.toDate}`;
  const lines = [`🎯 สรุปลีด ${range}`, '', `ลีดเข้า: ${s.total} (ไม่ซ้ำ ${s.unique}${s.duplicates ? ` · ซ้ำ ${s.duplicates}` : ''})`];
  if (s.unique) {
    lines.push(`ติดต่อแล้ว: ${s.contacted}/${s.unique} (${s.contactedPct}%)${s.avgContactMin != null ? ` · เฉลี่ย ${s.avgContactMin} นาที` : ''}`);
    lines.push(`ติดต่อภายใน ${cfg.leadFollowupMinutes} นาที: ${s.withinFollowup} · นัดคุย: ${s.meeting} · ปิดการขาย: ${s.won}`);
  }
  if (s.byType.length) lines.push('', '📂 ประเภท', ...s.byType.map((r) => `• ${r.k}: ${r.n}`));
  if (s.bySource.length) lines.push('', '📣 ช่องทาง', ...s.bySource.map((r) => `• ${r.k}: ${r.n}`));
  if (s.byLocation.length) lines.push('', '📍 ทำเลที่สนใจ', ...s.byLocation.slice(0, 5).map((r) => `• ${r.k}: ${r.n}`));
  if (s.pendingNow.length) {
    lines.push('', `⏳ ยังไม่มีใครติดต่อ (${s.pendingNow.length})`);
    lines.push(...s.pendingNow.slice(0, 15).map((l) => `• #${l.id} ${l.name || '-'} ${l.phone || ''} · ${l.location || '-'}`));
    if (s.pendingNow.length > 15) lines.push(`…และอีก ${s.pendingNow.length - 15} รายการ`);
  }
  return lines.join('\n');
}

export function leadsDashboardHtml(s, cfg) {
  const kpi = (label, value, note = '') => `<div class="kpi"><div class="kl">${esc(label)}</div><div class="kv">${esc(value ?? '–')}</div><div class="kn">${esc(note)}</div></div>`;
  const table = (head, rows) => rows.length
    ? `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<p class="empty">ไม่มีข้อมูล</p>';
  const mini = (rows) => table(['', 'จำนวน'], rows.map((r) => [esc(r.k), r.n]));
  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Leads ${esc(s.fromDate)} – ${esc(s.toDate)}</title>
<style>
body{font-family:system-ui,"Noto Sans Thai",sans-serif;margin:0;background:#f6f7f9;color:#1f2328}
header{background:#fff;border-bottom:1px solid #e5e7eb;padding:16px 24px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
h1{font-size:20px;margin:0;flex:1}h2{font-size:16px;margin:28px 0 10px}nav a{margin-right:12px;color:#1a56db;text-decoration:none;font-size:14px}
main{padding:8px 24px 40px;max-width:1280px;margin:auto}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-top:16px}
.kpi{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px}.kl{font-size:13px;color:#57606a}.kv{font-size:28px;font-weight:600;margin-top:4px}.kn{font-size:12px;color:#8c959f}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:20px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid #eef0f2;text-align:left;vertical-align:top}th{background:#f3f4f6;font-weight:600;font-size:13px}
.empty{color:#8c959f}.tag{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;background:#eef0f2}
.new{background:#fff4e5;color:#9a5b00}.contacted,.meeting{background:#e8f0fe;color:#1a56db}.won{background:#e7f6ec;color:#16794a}.lost,.invalid{background:#f3f4f6;color:#57606a}.bad{color:#c62828;font-weight:600}
a.btn,button{font-size:14px;text-decoration:none;border:1px solid #d0d7de;padding:6px 12px;border-radius:6px;color:#1f2328;background:#fff;cursor:pointer}
.import{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:14px}
</style></head><body>
<header><h1>ลีดผู้สนใจ (แฟรนไชส์ / Catering)</h1>
<nav><a href="dashboard">← งาน CS</a></nav>
<form method="get">จาก <input type="date" name="from" value="${esc(s.fromDate)}"> ถึง <input type="date" name="to" value="${esc(s.toDate)}"> <button>ดู</button></form>
<a class="btn" href="export/leads.csv?from=${esc(s.fromDate)}&to=${esc(s.toDate)}">ดาวน์โหลด Excel (CSV)</a></header>
<main>
<div class="kpis">
${kpi('ลีดเข้า', s.total, `ไม่ซ้ำ ${s.unique} · ซ้ำ ${s.duplicates}`)}
${kpi('ติดต่อแล้ว', s.contactedPct == null ? '–' : `${s.contactedPct}%`, `${s.contacted}/${s.unique} ราย`)}
${kpi('เวลาติดต่อเฉลี่ย', s.avgContactMin == null ? '–' : `${s.avgContactMin} นาที`, `ภายใน ${cfg.leadFollowupMinutes} นาที: ${s.withinFollowup} ราย`)}
${kpi('นัดคุย', s.meeting)}
${kpi('ปิดการขาย', s.won)}
${kpi('ยังไม่มีใครติดต่อ (ตอนนี้)', s.pendingNow.length)}
</div>
<div class="cols">
<div><h2>ช่องทาง</h2>${mini(s.bySource)}</div>
<div><h2>ประเภท</h2>${mini(s.byType)}</div>
<div><h2>สถานะ</h2>${mini(s.byStatus)}</div>
<div><h2>ทำเลที่สนใจ</h2>${mini(s.byLocation)}</div>
</div>
<h2>รายชื่อลีด</h2>
${table(['#', 'เข้ามา', 'ประเภท', 'ช่องทาง', 'ชื่อ', 'เบอร์', 'ทำเล', 'ฟอร์ม/แคมเปญ', 'สถานะ', 'ผู้ติดตาม', 'ติดต่อภายใน', 'หมายเหตุ'], s.rows.map((l) => {
    const m = l.contacted_at ? Math.round(businessMinutes(l.received_at, l.contacted_at, cfg)) : null;
    return [l.id, esc(bkkDateTime(l.created_at)), esc(l.lead_type), esc(SRC[l.source] || l.source), esc(l.name), esc(l.phone), esc(l.location),
      esc([l.form_name, l.campaign].filter(Boolean).join(' / ')),
      `<span class="tag ${l.status}">${STATUS[l.status]}</span>${l.duplicate_of ? ` <span class="tag">ซ้ำกับ #${l.duplicate_of}</span>` : ''}`,
      esc(l.status_by || ''), m == null ? '–' : `<span class="${m > cfg.leadFollowupMinutes ? 'bad' : ''}">${m} นาที</span>`, esc(l.note || '').replace(/\n/g, '<br>')];
  }))}
<h2>นำเข้าลีดจากไฟล์ CSV</h2>
<div class="import">
<span>ไฟล์ที่ดาวน์โหลดจาก Meta Leads Center / TikTok Leads / Google Form</span>
<select id="src"><option value="facebook">Facebook</option><option value="instagram">Instagram</option><option value="tiktok">TikTok</option><option value="website">เว็บไซต์</option><option value="other">อื่นๆ</option></select>
<label><input type="checkbox" id="notify"> ส่งเข้า LINE ด้วย</label>
<input type="file" id="file" accept=".csv,.tsv,text/csv"><button id="go">นำเข้า</button><span id="msg"></span>
</div>
<p class="empty">เวลาติดต่อนับเฉพาะเวลาทำการ</p>
</main>
<script>
document.getElementById('go').onclick = async () => {
  const f = document.getElementById('file').files[0];
  const msg = document.getElementById('msg');
  if (!f) { msg.textContent = 'เลือกไฟล์ก่อน'; return; }
  msg.textContent = 'กำลังนำเข้า…';
  const q = new URLSearchParams({ source: document.getElementById('src').value, notify: document.getElementById('notify').checked ? '1' : '0' });
  const res = await fetch('leads/import?' + q, { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await f.text() });
  const r = await res.json();
  msg.textContent = res.ok ? 'นำเข้าใหม่ ' + r.created + ' ราย · มีอยู่แล้ว ' + r.skipped + ' · ข้อมูลไม่พอ ' + r.invalid : (r.error || 'ผิดพลาด');
  if (res.ok) setTimeout(() => location.reload(), 1500);
};
</script>
</body></html>`;
}

export function leadsCsv(s, cfg) {
  const head = ['เลขที่', 'วันที่เข้ามา', 'ประเภท', 'ช่องทาง', 'ชื่อ', 'เบอร์โทร', 'ทำเลที่สนใจ', 'อีเมล', 'งบประมาณ', 'ฟอร์ม', 'แคมเปญ', 'สถานะ', 'ผู้ติดตาม', 'ติดต่อครั้งแรก', 'ติดต่อภายใน (นาที)', 'ซ้ำกับ', 'หมายเหตุ'];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [...s.rows].reverse().map((l) => [l.id, bkkDateTime(l.created_at), l.lead_type, SRC[l.source] || l.source, l.name, l.phone ? `="${l.phone}"` : '',
    l.location, l.email, l.budget, l.form_name, l.campaign, STATUS[l.status], l.status_by, bkkDateTime(l.contacted_at),
    l.contacted_at ? Math.round(businessMinutes(l.received_at, l.contacted_at, cfg)) : '', l.duplicate_of ? `#${l.duplicate_of}` : '', l.note].map(cell).join(','));
  return `﻿${[head.map(cell).join(','), ...lines].join('\r\n')}`;
}
