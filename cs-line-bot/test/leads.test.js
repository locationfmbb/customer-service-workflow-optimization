import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, T0, MIN, lastText } from './helpers.js';
import { normalizeFields, detectType, normalizePhone } from '../src/leads.js';
import { parseCsv } from '../src/csv.js';
import { createServer } from '../src/server.js';

test('แปลงฟิลด์จากหลายรูปแบบฟอร์ม', () => {
  const meta = normalizeFields({ full_name: ['สมชาย ใจดี'], phone_number: ['+66812345678'], 'ทำเลที่สนใจเปิดร้าน?': ['บางนา'], 'งบประมาณ': ['5 แสน'] });
  assert.deepEqual([meta.name, meta.phone, meta.location, meta.budget], ['สมชาย ใจดี', '0812345678', 'บางนา', '5 แสน']);
  const tt = normalizeFields({ first_name: 'Anna', last_name: 'K', 'Phone Number': '081-111-2222', province: 'เชียงใหม่', 'คำถามอื่น': 'มีพื้นที่แล้ว' });
  assert.deepEqual([tt.name, tt.phone, tt.location, tt.notes[0]], ['Anna K', '0811112222', 'เชียงใหม่', 'คำถามอื่น: มีพื้นที่แล้ว']);
  assert.equal(normalizePhone('66 89 000 1111'), '0890001111');
  assert.equal(detectType('ฟอร์มสั่ง Snack box จัดเลี้ยง'), 'Catering');
  assert.equal(detectType('สนใจเปิดร้าน'), 'แฟรนไชส์');
});

