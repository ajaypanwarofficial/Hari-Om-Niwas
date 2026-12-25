-- Hari Om Niwas kitchen orders (Cloudflare D1)
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created INTEGER NOT NULL,          -- ms since epoch
  by TEXT NOT NULL,                  -- 'guest' or the family member who added it
  stay_uid TEXT, stay_src TEXT, stay_start TEXT, stay_end TEXT,
  room TEXT,
  when_kind TEXT, when_text TEXT,    -- what the guest picked: now / 1h / breakfast / time
  serve_at INTEGER,                  -- ms since epoch
  too_soon INTEGER DEFAULT 0,        -- asked earlier than the dish can be ready
  items TEXT NOT NULL,               -- JSON [{name, hi, qty, price}]
  total INTEGER NOT NULL,
  note TEXT, note_hi TEXT,
  status TEXT NOT NULL,              -- new / ack / served / cancelled
  ack_by TEXT, ack_at INTEGER, served_by TEXT, served_at INTEGER,
  alerts INTEGER DEFAULT 0, last_alert INTEGER, reminded INTEGER DEFAULT 0,
  token TEXT, ip TEXT,
  acks TEXT                          -- {who: ms} who has tapped Got it
);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status);
CREATE INDEX IF NOT EXISTS orders_stay ON orders (stay_uid);
CREATE INDEX IF NOT EXISTS orders_created ON orders (created);
CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, at INTEGER, who TEXT, what TEXT);
CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, p256dh TEXT, auth TEXT, who TEXT, created INTEGER, last_ok INTEGER, lang TEXT);
-- 24 Dec 2026: one row per alert per phone. sent = we handed it to Apple/Google, got = the phone showed it. Kept 30 days.
CREATE TABLE IF NOT EXISTS rings (id TEXT PRIMARY KEY, who TEXT, kind TEXT, sent INTEGER, got INTEGER);
CREATE INDEX IF NOT EXISTS rings_who ON rings (who, sent);
CREATE TABLE IF NOT EXISTS paid (stay_uid TEXT PRIMARY KEY, amount INTEGER, method TEXT, who TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
-- 8 Dec: who has tapped Got it, {who: ms}
-- ALTER TABLE orders ADD COLUMN acks TEXT;
-- 9 Dec: each phone's alert language ('hi' default, 'en'). Status 'deleted' = a cancelled order removed from view.
-- ALTER TABLE subs ADD COLUMN lang TEXT;

-- 23 Dec 2026: laundry (src/laundry.js explains the counts). Rates, counts and the laundry's number are typed in the app, never here.
CREATE TABLE IF NOT EXISTS laundry_rates (id INTEGER PRIMARY KEY AUTOINCREMENT, rev INTEGER DEFAULT 1, name TEXT NOT NULL, hi TEXT, price INTEGER, ord INTEGER DEFAULT 0, removed INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS laundry_items (id INTEGER PRIMARY KEY AUTOINCREMENT, rev INTEGER DEFAULT 1, name TEXT NOT NULL, hi TEXT, rate INTEGER,
  own INTEGER DEFAULT 0, missing INTEGER DEFAULT 0, gone INTEGER DEFAULT 0, ord INTEGER DEFAULT 0, removed INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0);       -- archived: we own it, but it doesn't go to the laundry
-- the live table got that column with: ALTER TABLE laundry_items ADD COLUMN archived INTEGER DEFAULT 0;
CREATE TABLE IF NOT EXISTS laundry_bundles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rev INTEGER DEFAULT 1, key TEXT UNIQUE, created INTEGER, by TEXT, date TEXT,
  stay_uid TEXT, stay_src TEXT, stay_start TEXT, stay_end TEXT, partner TEXT,
  lines TEXT NOT NULL,               -- JSON [{id, name, hi, rate, price, sent, back, lost}]
  note TEXT, bill INTEGER,           -- bill: what the laundry charged; NULL = work it out from the lines
  open INTEGER DEFAULT 1,            -- 1 while pieces are still out
  back_at INTEGER, back_by TEXT, paid TEXT, removed INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS laundry_pays (id TEXT PRIMARY KEY, at INTEGER, who TEXT, method TEXT, amount INTEGER, billed INTEGER, bundles TEXT, was TEXT, undone INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS laundry_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, who TEXT, what TEXT, bundle INTEGER, item INTEGER);
-- one row per change: n makes changes take turns, key makes a repeated request harmless
CREATE TABLE IF NOT EXISTS laundry_lock (n INTEGER PRIMARY KEY, key TEXT UNIQUE);
