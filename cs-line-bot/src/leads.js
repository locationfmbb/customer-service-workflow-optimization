import { text } from './line.js';
import { businessMinutes, bkkDate, bkkTime, bkkDateTime, bkkDayStart } from './time.js';
import { kvGet, kvSet } from './db.js';
import { leadStats, leadDigestText } from './leadReport.js';

export const LEAD_STATUS = {
  new: 'ใหม่ ยังไม่ติดต่อ',
  contacted: 'โทรแล้ว',
  meeting: 'นัดคุยแล้ว',
  won: 'ปิดการขาย',
  lost: 'ไม่สนใจ/ติดต่อไม่ได้',
  invalid: 'ข้อมูลผิด/ซ้ำ',
};
const STATUS_WORDS = [
  [/^(โทรแล้ว|ติดต่อแล้ว|contacted)$/i, 'contacted'],
  [/^(นัด|นัดแล้ว|นัดคุย|นัดคุยแล้ว|meeting)$/i, 'meeting'],
  [/^(ปิดการขาย|ปิดได้|ขายได้|won)$/i, 'won'],
  [/^(ไม่สนใจ|ติดต่อไม่ได้|lost)$/i, 'lost'],
  [/^(ข้อมูลผิด|ซ้ำ|invalid)$/i, 'invalid'],
  [/^(ใหม่|new)$/i, 'new'],
];
export const SOURCE_LABEL = {
  facebook: 'Facebook', instagram: 'Instagram', tiktok: 'TikTok', website: 'เว็บไซต์', line: 'LINE', phone: 'โทรศัพท์', manual: 'บันทึกเอง', other: 'อื่นๆ',
};

export function normalizePhone(v) {
  if (!v) return '';
  let d = String(v).replace(/[^\d+]/g, '');
  if (d.startsWith('+66')) d = `0${d.slice(3)}`;
  else if (d.startsWith('66') && d.length === 11) d = `0${d.slice(2)}`;
  return d.replace(/\+/g, '');
}

export function normalizeSource(v) {
  const s = String(v || '').toLowerCase();
  if (/^(ig|instagram)/.test(s) || s.includes('instagram')) return 'instagram';
  if (/^(fb|facebook|meta)/.test(s) || s.includes('facebook')) return 'facebook';
  if (s.includes('tiktok') || s === 'tt') return 'tiktok';
  if (s.includes('line') || s.includes('ไลน์')) return 'line';
  if (s.includes('web') || s.includes('เว็บ') || s.includes('site')) return 'website';
  if (s.includes('โทร') || s.includes('phone') || s.includes('call')) return 'phone';
  if (s === 'manual') return 'manual';
  return s ? 'other' : 'other';
}

/**
 * แปลงฟิลด์จากฟอร์มต่างๆ (Meta, TikTok, เว็บ, CSV) ให้เป็นรูปแบบเดียวกัน
 * ชื่อฟิลด์ที่ไม่รู้จักจะเก็บไว้ใน note เพื่อไม่ให้ข้อมูลหาย
 */
export function normalizeFields(fields) {
  const out = { name: '', phone: '', email: '', location: '', budget: '', type: '', notes: [] };
  let first = '';
  let last = '';
  for (const [rawKey, rawVal] of Object.entries(fields || {})) {
    const value = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal ?? '').trim();
    if (!value) continue;
    const k = rawKey.trim().toLowerCase();
    if (/^(id|lead_?id|created_?time|created_?at|date|วันที่|form_?id|ad_?id|source|ช่องทาง|platform|form_?name|campaign(_?name)?|ad_?name)$/.test(k)) continue;
    if (/phone|tel|mobile|เบอร์|โทรศัพท์/.test(k)) out.phone ||= value;
    else if (/e-?mail|อีเมล/.test(k)) out.email ||= value;
    else if (/location|province|city|area|จังหวัด|ทำเล|พื้นที่|อำเภอ|เขต|ย่าน/.test(k)) out.location = out.location ? `${out.location}, ${value}` : value;
    else if (/budget|งบ/.test(k)) out.budget ||= value;
    else if (/^first_?name$|^ชื่อจริง$/.test(k)) first = value;
    else if (/^last_?name$|^นามสกุล$/.test(k)) last = value;
    else if (/^(full_?name|name|customer_?name|ชื่อ|ชื่อ-?นามสกุล|ชื่อ นามสกุล|ชื่อผู้ติดต่อ)$/.test(k)) out.name ||= value;
    else if (/^(type|lead_?type|ประเภท|interest|สนใจ|บริการที่สนใจ|ความสนใจ)$/.test(k)) out.type ||= value;
    else out.notes.push(`${rawKey.trim()}: ${value}`);
  }
  if (!out.name && (first || last)) out.name = `${first} ${last}`.trim();
  out.phone = normalizePhone(out.phone);
  return out;
}

