import { text } from './line.js';
import { businessMinutes, bkkDate, bkkTime } from './time.js';
import { kvGet, kvSet } from './db.js';
import { dailyStats, summaryText, pendingText } from './report.js';

// ข้อความสั้นๆ ที่ไม่ต้องเปิดตั๋ว/ไม่ต้องจับเวลา เช่น "ขอบคุณค่ะ" "รับทราบ" สติกเกอร์
const TRIVIAL = /^(ขอบคุณ|ขอบใจ|ขอบพระคุณ|thank|ok|okay|โอเค|ค่ะ|คะ|ครับ|คับ|จ้า|จ้ะ|รับทราบ|ทราบแล้ว|ได้ค่ะ|ได้ครับ|ได้เลย|เรียบร้อย|เรียบร้อยแล้ว|ดีค่ะ|ดีครับ|👍|🙏|🙇|❤️|😊)/i;

export function isTrivial(type, body) {
  if (type === 'sticker') return true;
  if (type !== 'text') return false;
  const t = (body || '').trim();
  return t.length === 0 || (t.length <= 25 && TRIVIAL.test(t));
}

function describeMessage(m) {
  switch (m.type) {
    case 'text': return m.text;
    case 'image': return '[รูปภาพ]';
    case 'video': return '[วิดีโอ]';
    case 'audio': return '[ข้อความเสียง]';
    case 'file': return `[ไฟล์] ${m.fileName || ''}`.trim();
    case 'sticker': return '[สติกเกอร์]';
    case 'location': return `[ตำแหน่ง] ${m.address || m.title || ''}`.trim();
    default: return `[${m.type}]`;
  }
}

const HELP_FRANCHISE = `คำสั่งสำหรับพนักงาน (พิมพ์ในกลุ่มสาขา)
#ปิด [หมายเหตุ] – แก้ปัญหาเสร็จ ให้สาขากดยืนยัน
#เปิด [หัวข้อ] – เปิดตั๋วเอง (เช่น เรื่องที่รับทางโทรศัพท์)
#ตั๋ว – ดูตั๋วที่ยังไม่ปิดของกลุ่มนี้`;

const HELP_INTERNAL = `คำสั่งในกลุ่มทีม CS
#ลงทะเบียน – ลงทะเบียนตัวเองเป็นพนักงาน CS
#ลงทะเบียนหัวหน้า [รหัส] – ลงทะเบียนเป็นหัวหน้า
#ยกเลิกพนักงาน – ยกเลิกการลงทะเบียนของตัวเอง
#พนักงาน – รายชื่อพนักงานที่ลงทะเบียน
#ค้าง – ตั๋วที่ยังไม่ปิดทั้งหมด
#สรุป [YYYY-MM-DD] – สรุปประจำวัน (ไม่ใส่ = วันนี้)`;

