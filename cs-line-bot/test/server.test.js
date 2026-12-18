import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from '../src/server.js';
import { setup } from './helpers.js';
import { businessMinutes } from '../src/time.js';

test('webhook ตรวจลายเซ็น และ dashboard ต้องใส่รหัส', async () => {
  const h = setup({ LINE_CHANNEL_SECRET: 'sec', DASHBOARD_PASSWORD: 'pw' });
  const app = createServer({ bot: h.bot, db: h.db, cfg: h.cfg, log: { error() {} } });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const body = JSON.stringify({ events: [{ type: 'join', timestamp: Date.now(), replyToken: 'x', source: { type: 'group', groupId: 'G9' } }] });
    const bad = await fetch(`${base}/webhook`, { method: 'POST', body, headers: { 'x-line-signature': 'nope' } });
    assert.equal(bad.status, 401);
    const sig = crypto.createHmac('sha256', 'sec').update(body).digest('base64');
    const ok = await fetch(`${base}/webhook`, { method: 'POST', body, headers: { 'x-line-signature': sig, 'content-type': 'application/json' } });
    assert.equal(ok.status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(h.db.prepare("SELECT * FROM groups WHERE group_id='G9'").get());

    assert.equal((await fetch(`${base}/dashboard`)).status, 401);
    const auth = { authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}` };
    const dash = await fetch(`${base}/dashboard?date=2026-12-14`, { headers: auth });
    assert.equal(dash.status, 200);
    assert.match(await dash.text(), /Customer Service Dashboard/);
    const csv = await fetch(`${base}/export/tickets.csv?from=2026-12-14&to=2026-12-14`, { headers: auth });
    assert.match(await csv.text(), /เลขที่/);
  } finally {
    srv.close();
  }
});

test('businessMinutes ข้ามวันอาทิตย์', () => {
  const cfg = { workStart: 510, workEnd: 1080, workDays: [1, 2, 3, 4, 5, 6] };
  const sat1750 = Date.parse('2026-12-19T10:50:00Z'); // เสาร์ 17:50
  const mon0840 = Date.parse('2026-12-21T01:40:00Z'); // จันทร์ 08:40
  assert.equal(businessMinutes(sat1750, mon0840, cfg), 20);
});
