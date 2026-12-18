// สร้างข้อมูลตัวอย่าง 1 วัน แล้วเปิด Dashboard ให้ดู (ไม่เชื่อมต่อ LINE จริง)
// ใช้: node scripts/demo.js  แล้วเปิด http://localhost:3000/dashboard (admin / demo)
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { createBot } from '../src/bot.js';
import { createServer } from '../src/server.js';
import { classifyByRules } from '../src/classifier.js';
import { createLeadService } from '../src/leads.js';

const file = './data/demo.db';
fs.rmSync(file, { force: true });
const db = openDb(file);
const cfg = loadConfig({ ...process.env, ADMIN_CODE: 'demo', DASHBOARD_PASSWORD: 'demo' });
const branches = { G_A: 'สาขาเซ็นทรัลพระราม 9', G_B: 'สาขาบางนา', G_C: 'สาขาเชียงใหม่ นิมมาน', G_D: 'สาขาขอนแก่น' };
const people = { U_S1: 'น้องฝ้าย (CS)', U_S2: 'พี่บอล (ทีมขาย)' };
const silent = { info() {}, warn() {}, error: console.error };
const line = {
  reply: async () => {}, push: async () => {},
  groupSummary: async (g) => ({ groupName: branches[g] || (g === 'G_SALES' ? 'ทีมขายแฟรนไชส์' : 'ทีม CS') }),
  memberProfile: async (_g, u) => ({ displayName: people[u] || `เจ้าของ${u}` }),
};
const day = (hh, mm) => Date.parse(`2026-12-14T${String(hh - 7).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
let clock = day(8, 0);
const leads = createLeadService({ db, line, cfg, now: () => clock, log: silent });
const bot = createBot({ db, line, classifier: { classify: async (t) => classifyByRules(t) }, cfg, leads, now: () => clock, log: silent });
let n = 0;
const ev = (g, u, text, at) => { clock = at; return bot.handleEvent({ type: 'message', timestamp: at, replyToken: `r${++n}`, source: { type: 'group', groupId: g, userId: u }, message: { id: String(n), type: 'text', text } }); };
const pb = (g, u, data, at) => { clock = at; return bot.handleEvent({ type: 'postback', timestamp: at, replyToken: `r${++n}`, source: { type: 'group', groupId: g, userId: u }, postback: { data } }); };

await ev('G_TEAM', 'U_S1', '#ตั้งค่ากลุ่มทีม demo', day(8, 0));
await ev('G_TEAM', 'U_S1', '#ลงทะเบียน', day(8, 1));
await ev('G_TEAM', 'U_S2', '#ลงทะเบียน', day(8, 1));

const script = [
  ['G_A', 'U_A', 'เครื่อง POS ปิดยอดเมื่อวานไม่ได้ค่ะ', [9, 5], 'U_S1', 12, true, 5],
  ['G_B', 'U_B', 'Grab ไม่มีออเดอร์เข้าตั้งแต่เช้าเลยค่ะ ด่วน', [9, 40], 'U_S2', 8, true, 4],
  ['G_C', 'U_C', 'ขอโปรเดือนมกราคมสำหรับ Delivery ค่ะ', [10, 15], 'U_S1', 45, true, 3],
  ['G_D', 'U_D', 'สั่งวัตถุดิบเพิ่ม ผงชาไทย 10 ถุงค่ะ', [11, 0], 'U_S2', 20, false],
  ['G_A', 'U_A', 'ไลน์แมนเมนูราคาไม่ตรงกับหน้าร้านค่ะ', [13, 10], 'U_S1', 15, 'reopen'],
  ['G_B', 'U_B', 'ตู้แช่เย็นไม่เย็นค่ะ', [14, 30], 'U_S2', 25, null],
  ['G_C', 'U_C', 'เคลมเงิน support เดือนนี้ส่งเอกสารยังไงคะ', [15, 5], 'U_S1', 6, true, 5],
];
for (const [g, u, text, [hh, mm], staff, after, outcome, csat] of script) {
  const t0 = day(hh, mm);
  await ev(g, u, text, t0);
  for (let m = 1; m <= after; m++) await bot.tick(t0 + m * 60000);
  await ev(g, staff, 'รับทราบค่ะ กำลังดำเนินการให้นะคะ', t0 + after * 60000);
  if (outcome === null) continue;
  await ev(g, staff, '#ปิด ดำเนินการแล้ว', t0 + (after + 10) * 60000);
  if (outcome === true) {
    const id = db.prepare('SELECT MAX(id) id FROM tickets').get().id;
    await pb(g, u, `a=confirm&t=${id}&v=1`, t0 + (after + 15) * 60000);
    await pb(g, u, `a=csat&t=${id}&s=${csat}`, t0 + (after + 16) * 60000);
  } else if (outcome === 'reopen') {
    const id = db.prepare('SELECT MAX(id) id FROM tickets').get().id;
    await pb(g, u, `a=confirm&t=${id}&v=0`, t0 + (after + 15) * 60000);
  }
}
// ---------- ลีดตัวอย่าง ----------
await ev('G_SALES', 'U_S1', '#ตั้งค่ากลุ่มขาย demo', day(8, 2));
const leadData = [
  [[8, 15], 'facebook', { full_name: 'คุณวรรณา ศรีสุข', phone_number: '+66812345601', 'ทำเลที่สนใจ': 'บางนา', 'งบประมาณ': '500,000-800,000' }, 'ฟอร์มสนใจแฟรนไชส์ ธ.ค.', 'won', 25],
  [[8, 40], 'instagram', { full_name: 'Nattapong K.', phone_number: '+66891112222', city: 'เชียงใหม่' }, 'ฟอร์มสนใจแฟรนไชส์ ธ.ค.', 'meeting', 18],
  [[9, 10], 'tiktok', { name: 'คุณปิยะ', phone: '0865554444', province: 'ขอนแก่น' }, 'TikTok Lead - แฟรนไชส์', 'contacted', 42],
  [[9, 55], 'facebook', { full_name: 'บริษัท เอบีซี จำกัด', phone_number: '+66223334444', 'จำนวนคน': '120', 'วันที่จัดงาน': '20 ธ.ค.' }, 'Catering Snack Box ปีใหม่', 'contacted', 12],
  [[10, 30], 'tiktok', { name: 'คุณมด', phone: '0834445555', province: 'ภูเก็ต' }, 'TikTok Lead - แฟรนไชส์', 'lost', 75],
  [[11, 5], 'instagram', { full_name: 'คุณเจน', phone_number: '+66812345601' }, 'ฟอร์มสนใจแฟรนไชส์ ธ.ค.', null, 0],
  [[13, 20], 'facebook', { full_name: 'คุณสมศักดิ์ มีทรัพย์', phone_number: '+66877778888', 'ทำเลที่สนใจ': 'รังสิต' }, 'ฟอร์มสนใจแฟรนไชส์ ธ.ค.', 'contacted', 35],
  [[14, 45], 'website', { 'ชื่อ': 'โรงเรียนสุขใจ', 'เบอร์โทร': '025556666', 'บริการที่สนใจ': 'จัดเลี้ยง coffee break' }, 'ฟอร์มเว็บไซต์', 'meeting', 50],
  [[15, 30], 'tiktok', { name: 'คุณบอส', phone: '0811239999', province: 'บางนา' }, 'TikTok Lead - แฟรนไชส์', null, 0],
  [[16, 10], 'facebook', { full_name: 'คุณแพร', phone_number: '+66849990000', 'ทำเลที่สนใจ': 'ชลบุรี' }, 'ฟอร์มสนใจแฟรนไชส์ ธ.ค.', null, 0],
];
for (const [[hh, mm], source, fields, formName, status, after] of leadData) {
  clock = day(hh, mm);
  const { lead } = await leads.ingest({ source, fields, formName, createdAt: clock });
  if (status) {
    await pb('G_SALES', 'U_S2', `a=lead&id=${lead.id}&s=contacted`, clock + after * 60000);
    if (status !== 'contacted') await pb('G_SALES', 'U_S2', `a=lead&id=${lead.id}&s=${status}`, clock + (after + 30) * 60000);
  }
}

// เรื่องที่ยังไม่มีใครตอบ
await ev('G_D', 'U_D', 'เครื่องปริ้นบิลไม่ออกค่ะ ลูกค้ารออยู่', day(16, 20));
clock = day(17, 0);
await bot.tick(clock);

const app = createServer({ bot, db, cfg, now: () => clock });
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Demo: http://localhost:${port}/dashboard?date=2026-12-14 และ /leads?from=2026-12-14&to=2026-12-14  (ผู้ใช้ admin / รหัส demo)`));
