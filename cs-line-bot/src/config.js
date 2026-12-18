// อ่านค่าตั้งค่าจาก environment variables (ดูตัวอย่างใน .env.example)
function intFrom(name, def, env = process.env) {
  const v = env[name];
  return v === undefined || v === '' ? def : Number.parseInt(v, 10);
}

function hhmm(value) {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

export function loadConfig(env = process.env) {
  const int = (n, d) => intFrom(n, d, env);
  return {
    port: int('PORT', 3000),
    dbPath: env.DB_PATH || './data/cs-bot.db',
    lineChannelSecret: env.LINE_CHANNEL_SECRET || '',
    lineAccessToken: env.LINE_CHANNEL_ACCESS_TOKEN || '',
    adminCode: env.ADMIN_CODE || '',
    // SLA: เตือนเมื่อรอครบ warn นาที และถือว่าเกิน SLA เมื่อครบ sla นาที (นับเฉพาะเวลาทำการ)
    slaWarnMinutes: int('SLA_WARN_MINUTES', 20),
    slaMinutes: int('SLA_MINUTES', 30),
    // เวลาทำการ (เวลาไทย) และวันทำการ 0=อาทิตย์ ... 6=เสาร์
    workStart: hhmm(env.WORK_START || '08:30'),
    workEnd: hhmm(env.WORK_END || '18:00'),
    workDays: (env.WORK_DAYS || '1,2,3,4,5,6').split(',').map(Number),
    dailySummaryTime: env.DAILY_SUMMARY_TIME || '18:00',
    autoCloseHours: int('AUTO_CLOSE_HOURS', 24),
    // หลังพนักงาน #ปิด ถ้าสาขาพิมพ์ต่อภายในกี่นาที ให้ถือว่าเป็นเรื่องเดิม (เปิดตั๋วเดิมกลับมา) เกินกว่านั้นเปิดตั๋วใหม่
    reopenWindowMinutes: int('REOPEN_WINDOW_MINUTES', 60),
    dashboardUser: env.DASHBOARD_USER || 'admin',
    dashboardPassword: env.DASHBOARD_PASSWORD || '',
    // ---------- เฟส 2: ลีด ----------
    leadWebhookKey: env.LEAD_WEBHOOK_KEY || '',
    metaVerifyToken: env.META_VERIFY_TOKEN || '',
    metaAppSecret: env.META_APP_SECRET || '',
    metaPageAccessToken: env.META_PAGE_ACCESS_TOKEN || '',
    metaGraphVersion: env.META_GRAPH_VERSION || 'v23.0',
    leadFollowupMinutes: int('LEAD_FOLLOWUP_MINUTES', 60),
    leadDigestTime: env.LEAD_DIGEST_TIME || '09:00',
    leadDuplicateDays: int('LEAD_DUPLICATE_DAYS', 90),
    aiEnabled: (env.AI_ENABLED || 'false') === 'true',
    aiModel: env.AI_MODEL || 'claude-opus-5-5',
  };
}