export function createBot({ db, line, classifier, cfg, leads = null, now = Date.now, log = console }) {
  const nameCache = new Map();

  // ---------- helpers ----------
  const q = {
    group: db.prepare('SELECT * FROM groups WHERE group_id = ?'),
    internalGroup: db.prepare("SELECT * FROM groups WHERE type = 'internal' AND active = 1 ORDER BY joined_at LIMIT 1"),
    staff: db.prepare('SELECT * FROM staff WHERE user_id = ?'),
    activeTicket: db.prepare("SELECT * FROM tickets WHERE group_id = ? AND status IN ('open','pending_confirm') ORDER BY id DESC LIMIT 1"),
    ticket: db.prepare('SELECT * FROM tickets WHERE id = ?'),
    insertMsg: db.prepare(`INSERT INTO messages (ticket_id, group_id, user_id, user_name, is_staff, type, text, line_message_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  };

  function update(id, fields) {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE tickets SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  }

  function ensureGroup(groupId) {
    let g = q.group.get(groupId);
    if (!g) {
      db.prepare('INSERT INTO groups (group_id, name, joined_at) VALUES (?, ?, ?)').run(groupId, null, now());
      g = q.group.get(groupId);
      refreshGroupName(groupId).catch(() => {});
    }
    return g;
  }

  async function refreshGroupName(groupId) {
    try {
      const s = await line.groupSummary(groupId);
      if (s?.groupName) db.prepare('UPDATE groups SET name = ? WHERE group_id = ?').run(s.groupName, groupId);
    } catch (err) {
      log.warn(`ดึงชื่อกลุ่มไม่ได้: ${err.message}`);
    }
  }

  async function displayName(groupId, userId) {
    if (!userId) return 'ไม่ทราบชื่อ';
    if (nameCache.has(userId)) return nameCache.get(userId);
    const staff = q.staff.get(userId);
    let name = staff?.display_name;
    if (!name) {
      try {
        name = (await line.memberProfile(groupId, userId))?.displayName;
      } catch (err) {
        log.warn(`ดึงชื่อสมาชิกไม่ได้: ${err.message}`);
      }
    }
    name = name || `user-${userId.slice(-6)}`;
    nameCache.set(userId, name);
    return name;
  }

  function groupLabel(groupId) {
    return q.group.get(groupId)?.name || `กลุ่ม ${groupId.slice(-6)}`;
  }

  function inBusinessHours(ms) {
    const d = new Date(ms + 7 * 3600000);
    const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    return cfg.workDays.includes(d.getUTCDay()) && minutes >= cfg.workStart && minutes < cfg.workEnd;
  }

  const fmtHM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

  async function pushInternal(message) {
    const g = q.internalGroup.get();
    if (!g) {
      log.warn(`[ยังไม่ได้ตั้งกลุ่มทีม CS] ${message}`);
      return;
    }
    try {
      await line.push(g.group_id, text(message));
    } catch (err) {
      log.error(`ส่งข้อความเข้ากลุ่มทีมไม่สำเร็จ: ${err.message}`);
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

  // ---------- ticket operations ----------
  function recordResponse(ticket, staffId, at) {
    if (!ticket.waiting_since) return;
    const minutes = Math.round(businessMinutes(ticket.waiting_since, at, cfg) * 10) / 10;
    const within = minutes <= cfg.slaMinutes ? 1 : 0;
    db.prepare(`INSERT INTO responses (ticket_id, group_id, staff_id, waited_from, responded_at, minutes, within_sla)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(ticket.id, ticket.group_id, staffId, ticket.waiting_since, at, minutes, within);
    const fields = { waiting_since: null, warned: 0, breached: 0, last_staff_at: at };
    if (!within) fields.sla_breached_ever = 1;
    if (!ticket.first_response_at) {
      Object.assign(fields, { first_response_at: at, first_response_min: minutes, first_responder: staffId });
    }
    update(ticket.id, fields);
  }

  async function openTicket(groupId, userId, userName, body, at, { waiting = true } = {}) {
    const r = db.prepare(`INSERT INTO tickets (group_id, opened_by, opened_by_name, first_message, summary, created_at, waiting_since, last_customer_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(groupId, userId, userName, body, body.slice(0, 80), at, waiting ? at : null, waiting ? at : null);
    const id = Number(r.lastInsertRowid);
    await classifyTicket(id, body);
    return q.ticket.get(id);
  }

  async function classifyTicket(id, body) {
    const c = await classifier.classify(body);
    update(id, { category: c.category, priority: c.priority, summary: c.summary });
  }

  // ---------- event handling ----------
  async function handleEvent(event) {
    const src = event.source || {};
    const groupId = src.groupId;
    if (event.type === 'leave' && groupId) {
      db.prepare('UPDATE groups SET active = 0 WHERE group_id = ?').run(groupId);
      return;
    }
    if (!groupId) return; // บอทนี้ทำงานเฉพาะในกลุ่ม
    const group = ensureGroup(groupId);
    if (!group.active) db.prepare('UPDATE groups SET active = 1 WHERE group_id = ?').run(groupId);

    if (event.type === 'join') {
      await refreshGroupName(groupId);
      return safeReply(event.replyToken, text('สวัสดีค่ะ 🙏 บอทผู้ช่วยทีม Customer Service เข้ากลุ่มแล้วค่ะ\nเมื่อสาขาแจ้งปัญหาในกลุ่มนี้ ระบบจะบันทึกเรื่องและแจ้งทีมงานให้ติดตามจนเรียบร้อยค่ะ'));
    }
    if (event.type === 'postback') return handlePostback(event, group);
    if (event.type !== 'message') return;

    const at = event.timestamp || now();
    const userId = src.userId;
    const msg = event.message;
    const body = describeMessage(msg);
    const isStaff = !!(userId && q.staff.get(userId));
    const cmd = msg.type === 'text' && msg.text.trim().startsWith('#') ? msg.text.trim() : null;

    // ตั้งกลุ่มนี้เป็นกลุ่มทีม CS (ใช้รหัสผู้ดูแล)
    if (cmd && cmd.startsWith('#ตั้งค่ากลุ่มทีม')) {
      const code = cmd.split(/\s+/)[1];
      if (!cfg.adminCode || code !== cfg.adminCode) return safeReply(event.replyToken, text('รหัสไม่ถูกต้องค่ะ'));
      db.prepare("UPDATE groups SET type = 'internal' WHERE group_id = ?").run(groupId);
      db.prepare("UPDATE groups SET type = 'franchise' WHERE type = 'internal' AND group_id <> ?").run(groupId);
      db.prepare("UPDATE tickets SET status = 'closed', closed_at = ?, close_note = 'ย้ายเป็นกลุ่มทีม' WHERE group_id = ? AND status <> 'closed'").run(at, groupId);
      return safeReply(event.replyToken, text(`ตั้งกลุ่มนี้เป็นกลุ่มทีม CS แล้วค่ะ ✅\nการแจ้งเตือนและสรุปประจำวันจะส่งมาที่นี่\n\n${HELP_INTERNAL}`));
    }

    // ตั้งกลุ่มนี้เป็นกลุ่มทีมขายแฟรนไชส์ (รับการ์ดลีด)
    if (cmd && cmd.startsWith('#ตั้งค่ากลุ่มขาย')) {
      const code = cmd.split(/\s+/)[1];
      if (!cfg.adminCode || code !== cfg.adminCode) return safeReply(event.replyToken, text('รหัสไม่ถูกต้องค่ะ'));
      db.prepare("UPDATE groups SET type = 'sales' WHERE group_id = ?").run(groupId);
      db.prepare("UPDATE groups SET type = 'franchise' WHERE type = 'sales' AND group_id <> ?").run(groupId);
      db.prepare("UPDATE tickets SET status = 'closed', closed_at = ?, close_note = 'ย้ายเป็นกลุ่มขาย' WHERE group_id = ? AND status <> 'closed'").run(at, groupId);
      return safeReply(event.replyToken, text('ตั้งกลุ่มนี้เป็นกลุ่มทีมขายแล้วค่ะ ✅\nลีดใหม่จาก Facebook / Instagram / TikTok / เว็บไซต์ จะส่งเข้ากลุ่มนี้\nพิมพ์ #ช่วยเหลือ เพื่อดูคำสั่ง'));
    }

    if (group.type === 'sales') return leads?.handleGroupMessage(event, cmd);
    if (group.type === 'internal') return handleInternal(event, cmd, userId, at);

    // ---------- กลุ่มสาขาแฟรนไชส์ ----------
    const userName = await displayName(groupId, userId);
    let ticket = q.activeTicket.get(groupId);

    if (isStaff && cmd) {
      return handleStaffCommand(event, cmd, ticket, groupId, userId, userName, at);
    }

    if (isStaff) {
      if (ticket) recordResponse(ticket, userId, at);
      q.insertMsg.run(ticket?.id ?? null, groupId, userId, userName, 1, msg.type, body, msg.id ?? null, at);
      return;
    }

    // ข้อความจากสาขา
    const trivial = isTrivial(msg.type, body);
    if (ticket && ticket.status === 'pending_confirm' && !trivial
        && at - ticket.resolved_at > cfg.reopenWindowMinutes * 60000) {
      // เรื่องเดิมปิดไปนานแล้ว ข้อความใหม่น่าจะเป็นเรื่องใหม่: ปิดตั๋วเดิมอัตโนมัติ แล้วเปิดตั๋วใหม่
      update(ticket.id, { status: 'closed', auto_closed: 1, closed_at: at });
      ticket = null;
    }
    if (!ticket) {
      if (trivial) {
        q.insertMsg.run(null, groupId, userId, userName, 0, msg.type, body, msg.id ?? null, at);
        return;
      }
      ticket = await openTicket(groupId, userId, userName, body, at);
      q.insertMsg.run(ticket.id, groupId, userId, userName, 0, msg.type, body, msg.id ?? null, at);
      if (ticket.priority === 'ด่วน') {
        await pushInternal(`🔴 เรื่องด่วนใหม่ #${ticket.id}\nสาขา: ${groupLabel(groupId)}\nหมวด: ${ticket.category}\n${ticket.summary}`);
      }
      const ack = inBusinessHours(at)
        ? `รับเรื่องแล้วค่ะ 📝 (เลขที่ #${ticket.id}) ทีมงานจะตอบกลับโดยเร็วค่ะ`
        : `รับเรื่องแล้วค่ะ 📝 (เลขที่ #${ticket.id}) ขณะนี้อยู่นอกเวลาทำการ ทีมงานจะติดต่อกลับในเวลาทำการ (${fmtHM(cfg.workStart)} น.) ค่ะ`;
      return safeReply(event.replyToken, text(ack));
    }

    q.insertMsg.run(ticket.id, groupId, userId, userName, 0, msg.type, body, msg.id ?? null, at);
    if (trivial) return;

    const fields = { last_customer_at: at };
    if (ticket.status === 'pending_confirm') {
      // สาขาพิมพ์ต่อหลังพนักงานกดปิด = ยังไม่จบ เปิดตั๋วกลับมา
      Object.assign(fields, { status: 'open', reopen_count: ticket.reopen_count + 1, resolved_at: null });
    }
    if (!ticket.waiting_since) Object.assign(fields, { waiting_since: at, warned: 0, breached: 0 });
    update(ticket.id, fields);
    if (ticket.category === 'อื่นๆ' && msg.type === 'text') await classifyTicket(ticket.id, `${ticket.first_message}\n${body}`);
  }

  async function handleStaffCommand(event, cmd, ticket, groupId, userId, userName, at) {
    const [word, ...rest] = cmd.split(/\s+/);
    const arg = rest.join(' ');
    q.insertMsg.run(ticket?.id ?? null, groupId, userId, userName, 1, 'command', cmd, event.message.id ?? null, at);

    if (word === '#ปิด') {
      if (!ticket || ticket.status !== 'open') return safeReply(event.replyToken, text('ไม่มีตั๋วที่เปิดอยู่ในกลุ่มนี้ค่ะ'));
      recordResponse(ticket, userId, at);
      update(ticket.id, { status: 'pending_confirm', resolved_at: at, resolved_by: userId, close_note: arg || null, waiting_since: null });
      const t = q.ticket.get(ticket.id);
      return safeReply(event.replyToken, confirmMessage(t));
    }
    if (word === '#เปิด') {
      if (!arg) return safeReply(event.replyToken, text('พิมพ์หัวข้อด้วยค่ะ เช่น #เปิด เครื่อง POS ปริ้นบิลไม่ออก'));
      const t = await openTicket(groupId, userId, userName, arg, at, { waiting: false });
      return safeReply(event.replyToken, text(`เปิดตั๋ว #${t.id} แล้วค่ะ (${t.category})`));
    }
    if (word === '#ตั๋ว') {
      const rows = db.prepare("SELECT * FROM tickets WHERE group_id = ? AND status <> 'closed' ORDER BY id").all(groupId);
      if (!rows.length) return safeReply(event.replyToken, text('ไม่มีตั๋วค้างในกลุ่มนี้ค่ะ ✅'));
      return safeReply(event.replyToken, text(rows.map((r) => `#${r.id} [${r.status === 'open' ? 'เปิด' : 'รอสาขายืนยัน'}] ${r.category}: ${r.summary}`).join('\n')));
    }
    if (word === '#ช่วยเหลือ') return safeReply(event.replyToken, text(HELP_FRANCHISE));
    // คำสั่งที่ไม่รู้จัก ถือเป็นการตอบปกติ
    if (ticket) recordResponse(ticket, userId, at);
  }

  function confirmMessage(t) {
    return {
      type: 'flex',
      altText: `ตั๋ว #${t.id} แก้ไขเรียบร้อยหรือยังคะ?`,
      contents: {
        type: 'bubble',
        body: {
          type: 'box', layout: 'vertical', spacing: 'sm',
          contents: [
            { type: 'text', text: `ตั๋ว #${t.id} · ${t.category}`, weight: 'bold', size: 'md' },
            { type: 'text', text: t.summary || '-', wrap: true, size: 'sm' },
            ...(t.close_note ? [{ type: 'text', text: `หมายเหตุ: ${t.close_note}`, wrap: true, size: 'sm', color: '#555555' }] : []),
            { type: 'text', text: 'ปัญหานี้แก้ไขเรียบร้อยแล้วหรือยังคะ?', wrap: true, size: 'sm', color: '#888888', margin: 'md' },
          ],
        },
        footer: {
          type: 'box', layout: 'horizontal', spacing: 'sm',
          contents: [
            { type: 'button', style: 'primary', color: '#16a34a', height: 'sm', action: { type: 'postback', label: 'เรียบร้อยแล้ว', data: `a=confirm&t=${t.id}&v=1` } },
            { type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: 'ยังไม่เรียบร้อย', data: `a=confirm&t=${t.id}&v=0` } },
          ],
        },
      },
    };
  }

  async function handlePostback(event, group) {
    const p = new URLSearchParams(event.postback?.data || '');
    if (p.get('a') === 'lead') return leads?.handlePostback(event);
    const t = q.ticket.get(Number(p.get('t')));
    if (!t || t.group_id !== group.group_id) return;
    const userId = event.source.userId;
    const at = event.timestamp || now();

    if (p.get('a') === 'confirm') {
      if (t.status !== 'pending_confirm') return;
      if (userId && q.staff.get(userId)) return safeReply(event.replyToken, text('ให้ทางสาขาเป็นผู้กดยืนยันนะคะ 🙏'));
      if (p.get('v') === '1') {
        update(t.id, { status: 'closed', confirmed: 1, closed_at: at });
        return safeReply(event.replyToken, {
          ...text(`ปิดเรื่อง #${t.id} เรียบร้อยค่ะ ขอบคุณค่ะ 🙏\nรบกวนให้คะแนนการบริการครั้งนี้หน่อยนะคะ`),
          quickReply: {
            items: [5, 4, 3, 2, 1].map((s) => ({
              type: 'action',
              action: { type: 'postback', label: `${'⭐'.repeat(s)}`, data: `a=csat&t=${t.id}&s=${s}`, displayText: `ให้คะแนน ${s} ดาว` },
            })),
          },
        });
      }
      update(t.id, { status: 'open', confirmed: 0, resolved_at: null, reopen_count: t.reopen_count + 1, waiting_since: at, warned: 0, breached: 0 });
      await pushInternal(`↩️ สาขาแจ้งว่ายังไม่เรียบร้อย ตั๋ว #${t.id}\nสาขา: ${groupLabel(t.group_id)}\n${t.summary}`);
      return safeReply(event.replyToken, text(`รับทราบค่ะ ทีมงานจะติดตามเรื่อง #${t.id} ต่อให้นะคะ`));
    }
    if (p.get('a') === 'csat') {
      const s = Number(p.get('s'));
      if (t.csat != null || !(s >= 1 && s <= 5)) return;
      update(t.id, { csat: s });
      return safeReply(event.replyToken, text('ขอบคุณสำหรับคะแนนค่ะ 💚'));
    }
  }

  async function handleInternal(event, cmd, userId, at) {
    if (!cmd) return;
    const [word, arg] = cmd.split(/\s+/);
    const reply = (t) => safeReply(event.replyToken, text(t));
    if (word === '#ลงทะเบียน' || word === '#ลงทะเบียนหัวหน้า') {
      if (!userId) return reply('ไม่พบ userId ของคุณค่ะ กรุณาเพิ่มบอทเป็นเพื่อนก่อน แล้วลองใหม่');
      const role = word === '#ลงทะเบียนหัวหน้า' ? 'manager' : 'staff';
      if (role === 'manager' && (!cfg.adminCode || arg !== cfg.adminCode)) return reply('รหัสไม่ถูกต้องค่ะ');
      nameCache.delete(userId);
      let name;
      try {
        name = (await line.memberProfile(event.source.groupId, userId))?.displayName;
      } catch { /* ใช้ชื่อสำรอง */ }
      name = name || `user-${userId.slice(-6)}`;
      db.prepare(`INSERT INTO staff (user_id, display_name, role, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET display_name = excluded.display_name, role = excluded.role`).run(userId, name, role, at);
      return reply(`ลงทะเบียน ${name} เป็น${role === 'manager' ? 'หัวหน้า' : 'พนักงาน CS'} แล้วค่ะ ✅`);
    }
    if (word === '#ยกเลิกพนักงาน') {
      db.prepare('DELETE FROM staff WHERE user_id = ?').run(userId);
      nameCache.delete(userId);
      return reply('ยกเลิกการลงทะเบียนแล้วค่ะ');
    }
    if (word === '#พนักงาน') {
      const rows = db.prepare('SELECT * FROM staff ORDER BY role DESC, display_name').all();
      return reply(rows.length ? rows.map((r) => `• ${r.display_name} (${r.role === 'manager' ? 'หัวหน้า' : 'พนักงาน'})`).join('\n') : 'ยังไม่มีพนักงานลงทะเบียนค่ะ');
    }
    if (word === '#ค้าง') return reply(pendingText(db, cfg, now()));
    if (word === '#สรุป') {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(arg || '') ? arg : bkkDate(now());
      return reply(summaryText(dailyStats(db, date, cfg, now()), cfg));
    }
    if (word === '#ช่วยเหลือ') return reply(`${HELP_INTERNAL}\n\nคำสั่งลีด: #lead, #ลีดค้าง, #ลีด <เลข> <สถานะ>, #สรุปลีด`);
    if (leads) await leads.handleCommand(event, cmd);
  }

  // ---------- งานตามเวลา (เรียกทุกนาที) ----------
  async function tick(at = now()) {
    const warn = [];
    const breach = [];
    const waiting = db.prepare("SELECT * FROM tickets WHERE status = 'open' AND waiting_since IS NOT NULL").all();
    for (const t of waiting) {
      const m = businessMinutes(t.waiting_since, at, cfg);
      if (m >= cfg.slaMinutes && !t.breached) {
        update(t.id, { breached: 1, warned: 1, sla_breached_ever: 1 });
        breach.push({ t, m });
      } else if (m >= cfg.slaWarnMinutes && !t.warned && !t.breached) {
        update(t.id, { warned: 1 });
        warn.push({ t, m });
      }
    }
    const line_ = ({ t, m }) => `#${t.id} ${groupLabel(t.group_id)} · ${t.category}${t.priority === 'ด่วน' ? ' 🔴' : ''} · รอ ${Math.floor(m)} นาที\n   ${t.summary}`;
    const parts = [];
    if (breach.length) parts.push(`🚨 เกิน ${cfg.slaMinutes} นาที ยังไม่มีใครตอบ (${breach.length})\n${breach.map(line_).join('\n')}`);
    if (warn.length) parts.push(`⏰ ใกล้ครบ ${cfg.slaMinutes} นาที (${warn.length})\n${warn.map(line_).join('\n')}`);
    if (parts.length) await pushInternal(parts.join('\n\n'));

    // ปิดอัตโนมัติ เมื่อสาขาไม่กดยืนยันภายในเวลาที่กำหนด
    db.prepare(`UPDATE tickets SET status = 'closed', auto_closed = 1, closed_at = ?
      WHERE status = 'pending_confirm' AND resolved_at <= ?`).run(at, at - cfg.autoCloseHours * 3600000);

    // สรุปประจำวัน
    const today = bkkDate(at);
    const weekday = new Date(at + 7 * 3600000).getUTCDay();
    if (cfg.workDays.includes(weekday) && bkkTime(at) >= cfg.dailySummaryTime && kvGet(db, 'last_daily_summary') !== today) {
      kvSet(db, 'last_daily_summary', today);
      await pushInternal(summaryText(dailyStats(db, today, cfg, at), cfg));
    }
    const leadResult = leads ? await leads.tick(at) : null;
    return { warn: warn.length, breach: breach.length, ...(leadResult ? { leadsReminded: leadResult.reminded } : {}) };
  }

  return { handleEvent, tick };
}
