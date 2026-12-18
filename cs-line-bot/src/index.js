import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createLineClient } from './line.js';
import { createClassifier } from './classifier.js';
import { createBot } from './bot.js';
import { createServer } from './server.js';
import { createLeadService } from './leads.js';
import { createMetaClient } from './meta.js';

const cfg = loadConfig();
if (!cfg.lineChannelSecret) console.warn('⚠️  ยังไม่ได้ตั้ง LINE_CHANNEL_SECRET: webhook จะปฏิเสธทุกคำขอ');
if (!cfg.lineAccessToken) console.warn('⚠️  ยังไม่ได้ตั้ง LINE_CHANNEL_ACCESS_TOKEN: ทำงานโหมดทดลอง (ไม่ส่งข้อความจริง)');
if (!cfg.adminCode) console.warn('⚠️  ยังไม่ได้ตั้ง ADMIN_CODE: จะตั้งกลุ่มทีม CS ไม่ได้');

const db = openDb(cfg.dbPath);
const line = createLineClient(cfg.lineAccessToken);
const classifier = createClassifier(cfg);
const meta = cfg.metaPageAccessToken ? createMetaClient({ token: cfg.metaPageAccessToken, version: cfg.metaGraphVersion }) : null;
const leads = createLeadService({ db, line, cfg, meta });
const bot = createBot({ db, line, classifier, cfg, leads });
const app = createServer({ bot, db, cfg, leads });

app.listen(cfg.port, () => {
  console.log(`CS bot พร้อมทำงานที่พอร์ต ${cfg.port} (AI จัดหมวด: ${classifier.ai ? cfg.aiModel : 'ปิด ใช้กฎคำสำคัญ'})`);
});

// ตรวจ SLA / ปิดอัตโนมัติ / สรุปประจำวัน ทุก 1 นาที
setInterval(() => bot.tick().catch((err) => console.error(`tick error: ${err.message}`)), 60_000);
