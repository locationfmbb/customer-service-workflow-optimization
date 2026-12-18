import { openDb } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { createBot } from '../src/bot.js';
import { classifyByRules } from '../src/classifier.js';
import { createLeadService } from '../src/leads.js';

export const T0 = Date.parse('2026-12-14T03:00:00Z'); // จันทร์ 10:00 เวลาไทย
export const MIN = 60000;

export function setup(env = {}, { withLeads = false, meta = null } = {}) {
  const db = openDb(':memory:');
  const cfg = loadConfig({ ADMIN_CODE: 'secret', ...env });
  const calls = [];
  const line = {
    reply: async (token, messages) => calls.push({ kind: 'reply', token, messages: [].concat(messages) }),
    push: async (to, messages) => calls.push({ kind: 'push', to, messages: [].concat(messages) }),
    groupSummary: async (g) => ({ groupName: g === 'G_TEAM' ? 'ทีม CS' : `สาขา ${g}` }),
    memberProfile: async (_g, u) => ({ displayName: `ชื่อ ${u}` }),
  };
  let clock = T0;
  const log = { info() {}, warn() {}, error: (m) => { throw new Error(m); } };
  const leads = withLeads ? createLeadService({ db, line, cfg, meta, now: () => clock, log }) : null;
  const bot = createBot({ db, line, classifier: { classify: async (t) => classifyByRules(t) }, cfg, leads, now: () => clock, log });

  let seq = 0;
  const msg = (group, user, textBody, at = clock) => bot.handleEvent({
    type: 'message', timestamp: at, replyToken: `rt${++seq}`,
    source: { type: 'group', groupId: group, userId: user },
    message: { id: String(seq), type: 'text', text: textBody },
  });
  const postback = (group, user, data, at = clock) => bot.handleEvent({
    type: 'postback', timestamp: at, replyToken: `rt${++seq}`,
    source: { type: 'group', groupId: group, userId: user }, postback: { data },
  });
  const setClock = (ms) => { clock = ms; };

  async function bootstrap() {
    await bot.handleEvent({ type: 'join', timestamp: T0, replyToken: 'j1', source: { type: 'group', groupId: 'G_TEAM' } });
    await msg('G_TEAM', 'U_ADMIN', '#ตั้งค่ากลุ่มทีม secret');
    await msg('G_TEAM', 'U_STAFF', '#ลงทะเบียน');
    await bot.handleEvent({ type: 'join', timestamp: T0, replyToken: 'j2', source: { type: 'group', groupId: 'G1' } });
    if (withLeads) {
      await bot.handleEvent({ type: 'join', timestamp: T0, replyToken: 'j3', source: { type: 'group', groupId: 'G_SALES' } });
      await msg('G_SALES', 'U_SALES', '#ตั้งค่ากลุ่มขาย secret');
    }
    calls.length = 0;
  }

  return { db, cfg, bot, leads, calls, msg, postback, setClock, bootstrap, getClock: () => clock };
}

export const lastText = (calls) => {
  const m = calls.at(-1)?.messages[0];
  return m?.text ?? m?.altText;
};