test('CSV ภาษาไทย มีคอมมาในเครื่องหมายคำพูด และ BOM', () => {
  const rows = parseCsv('﻿ชื่อ,เบอร์โทร,ทำเล\r\n"คุณเอ, บี",0812345678,"บางนา\nสมุทรปราการ"\r\n,,\r\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['ชื่อ'], 'คุณเอ, บี');
  assert.equal(rows[0]['ทำเล'], 'บางนา\nสมุทรปราการ');
});

test('ลีดใหม่ → การ์ดเข้ากลุ่มขาย, เบอร์ซ้ำถูกตั้งธง', async () => {
  const h = setup({}, { withLeads: true });
  await h.bootstrap();
  const r1 = await h.leads.ingest({ source: 'facebook', fields: { full_name: 'คุณบี', phone_number: '0812345678', city: 'ขอนแก่น' }, formName: 'ฟอร์มแฟรนไชส์ ธ.ค.' });
  assert.equal(r1.created, true);
  const card = h.calls.at(-1);
  assert.equal(card.kind, 'push');
  assert.equal(card.to, 'G_SALES');
  assert.equal(card.messages[0].type, 'flex');
  assert.match(card.messages[0].altText, /ลีดแฟรนไชส์ใหม่ #1: คุณบี 0812345678 ขอนแก่น/);
  const r2 = await h.leads.ingest({ source: 'tiktok', fields: { name: 'บี', phone: '+66 81 234 5678' } });
  assert.equal(r2.duplicateOf, 1);
  assert.match(JSON.stringify(h.calls.at(-1).messages[0]), /เบอร์ซ้ำกับลีด #1/);
  // ไม่มีชื่อ/เบอร์/อีเมล → ไม่บันทึก
  assert.equal((await h.leads.ingest({ source: 'web', fields: { x: 'y' } })).created, false);
});

test('กดปุ่มสถานะ / คำสั่ง #ลีด / #lead บันทึกเอง', async () => {
  const h = setup({}, { withLeads: true });
  await h.bootstrap();
  await h.leads.ingest({ source: 'instagram', fields: { name: 'คุณซี', phone: '0899999999' } });
  await h.postback('G_SALES', 'U_SALES', 'a=lead&id=1&s=contacted', T0 + 15 * MIN);
  let l = h.db.prepare('SELECT * FROM leads WHERE id = 1').get();
  assert.equal(l.status, 'contacted');
  assert.equal(l.contacted_at, T0 + 15 * MIN);
  assert.equal(l.contacted_by, 'ชื่อ U_SALES');
  await h.msg('G_SALES', 'U_SALES', '#ลีด 1 ปิดการขาย จองทำเลบางนา');
  l = h.db.prepare('SELECT * FROM leads WHERE id = 1').get();
  assert.equal(l.status, 'won');
  assert.match(l.note, /จองทำเลบางนา/);
  assert.equal(l.contacted_at, T0 + 15 * MIN); // เวลาติดต่อครั้งแรกไม่เปลี่ยน

  await h.msg('G_SALES', 'U_SALES', '#lead คุณดี, 081-234-0000, รังสิต, ig');
  const m = h.db.prepare('SELECT * FROM leads WHERE id = 2').get();
  assert.deepEqual([m.name, m.phone, m.location, m.source], ['คุณดี', '0812340000', 'รังสิต', 'instagram']);
  assert.equal(h.calls.at(-1).kind, 'reply');

  await h.msg('G_SALES', 'U_SALES', '#ลีดค้าง');
  assert.match(lastText(h.calls), /#2 \[ใหม่ ยังไม่ติดต่อ\] คุณดี/);
  // ข้อความทั่วไปในกลุ่มขายไม่เปิดตั๋ว CS
  await h.msg('G_SALES', 'U_SALES', 'เดี๋ยวโทรหาลูกค้าค่ะ');
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 0);
});

test('เตือนลีดที่ยังไม่มีใครติดต่อ และสรุปลีดเมื่อวานตอน 09:00', async () => {
  const h = setup({}, { withLeads: true });
  await h.bootstrap();
  await h.leads.ingest({ source: 'facebook', fields: { name: 'คุณอี', phone: '0811111111', 'ทำเล': 'ลาดพร้าว' } });
  await h.leads.ingest({ source: 'tiktok', fields: { name: 'คุณเอฟ', phone: '0822222222' }, formName: 'Catering ปีใหม่' });
  await h.postback('G_SALES', 'U_SALES', 'a=lead&id=2&s=contacted', T0 + 10 * MIN);
  h.calls.length = 0;
  assert.equal((await h.bot.tick(T0 + 59 * MIN)).leadsReminded, 0);
  assert.equal((await h.bot.tick(T0 + 61 * MIN)).leadsReminded, 1);
  assert.match(lastText(h.calls), /ลีดยังไม่มีใครติดต่อ.*\n#1 คุณอี/);
  assert.equal((await h.bot.tick(T0 + 90 * MIN)).leadsReminded, 0);
  h.calls.length = 0;
  const nextMorning = Date.parse('2026-12-15T02:00:00Z'); // อังคาร 09:00
  await h.bot.tick(nextMorning);
  await h.bot.tick(nextMorning + MIN);
  const digests = h.calls.filter((c) => /สรุปลีด/.test(c.messages[0].text || ''));
  assert.equal(digests.length, 1);
  const d = digests[0].messages[0].text;
  assert.match(d, /สรุปลีด 2026-12-14/);
  assert.match(d, /ลีดเข้า: 2/);
  assert.match(d, /Catering: 1/);
  assert.match(d, /ยังไม่มีใครติดต่อ \(1\)/);
});

test('Meta webhook: ยืนยัน, ตรวจลายเซ็น, ดึงลีด, ไม่บันทึกซ้ำเมื่อส่งซ้ำ', async () => {
  const fakeMeta = {
    getLead: async (id) => ({ id, created_time: '2026-12-14T03:05:00+0000', form_id: 'F1', platform: 'ig', campaign_name: 'Franchise Dec',
      field_data: [{ name: 'full_name', values: ['คุณจี'] }, { name: 'phone_number', values: ['+66855555555'] }, { name: 'จังหวัดที่สนใจ', values: ['ภูเก็ต'] }] }),
    getFormName: async () => 'ฟอร์มสนใจแฟรนไชส์',
  };
  const h = setup({ META_VERIFY_TOKEN: 'vt', META_APP_SECRET: 'as', LEAD_WEBHOOK_KEY: 'k123', DASHBOARD_PASSWORD: 'pw' }, { withLeads: true, meta: fakeMeta });
  await h.bootstrap();
  const app = createServer({ bot: h.bot, db: h.db, cfg: h.cfg, leads: h.leads, now: h.getClock, log: { error: (m) => { throw new Error(m); } } });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const wait = () => new Promise((r) => setTimeout(r, 50));
  try {
    assert.equal(await (await fetch(`${base}/webhooks/meta?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=abc`)).text(), 'abc');
    assert.equal((await fetch(`${base}/webhooks/meta?hub.mode=subscribe&hub.verify_token=no&hub.challenge=abc`)).status, 403);

    const body = JSON.stringify({ object: 'page', entry: [{ id: 'P1', time: 1, changes: [{ field: 'leadgen', value: { leadgen_id: 'L777', form_id: 'F1', page_id: 'P1' } }] }] });
    const sig = `sha256=${crypto.createHmac('sha256', 'as').update(body).digest('hex')}`;
    assert.equal((await fetch(`${base}/webhooks/meta`, { method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=bad' } })).status, 401);
    for (let i = 0; i < 2; i++) {
      assert.equal((await fetch(`${base}/webhooks/meta`, { method: 'POST', body, headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' } })).status, 200);
      await wait();
    }
    const rows = h.db.prepare('SELECT * FROM leads').all();
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].source, rows[0].name, rows[0].phone, rows[0].location, rows[0].form_name, rows[0].campaign],
      ['instagram', 'คุณจี', '0855555555', 'ภูเก็ต', 'ฟอร์มสนใจแฟรนไชส์', 'Franchise Dec']);

    // Webhook ทั่วไป (TikTok ผ่าน Make/Zapier)
    assert.equal((await fetch(`${base}/webhooks/lead`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'x-api-key': 'wrong' } })).status, 401);
    const gen = await fetch(`${base}/webhooks/lead?source=tiktok`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'k123' },
      body: JSON.stringify([{ id: 'T1', name: 'คุณเอช', phone: '0866666666', 'ทำเล': 'โคราช' }, { id: 'T1', name: 'คุณเอช', phone: '0866666666' }]),
    });
    const gr = await gen.json();
    assert.equal(gr.results[0].created, true);
    assert.equal(gr.results[1].created, false);
    assert.equal(h.db.prepare("SELECT source FROM leads WHERE external_id = 'tiktok:T1'").get().source, 'tiktok');

    // นำเข้า CSV + Dashboard + Export
    const auth = { authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}` };
    const imp = await fetch(`${base}/leads/import?source=facebook&notify=0`, { method: 'POST', headers: { ...auth, 'content-type': 'text/csv' },
      body: 'id,full_name,phone_number,city\nM1,คุณไอ,0877777777,ระยอง\nM2,,,\n' });
    assert.deepEqual(await imp.json(), { total: 2, created: 1, skipped: 0, invalid: 1 });
    const page = await (await fetch(`${base}/leads?from=2026-12-14&to=2026-12-14`, { headers: auth })).text();
    assert.match(page, /คุณไอ/);
    const csv = await (await fetch(`${base}/export/leads.csv?from=2026-12-14&to=2026-12-14`, { headers: auth })).text();
    assert.match(csv, /"=""0877777777"""/);
    assert.equal((await fetch(`${base}/leads`)).status, 401);
  } finally {
    srv.close();
  }
});
