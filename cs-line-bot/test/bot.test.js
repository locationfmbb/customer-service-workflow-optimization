import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, T0, MIN, lastText } from './helpers.js';

test('สาขาแจ้งปัญหา → เปิดตั๋ว จัดหมวด และตอบรับอัตโนมัติ', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'เครื่อง POS ปิดยอดไม่ได้ค่ะ');
  const t = h.db.prepare('SELECT * FROM tickets').get();
  assert.equal(t.category, 'POS/Foodstory');
  assert.equal(t.status, 'open');
  assert.equal(t.waiting_since, T0);
  assert.match(lastText(h.calls), /รับเรื่องแล้ว.*#1/);
});

test('ข้อความสั้นๆ เช่น ขอบคุณค่ะ / สติกเกอร์ ไม่เปิดตั๋ว', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'ขอบคุณค่ะ');
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 0);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 1);
});

test('พนักงานตอบ → บันทึกเวลาตอบครั้งแรก และหยุดจับเวลา', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'Grab ไม่มีออเดอร์เข้าเลยค่ะ');
  await h.msg('G1', 'U_STAFF', 'กำลังเช็คให้นะคะ', T0 + 12 * MIN);
  const t = h.db.prepare('SELECT * FROM tickets').get();
  assert.equal(t.first_response_min, 12);
  assert.equal(t.waiting_since, null);
  const r = h.db.prepare('SELECT * FROM responses').get();
  assert.equal(r.within_sla, 1);
  // สาขาถามต่อ → เริ่มจับเวลาใหม่ในตั๋วเดิม
  await h.msg('G1', 'U_BRANCH', 'ตอนนี้ยังไม่เข้าเลยค่ะ', T0 + 20 * MIN);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 1);
  assert.equal(h.db.prepare('SELECT waiting_since w FROM tickets').get().w, T0 + 20 * MIN);
});

test('แจ้งเตือนเมื่อรอ 20 นาที และเกิน SLA เมื่อรอ 30 นาที (แจ้งครั้งเดียว)', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'แอร์ในร้านเสียค่ะ');
  h.calls.length = 0;
  assert.deepEqual(await h.bot.tick(T0 + 10 * MIN), { warn: 0, breach: 0 });
  assert.deepEqual(await h.bot.tick(T0 + 21 * MIN), { warn: 1, breach: 0 });
  assert.match(lastText(h.calls), /ใกล้ครบ 30 นาที/);
  assert.equal(h.calls.at(-1).to, 'G_TEAM');
  assert.deepEqual(await h.bot.tick(T0 + 25 * MIN), { warn: 0, breach: 0 });
  assert.deepEqual(await h.bot.tick(T0 + 31 * MIN), { warn: 0, breach: 1 });
  assert.match(lastText(h.calls), /เกิน 30 นาที/);
  assert.deepEqual(await h.bot.tick(T0 + 40 * MIN), { warn: 0, breach: 0 });
  await h.msg('G1', 'U_STAFF', 'ขอโทษที่ช้าค่ะ', T0 + 45 * MIN);
  const t = h.db.prepare('SELECT * FROM tickets').get();
  assert.equal(t.sla_breached_ever, 1);
  assert.equal(h.db.prepare('SELECT within_sla w FROM responses').get().w, 0);
});

test('นอกเวลาทำการไม่นับเวลา: ทัก 22:00 ตอบ 08:40 วันถัดไป = 10 นาที', async () => {
  const h = setup();
  await h.bootstrap();
  const night = Date.parse('2026-12-14T15:00:00Z'); // 22:00 ไทย
  h.setClock(night);
  await h.msg('G1', 'U_BRANCH', 'พรุ่งนี้ขอสั่งวัตถุดิบเพิ่มค่ะ', night);
  assert.match(lastText(h.calls), /นอกเวลาทำการ/);
  assert.equal((await h.bot.tick(night + 60 * MIN)).warn, 0);
  const morning = Date.parse('2026-12-15T01:40:00Z'); // 08:40 ไทย
  await h.msg('G1', 'U_STAFF', 'รับทราบค่ะ', morning);
  assert.equal(h.db.prepare('SELECT first_response_min m FROM tickets').get().m, 10);
});

test('#ปิด → สาขากดยืนยัน → ปิดตั๋ว และให้คะแนน', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'โปรเดือนนี้ขึ้นใน POS ยังคะ');
  await h.msg('G1', 'U_STAFF', '#ปิด ขึ้นโปรให้แล้ว', T0 + 5 * MIN);
  let t = h.db.prepare('SELECT * FROM tickets').get();
  assert.equal(t.status, 'pending_confirm');
  assert.equal(t.first_response_min, 5);
  assert.equal(h.calls.at(-1).messages[0].type, 'flex');
  // พนักงานกดแทนไม่ได้
  await h.postback('G1', 'U_STAFF', 'a=confirm&t=1&v=1');
  assert.equal(h.db.prepare('SELECT status FROM tickets').get().status, 'pending_confirm');
  await h.postback('G1', 'U_BRANCH', 'a=confirm&t=1&v=1', T0 + 8 * MIN);
  t = h.db.prepare('SELECT * FROM tickets').get();
  assert.equal(t.status, 'closed');
  assert.equal(t.confirmed, 1);
  assert.equal(h.calls.at(-1).messages[0].quickReply.items.length, 5);
  await h.postback('G1', 'U_BRANCH', 'a=csat&t=1&s=4');
  assert.equal(h.db.prepare('SELECT csat FROM tickets').get().csat, 4);
  // ข้อความใหม่หลังปิด → ตั๋วใหม่
  await h.msg('G1', 'U_BRANCH', 'เครื่องปริ้นบิลไม่ออกค่ะ', T0 + 60 * MIN);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 2);
});

