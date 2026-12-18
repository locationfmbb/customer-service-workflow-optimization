import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS groups (
  group_id   TEXT PRIMARY KEY,
  name       TEXT,
  type       TEXT NOT NULL DEFAULT 'franchise',  -- franchise | internal
  active     INTEGER NOT NULL DEFAULT 1,
  joined_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS staff (
  user_id      TEXT PRIMARY KEY,
  display_name TEXT,
  role         TEXT NOT NULL DEFAULT 'staff',     -- staff | manager
  created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tickets (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id          TEXT NOT NULL,
  opened_by         TEXT,
  opened_by_name    TEXT,
  first_message     TEXT,
  category          TEXT NOT NULL DEFAULT 'อื่นๆ',
  priority          TEXT NOT NULL DEFAULT 'ปกติ',
  summary           TEXT,
  status            TEXT NOT NULL DEFAULT 'open', -- open | pending_confirm | closed
  created_at        INTEGER NOT NULL,
  waiting_since     INTEGER,                       -- ไม่ใช่ null = ลูกค้ากำลังรอคำตอบ
  warned            INTEGER NOT NULL DEFAULT 0,
  breached          INTEGER NOT NULL DEFAULT 0,
  sla_breached_ever INTEGER NOT NULL DEFAULT 0,
  first_response_at INTEGER,
  first_response_min REAL,
  first_responder   TEXT,
  last_customer_at  INTEGER,
  last_staff_at     INTEGER,
  resolved_at       INTEGER,
  resolved_by       TEXT,
  close_note        TEXT,
  closed_at         INTEGER,
  confirmed         INTEGER,                       -- 1 ลูกค้ายืนยัน, 0 ไม่ยืนยัน, null ยังไม่ตอบ
  auto_closed       INTEGER NOT NULL DEFAULT 0,
  reopen_count      INTEGER NOT NULL DEFAULT 0,
  csat              INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tickets_group ON tickets(group_id, status);
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id   INTEGER,
  group_id    TEXT NOT NULL,
  user_id     TEXT,
  user_name   TEXT,
  is_staff    INTEGER NOT NULL DEFAULT 0,
  type        TEXT,
  text        TEXT,
  line_message_id TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_ticket ON messages(ticket_id);
-- ทุกครั้งที่ลูกค้ารอแล้วพนักงานตอบ บันทึก 1 แถว (ใช้วัด % ตอบภายใน SLA)
CREATE TABLE IF NOT EXISTS responses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id    INTEGER NOT NULL,
  group_id     TEXT NOT NULL,
  staff_id     TEXT,
  waited_from  INTEGER NOT NULL,
  responded_at INTEGER NOT NULL,
  minutes      REAL NOT NULL,
  within_sla   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
-- ลีดผู้สนใจแฟรนไชส์ / Catering จากทุกช่องทาง
CREATE TABLE IF NOT EXISTS leads (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  external_id  TEXT UNIQUE,                       -- เช่น meta:<leadgen_id> กันลีดซ้ำจาก webhook
  source       TEXT NOT NULL,                     -- facebook | instagram | tiktok | website | line | phone | manual | other
  lead_type    TEXT NOT NULL DEFAULT 'แฟรนไชส์',  -- แฟรนไชส์ | Catering
  name         TEXT,
  phone        TEXT,
  email        TEXT,
  location     TEXT,
  budget       TEXT,
  note         TEXT,
  form_name    TEXT,
  campaign     TEXT,
  created_at   INTEGER NOT NULL,                  -- เวลาที่ลูกค้ากรอกฟอร์ม
  received_at  INTEGER NOT NULL,                  -- เวลาที่ระบบได้รับ
  status       TEXT NOT NULL DEFAULT 'new',       -- new | contacted | meeting | won | lost | invalid
  status_by    TEXT,
  status_at    INTEGER,
  contacted_at INTEGER,
  contacted_by TEXT,
  duplicate_of INTEGER,
  reminded     INTEGER NOT NULL DEFAULT 0,
  raw          TEXT
);
CREATE INDEX IF NOT EXISTS idx_leads_phone ON leads(phone);
CREATE INDEX IF NOT EXISTS idx_leads_received ON leads(received_at);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

export function kvGet(db, k) {
  return db.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v ?? null;
}

export function kvSet(db, k, v) {
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
}
