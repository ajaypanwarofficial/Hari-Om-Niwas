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
CREATE TABLE IF NOT EXISTS paid (stay_uid TEXT PRIMARY KEY, amount INTEGER, method TEXT, who TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
-- 8 Dec: who has tapped Got it, {who: ms}
-- ALTER TABLE orders ADD COLUMN acks TEXT;
-- 9 Dec: each phone's alert language ('hi' default, 'en'). Status 'deleted' = a cancelled order removed from view.
-- ALTER TABLE subs ADD COLUMN lang TEXT;