test('สาขากด "ยังไม่เรียบร้อย" → เปิดตั๋วซ้ำ และแจ้งทีม', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'ไลน์แมนเมนูไม่ตรงค่ะ');
  await h.msg('G1', 'U_STAFF', '#ปิด');
  await h.postback('G1', 'U_BRANCH', 'a=confirm&t=1&v=0', T0 + 3 * MIN);
  const t = h.db.prepare('SELECT * FROM tickets').get();
  assert.equal(t.status, 'open');
  assert.equal(t.reopen_count, 1);
  assert.equal(t.waiting_since, T0 + 3 * MIN);
  assert.ok(h.calls.some((c) => c.kind === 'push' && /ยังไม่เรียบร้อย/.test(c.messages[0].text)));
});

test('ไม่กดยืนยันภายใน 24 ชม. → ปิดอัตโนมัติ', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'ขอเอกสารเคลมเดือนนี้ค่ะ');
  await h.msg('G1', 'U_STAFF', '#ปิด ส่งให้แล้ว');
  await h.bot.tick(T0 + 25 * 60 * MIN);
  const t = h.db.prepare('SELECT * FROM tickets').get();
  assert.equal(t.status, 'closed');
  assert.equal(t.auto_closed, 1);
});

test('เรื่องด่วนแจ้งเข้ากลุ่มทีมทันที', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'ด่วนค่ะ ระบบล่ม ขายไม่ได้เลย');
  assert.ok(h.calls.some((c) => c.kind === 'push' && c.to === 'G_TEAM' && /เรื่องด่วนใหม่/.test(c.messages[0].text)));
});

test('คนนอกตั้งกลุ่มทีมไม่ได้ถ้ารหัสผิด / ลูกค้าพิมพ์ # ไม่ใช่คำสั่ง', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', '#ตั้งค่ากลุ่มทีม wrong');
  assert.equal(h.db.prepare("SELECT type FROM groups WHERE group_id='G1'").get().type, 'franchise');
  await h.msg('G1', 'U_BRANCH', '#ปิด');
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 1); // ถือเป็นข้อความปกติ
});

test('สรุปประจำวันส่งครั้งเดียวตอน 18:00 พร้อมตัวเลข', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'Grab ไม่เด้งค่ะ');
  await h.msg('G1', 'U_STAFF', 'เช็คให้ค่ะ', T0 + 10 * MIN);
  await h.msg('G1', 'U_STAFF', '#ปิด', T0 + 20 * MIN);
  h.calls.length = 0;
  const six = Date.parse('2026-12-14T11:00:00Z'); // 18:00 ไทย
  await h.bot.tick(six - MIN);
  assert.equal(h.calls.length, 0);
  await h.bot.tick(six);
  await h.bot.tick(six + MIN);
  assert.equal(h.calls.length, 1);
  const s = h.calls[0].messages[0].text;
  assert.match(s, /สรุปงาน CS วันที่ 2026-12-14/);
  assert.match(s, /เรื่องใหม่: 1 \| แก้เสร็จ: 1/);
  assert.match(s, /ตอบภายใน 30 นาที: 1\/1 \(100%\)/);
  assert.match(s, /Delivery: 1/);
});

test('คำสั่ง #ค้าง และ #สรุป ในกลุ่มทีม', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'ตู้แช่เสียค่ะ');
  await h.msg('G_TEAM', 'U_STAFF', '#ค้าง');
  assert.match(lastText(h.calls), /#1 สาขา G1 · อุปกรณ์\/ร้าน/);
  await h.msg('G_TEAM', 'U_STAFF', '#สรุป');
  assert.match(lastText(h.calls), /เรื่องใหม่: 1/);
});

test('หลัง #ปิด: พิมพ์ต่อภายใน 60 นาที = เปิดตั๋วเดิม, เกิน 60 นาที = ตั๋วใหม่', async () => {
  const h = setup();
  await h.bootstrap();
  await h.msg('G1', 'U_BRANCH', 'Grab เมนูหายค่ะ');
  await h.msg('G1', 'U_STAFF', '#ปิด', T0 + 5 * MIN);
  await h.msg('G1', 'U_BRANCH', 'ยังไม่ขึ้นเลยค่ะ', T0 + 20 * MIN);
  let t = h.db.prepare('SELECT * FROM tickets WHERE id = 1').get();
  assert.equal(t.status, 'open');
  assert.equal(t.reopen_count, 1);
  await h.msg('G1', 'U_STAFF', '#ปิด', T0 + 30 * MIN);
  await h.msg('G1', 'U_BRANCH', 'ตู้แช่เสียค่ะ', T0 + 300 * MIN);
  t = h.db.prepare('SELECT * FROM tickets WHERE id = 1').get();
  assert.equal(t.status, 'closed');
  assert.equal(t.auto_closed, 1);
  const t2 = h.db.prepare('SELECT * FROM tickets WHERE id = 2').get();
  assert.equal(t2.category, 'อุปกรณ์/ร้าน');
});
