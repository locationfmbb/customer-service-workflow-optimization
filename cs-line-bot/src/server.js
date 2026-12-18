import express from 'express';
import crypto from 'node:crypto';
import { verifySignature } from './line.js';
import { dashboardHtml, ticketsCsv } from './report.js';
import { bkkDate } from './time.js';
import { verifyMetaSignature } from './meta.js';
import { leadStats, leadsDashboardHtml, leadsCsv } from './leadReport.js';
import { parseCsv } from './csv.js';

// ฟิลด์ที่เป็นข้อมูลประกอบ ไม่ใช่คำตอบในฟอร์ม
const META_KEYS = ['source', 'external_id', 'form_name', 'campaign', 'created_at', 'lead_id', 'id', 'platform', 'ad_name', 'campaign_name'];
function toIngest(item, fallbackSource) {
  const fields = {};
  for (const [k, v] of Object.entries(item || {})) {
    if (!META_KEYS.includes(k.toLowerCase()) && (typeof v !== 'object' || Array.isArray(v))) fields[k] = v;
  }
  const created = item.created_at ? Date.parse(item.created_at) : NaN;
  const ext = item.external_id || item.lead_id || item.id;
  const source = item.source || item.platform || fallbackSource || 'other';
  return {
    externalId: ext ? `${String(source).toLowerCase()}:${ext}` : null,
    source,
    fields,
    formName: item.form_name || null,
    campaign: item.campaign || item.campaign_name || item.ad_name || null,
    createdAt: Number.isFinite(created) ? created : undefined,
    raw: item,
  };
}

export function createServer({ bot, db, cfg, leads = null, now = Date.now, log = console }) {
  const app = express();

  app.get('/health', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // LINE webhook: ตอบ 200 ทันทีแล้วค่อยประมวลผล (LINE ต้องการคำตอบภายในไม่กี่วินาที)
  app.post('/webhook', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const raw = req.body instanceof Buffer ? req.body : Buffer.from('');
    if (!verifySignature(raw, req.get('x-line-signature'), cfg.lineChannelSecret)) {
      return res.status(401).send('invalid signature');
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return res.status(400).send('bad json');
    }
    res.status(200).send('ok');
    (async () => {
      for (const ev of body.events || []) {
        try {
          await bot.handleEvent(ev);
        } catch (err) {
          log.error(`handleEvent error: ${err.stack || err.message}`);
        }
      }
    })();
  });

  // ---------- เฟส 2: รับลีด ----------
  // Meta (Facebook/Instagram Lead Ads): ยืนยัน webhook
  app.get('/webhooks/meta', (req, res) => {
    if (req.query['hub.mode'] === 'subscribe' && cfg.metaVerifyToken && req.query['hub.verify_token'] === cfg.metaVerifyToken) {
      return res.status(200).send(String(req.query['hub.challenge'] ?? ''));
    }
    res.status(403).send('forbidden');
  });
  // Meta: รับลีดใหม่ (ส่งมาแค่ leadgen_id แล้วเราไปดึงรายละเอียดต่อ)
  app.post('/webhooks/meta', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const raw = req.body instanceof Buffer ? req.body : Buffer.from('');
    if (!verifyMetaSignature(raw, req.get('x-hub-signature-256'), cfg.metaAppSecret)) return res.status(401).send('invalid signature');
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).send('bad json'); }
    res.status(200).send('EVENT_RECEIVED');
    if (leads) leads.handleMetaWebhook(body).catch((err) => log.error(`meta webhook error: ${err.message}`));
  });

  // ช่องทางทั่วไป: TikTok (ผ่าน Make/Zapier/n8n), ฟอร์มเว็บไซต์, Google Form ฯลฯ
  app.post('/webhooks/lead', express.json({ limit: '1mb' }), async (req, res) => {
    const key = req.get('x-api-key') || req.query.key;
    const expect = Buffer.from(cfg.leadWebhookKey || '');
    const got = Buffer.from(String(key || ''));
    if (!cfg.leadWebhookKey || got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return res.status(401).json({ error: 'invalid key' });
    if (!leads) return res.status(503).json({ error: 'leads disabled' });
    const items = Array.isArray(req.body) ? req.body : Array.isArray(req.body?.leads) ? req.body.leads : [req.body];
    const out = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') { out.push({ error: 'invalid item' }); continue; }
      const r = await leads.ingest(toIngest(item, req.query.source));
      out.push(r.lead ? { id: r.lead.id, created: r.created, duplicate_of: r.duplicateOf ?? null } : { error: r.error });
    }
    res.json({ results: out });
  });

  // หน้า Dashboard ป้องกันด้วย Basic Auth
  function auth(req, res, next) {
    if (!cfg.dashboardPassword) return res.status(503).send('ตั้งค่า DASHBOARD_PASSWORD ก่อนใช้งาน Dashboard');
    const [scheme, encoded] = (req.get('authorization') || '').split(' ');
    const [user, ...pw] = scheme === 'Basic' && encoded ? Buffer.from(encoded, 'base64').toString().split(':') : [];
    const expect = Buffer.from(`${cfg.dashboardUser}:${cfg.dashboardPassword}`);
    const got = Buffer.from(`${user}:${pw.join(':')}`);
    if (got.length === expect.length && crypto.timingSafeEqual(got, expect)) return next();
    res.set('WWW-Authenticate', 'Basic realm="CS Dashboard", charset="UTF-8"').status(401).send('ต้องเข้าสู่ระบบ');
  }
  const validDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : bkkDate(now()));

  app.get('/', (_req, res) => res.redirect('dashboard'));
  app.get('/dashboard', auth, (req, res) => {
    res.type('html').send(dashboardHtml(db, validDate(req.query.date), cfg, now()));
  });
  app.get('/export/tickets.csv', auth, (req, res) => {
    const from = validDate(req.query.from);
    const to = validDate(req.query.to);
    res.set('Content-Disposition', `attachment; filename="tickets_${from}_${to}.csv"`);
    res.type('text/csv; charset=utf-8').send(ticketsCsv(db, from, to));
  });

  const leadRange = (req) => {
    const to = validDate(req.query.to);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : to;
    return from <= to ? [from, to] : [to, from];
  };
  app.get('/leads', auth, (req, res) => {
    const [from, to] = leadRange(req);
    res.type('html').send(leadsDashboardHtml(leadStats(db, from, to, cfg, now()), cfg));
  });
  app.get('/export/leads.csv', auth, (req, res) => {
    const [from, to] = leadRange(req);
    res.set('Content-Disposition', `attachment; filename="leads_${from}_${to}.csv"`);
    res.type('text/csv; charset=utf-8').send(leadsCsv(leadStats(db, from, to, cfg, now()), cfg));
  });
  // นำเข้าไฟล์ CSV (จาก Meta Leads Center, TikTok, Google Form)
  app.post('/leads/import', auth, express.text({ type: '*/*', limit: '5mb' }), async (req, res) => {
    if (!leads) return res.status(503).json({ error: 'leads disabled' });
    const rows = parseCsv(String(req.body || ''));
    let created = 0, skipped = 0, invalid = 0;
    for (const row of rows) {
      const r = await leads.ingest({ ...toIngest(row, req.query.source), notify: req.query.notify === '1' });
      if (r.created) created++; else if (r.lead) skipped++; else invalid++;
    }
    res.json({ total: rows.length, created, skipped, invalid });
  });

  return app;
}