const CATERING = /catering|จัดเลี้ยง|เคเทอริ่ง|แคเทอริ่ง|snack ?box|สแน็คบ็อกซ์|coffee ?break|อาหารว่าง|เบรก|งานเลี้ยง|บุฟเฟ่ต์/i;
const FRANCHISE = /franchise|แฟรนไชส์|เปิดร้าน|เปิดสาขา|ลงทุน/i;
export function detectType(...texts) {
  const t = texts.filter(Boolean).join(' ');
  if (CATERING.test(t)) return 'Catering';
  if (FRANCHISE.test(t)) return 'แฟรนไชส์';
  return 'แฟรนไชส์'; // ช่องทางหลักของบริษัทคือแฟรนไชส์
}

export function createLeadService({ db, line, cfg, meta = null, now = Date.now, log = console }) {
  const q = {
    lead: db.prepare('SELECT * FROM leads WHERE id = ?'),
    byExternal: db.prepare('SELECT * FROM leads WHERE external_id = ?'),
    dupe: db.prepare('SELECT * FROM leads WHERE phone = ? AND phone <> \'\' AND id <> ? AND received_at >= ? ORDER BY id LIMIT 1'),
    salesGroup: db.prepare("SELECT * FROM groups WHERE type = 'sales' AND active = 1 ORDER BY joined_at LIMIT 1"),
    internalGroup: db.prepare("SELECT * FROM groups WHERE type = 'internal' AND active = 1 ORDER BY joined_at LIMIT 1"),
  };
  const target = () => q.salesGroup.get() || q.internalGroup.get();

  async function push(messages) {
    const g = target();
    if (!g) return log.warn('[ยังไม่ได้ตั้งกลุ่มขาย/กลุ่มทีม] ไม่ได้ส่งลีดเข้า LINE');
    try {
      await line.push(g.group_id, messages);
    } catch (err) {
      log.error(`ส่งลีดเข้ากลุ่มไม่สำเร็จ: ${err.message}`);
    }
  }

  async function safeReply(token, messages) {
    if (!token) return;
    try {
      await line.reply(token, messages);
    } catch (err) {
      log.error(`ตอบกลับไม่สำเร็จ: ${err.message}`);
    }
  }

  async function nameOf(groupId, userId) {
    if (!userId) return 'ไม่ทราบชื่อ';
    const s = db.prepare('SELECT display_name FROM staff WHERE user_id = ?').get(userId);
    if (s?.display_name) return s.display_name;
    try {
      return (await line.memberProfile(groupId, userId))?.displayName || `user-${userId.slice(-6)}`;
    } catch {
      return `user-${userId.slice(-6)}`;
    }
  }

  /**
   * รับลีดเข้าระบบ (จากทุกช่องทาง)
   * input: { externalId?, source, fields: {..}, formName?, campaign?, createdAt?, raw?, notify? }
   */
  async function ingest(input) {
    if (input.externalId) {
      const existing = q.byExternal.get(String(input.externalId));
      if (existing) return { lead: existing, created: false };
    }
    const f = normalizeFields(input.fields);
    if (!f.name && !f.phone && !f.email) return { lead: null, created: false, error: 'ไม่มีชื่อ เบอร์ หรืออีเมล' };
    const at = now();
    const source = normalizeSource(input.source);
    const type = f.type && (CATERING.test(f.type) || FRANCHISE.test(f.type))
      ? detectType(f.type)
      : detectType(input.formName, input.campaign, f.type, ...f.notes);
    const createdAt = Number.isFinite(input.createdAt) ? input.createdAt : at;
    const r = db.prepare(`INSERT INTO leads (external_id, source, lead_type, name, phone, email, location, budget, note,
        form_name, campaign, created_at, received_at, status, raw)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)`).run(
      input.externalId ? String(input.externalId) : null, source, type, f.name, f.phone, f.email, f.location, f.budget,
      f.notes.join('\n'), input.formName || null, input.campaign || null, createdAt, at, input.raw ? JSON.stringify(input.raw) : null,
    );
    const id = Number(r.lastInsertRowid);
    const dupe = f.phone ? q.dupe.get(f.phone, id, at - cfg.leadDuplicateDays * 86400000) : null;
    if (dupe) db.prepare('UPDATE leads SET duplicate_of = ? WHERE id = ?').run(dupe.id, id);
    const lead = q.lead.get(id);
    if (input.notify !== false) await push(leadCard(lead, dupe));
    return { lead, created: true, duplicateOf: dupe?.id ?? null };
  }

  function leadCard(l, dupe) {
    const row = (label, value) => ({
      type: 'box', layout: 'baseline', spacing: 'sm',
      contents: [
        { type: 'text', text: label, size: 'sm', color: '#8c8c8c', flex: 2 },
        { type: 'text', text: value || '-', size: 'sm', wrap: true, flex: 5 },
      ],
    });
    const color = l.lead_type === 'Catering' ? '#b45309' : '#1d4ed8';
    const body = [
      row('ชื่อ', l.name),
      row('เบอร์', l.phone),
      row('ทำเล', l.location),
      row('ช่องทาง', SOURCE_LABEL[l.source] || l.source),
    ];
    if (l.form_name || l.campaign) body.push(row('ฟอร์ม', [l.form_name, l.campaign].filter(Boolean).join(' / ')));
    if (l.budget) body.push(row('งบ', l.budget));
    if (l.email) body.push(row('อีเมล', l.email));
    if (l.note) body.push(row('อื่นๆ', l.note.slice(0, 300)));
    body.push(row('เข้ามา', bkkDateTime(l.created_at)));
    if (dupe) {
      body.push({ type: 'text', text: `⚠️ เบอร์ซ้ำกับลีด #${dupe.id} (${bkkDate(dupe.received_at)} · ${LEAD_STATUS[dupe.status]})`, size: 'sm', color: '#c62828', wrap: true, margin: 'md' });
    }
    const btn = (label, s, style = 'secondary') => ({ type: 'button', style, height: 'sm', action: { type: 'postback', label, data: `a=lead&id=${l.id}&s=${s}` } });
    const footer = [btn('โทรแล้ว', 'contacted', 'primary'), btn('นัดคุยแล้ว', 'meeting'), btn('ไม่สนใจ/ติดต่อไม่ได้', 'lost')];
    if (l.phone) footer.unshift({ type: 'button', style: 'link', height: 'sm', action: { type: 'uri', label: `📞 โทร ${l.phone}`, uri: `tel:${l.phone}` } });
    return {
      type: 'flex',
      altText: `ลีด${l.lead_type}ใหม่ #${l.id}: ${l.name || ''} ${l.phone || ''} ${l.location || ''}`.trim(),
      contents: {
        type: 'bubble',
        header: { type: 'box', layout: 'vertical', backgroundColor: color, paddingAll: '12px',
          contents: [{ type: 'text', text: `🆕 ลีด${l.lead_type} #${l.id}`, color: '#ffffff', weight: 'bold' }] },
        body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: body },
        footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: footer },
      },
    };
  }

  function setStatus(id, status, userId, userName, note, at) {
    const l = q.lead.get(id);
    if (!l) return null;
    const fields = { status, status_by: userName, status_at: at };
    if (!l.contacted_at && status !== 'new' && status !== 'invalid') Object.assign(fields, { contacted_at: at, contacted_by: userName });
    if (note) fields.note = l.note ? `${l.note}\n[${bkkDateTime(at)} ${userName}] ${note}` : `[${bkkDateTime(at)} ${userName}] ${note}`;
    const keys = Object.keys(fields);
    db.prepare(`UPDATE leads SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
    return q.lead.get(id);
  }

  async function handlePostback(event) {
    const p = new URLSearchParams(event.postback?.data || '');
    const id = Number(p.get('id'));
    const s = p.get('s');
    if (!LEAD_STATUS[s]) return;
    const at = event.timestamp || now();
    const userName = await nameOf(event.source.groupId, event.source.userId);
    const l = setStatus(id, s, event.source.userId, userName, null, at);
    if (!l) return;
    return safeReply(event.replyToken, text(`ลีด #${l.id} ${l.name || ''}: ${LEAD_STATUS[s]} (โดย ${userName})`));
  }

  /** แยกข้อความ "#lead ชื่อ, เบอร์, ทำเล, ช่องทาง" */
  function parseManual(body) {
    const parts = body.split(/[,\n|/]+/).map((s) => s.trim()).filter(Boolean);
    const fields = {};
    let source = 'manual';
    const rest = [];
    for (const p of parts) {
      if (!fields.phone && /^[+\d][\d\s-]{7,}$/.test(p)) fields.phone = p;
      else if (/^(fb|facebook|ig|instagram|tiktok|line|ไลน์|เว็บ|website|โทร|โทรเข้า|inbox)$/i.test(p)) source = p === 'inbox' ? 'manual' : p;
      else if (/^(catering|แคเทอริ่ง|จัดเลี้ยง|แฟรนไชส์|franchise)$/i.test(p)) fields.type = p;
      else rest.push(p);
    }
    if (rest[0]) fields.name = rest[0];
    if (rest[1]) fields.location = rest[1];
    if (rest.length > 2) fields.note = rest.slice(2).join(', ');
    return { fields, source };
  }

  const HELP = `คำสั่งลีด
#lead ชื่อ, เบอร์, ทำเล, ช่องทาง – บันทึกลีดจากแชท/โทร
   เช่น #lead คุณเอ, 081-234-5678, บางนา, ig
#ลีดค้าง – ลีดที่ยังไม่ติดต่อ/กำลังคุย
#ลีด 12 ปิดการขาย [หมายเหตุ] – อัปเดตสถานะ
   (โทรแล้ว / นัดคุย / ปิดการขาย / ไม่สนใจ / ข้อมูลผิด)
#สรุปลีด [YYYY-MM-DD] – สรุปลีดรายวัน`;

  /** คืน true ถ้าเป็นคำสั่งเรื่องลีดและจัดการแล้ว */
  async function handleCommand(event, cmd) {
    const reply = (t) => safeReply(event.replyToken, typeof t === 'string' ? text(t) : t);
    const at = event.timestamp || now();
    const m = cmd.match(/^#(lead|ลีด|ลีดใหม่)\s+([\s\S]+)$/i);
    if (m && !/^\d+\s/.test(m[2].trim()) && !/^\d+$/.test(m[2].trim())) {
      const { fields, source } = parseManual(m[2]);
      const userName = await nameOf(event.source.groupId, event.source.userId);
      const res = await ingest({ source, fields: { ...fields, บันทึกโดย: userName }, notify: false });
      if (!res.lead) { await reply(`บันทึกไม่ได้: ${res.error}\n\n${HELP}`); return true; }
      await reply(leadCard(res.lead, res.duplicateOf ? q.lead.get(res.duplicateOf) : null));
      return true;
    }
    const s = cmd.match(/^#ลีด\s+#?(\d+)\s+(\S+)\s*([\s\S]*)$/);
    if (s) {
      const status = STATUS_WORDS.find(([re]) => re.test(s[2]))?.[1];
      if (!status) { await reply(`ไม่รู้จักสถานะ "${s[2]}"\nใช้: โทรแล้ว / นัดคุย / ปิดการขาย / ไม่สนใจ / ข้อมูลผิด`); return true; }
      const userName = await nameOf(event.source.groupId, event.source.userId);
      const l = setStatus(Number(s[1]), status, event.source.userId, userName, s[3].trim(), at);
      await reply(l ? `ลีด #${l.id} ${l.name || ''}: ${LEAD_STATUS[status]} ✅` : `ไม่พบลีด #${s[1]}`);
      return true;
    }
    if (/^#ลีดค้าง$/.test(cmd) || /^#ลีด$/.test(cmd)) {
      const rows = db.prepare("SELECT * FROM leads WHERE status IN ('new','contacted','meeting') ORDER BY status = 'new' DESC, id DESC LIMIT 40").all();
      if (!rows.length) { await reply('ไม่มีลีดค้างค่ะ ✅'); return true; }
      await reply(rows.map((l) => `#${l.id} [${LEAD_STATUS[l.status]}] ${l.name || '-'} ${l.phone || ''} · ${l.location || '-'} · ${SOURCE_LABEL[l.source]}${l.status === 'new' ? ` · รอ ${Math.floor(businessMinutes(l.received_at, at, cfg))} นาที` : ''}`).join('\n'));
      return true;
    }
    const d = cmd.match(/^#สรุปลีด\s*(\d{4}-\d{2}-\d{2})?$/);
    if (d) { await reply(leadDigestText(leadStats(db, d[1] || bkkDate(at), d[1] || bkkDate(at), cfg, at), cfg)); return true; }
    if (/^#(ช่วยเหลือ|help)$/i.test(cmd)) { await reply(HELP); return true; }
    return false;
  }

  /** ข้อความในกลุ่มขาย: สนใจเฉพาะคำสั่ง */
  async function handleGroupMessage(event, cmd) {
    if (cmd) await handleCommand(event, cmd);
  }

  // ---------- Meta Lead Ads webhook ----------
  async function handleMetaWebhook(body) {
    const results = [];
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        if (change.field !== 'leadgen' || !change.value?.leadgen_id) continue;
        const v = change.value;
        if (q.byExternal.get(`meta:${v.leadgen_id}`)) continue;
        if (!meta) { log.error('ได้รับลีดจาก Meta แต่ยังไม่ได้ตั้ง META_PAGE_ACCESS_TOKEN'); continue; }
        try {
          const lead = await meta.getLead(v.leadgen_id);
          const fields = Object.fromEntries((lead.field_data || []).map((f) => [f.name, f.values]));
          const formName = await meta.getFormName(lead.form_id || v.form_id);
          results.push(await ingest({
            externalId: `meta:${v.leadgen_id}`,
            source: lead.platform === 'ig' ? 'instagram' : 'facebook',
            fields,
            formName,
            campaign: lead.campaign_name || lead.ad_name || null,
            createdAt: lead.created_time ? Date.parse(lead.created_time) : (v.created_time ? v.created_time * 1000 : undefined),
            raw: lead,
          }));
        } catch (err) {
          log.error(`ดึงลีด ${v.leadgen_id} จาก Meta ไม่สำเร็จ: ${err.message}`);
        }
      }
    }
    return results;
  }

  // ---------- งานตามเวลา ----------
  async function tick(at = now()) {
    // เตือนลีดที่ยังไม่มีใครติดต่อ (นับเฉพาะเวลาทำการ)
    const pending = db.prepare("SELECT * FROM leads WHERE status = 'new' AND reminded = 0 AND (duplicate_of IS NULL)").all()
      .filter((l) => businessMinutes(l.received_at, at, cfg) >= cfg.leadFollowupMinutes);
    if (pending.length) {
      db.prepare(`UPDATE leads SET reminded = 1 WHERE id IN (${pending.map(() => '?').join(',')})`).run(...pending.map((l) => l.id));
      await push(text(`⏰ ลีดยังไม่มีใครติดต่อเกิน ${cfg.leadFollowupMinutes} นาที (${pending.length})\n${pending.map((l) =>
        `#${l.id} ${l.name || '-'} ${l.phone || ''} · ${l.location || '-'} · ${SOURCE_LABEL[l.source]}`).join('\n')}\n\nกดปุ่มในการ์ดลีด หรือพิมพ์ #ลีด <เลข> โทรแล้ว`));
    }
    // สรุปลีดของเมื่อวาน ส่งตอนเช้า
    const today = bkkDate(at);
    const weekday = new Date(at + 7 * 3600000).getUTCDay();
    if (cfg.workDays.includes(weekday) && bkkTime(at) >= cfg.leadDigestTime && kvGet(db, 'last_lead_digest') !== today) {
      kvSet(db, 'last_lead_digest', today);
      const y = bkkDate(bkkDayStart(today) - 1);
      await push(text(leadDigestText(leadStats(db, y, y, cfg, at), cfg)));
    }
    return { reminded: pending.length };
  }

  return { ingest, handlePostback, handleCommand, handleGroupMessage, handleMetaWebhook, tick, leadCard };
}
