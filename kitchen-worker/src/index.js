// Hari Om Niwas — kitchen orders
//
// Guests order from hariomniwas.in/stay. The order lands here, and every family phone that turned
// on alerts in the kitchen app (hariomniwas.in/kitchen) is pinged. The ping repeats every 2 minutes
// until someone taps "Got it". Orders can be edited, items added to a stay, and the stay's food bill
// read at checkout.
//
// Guest routes (no login; the order must carry the room-tag key the /stay page already has):
//   GET  /api/menu                    menu with today's "not available" marks
//   POST /api/order                   { items:[{name, qty, price}], when, time, note, room, k }
//                                     price = what the guest's page showed (old pages send none); 409 + today's prices if it changed
//   GET  /api/order/:id?t=token       the guest's own order status
// Family routes (Authorization: Bearer <token from /api/login>):
//   POST /api/login                   { pin, who } -> { token }
//   GET  /api/vapid                   public key for turning on alerts
//   POST /api/subscribe | /api/unsubscribe | /api/test-push
//   GET  /api/orders                  open orders + the last 36 hours
//   POST /api/orders/:id/(ack|served|cancel|reopen|delete)   delete = only a cancelled order
//   POST /api/orders/:id/move         { stayUid, from } put it on the other stay's bill (changeover days)
//   POST /api/lang                    this phone's alert language (hi/en)
//   PUT  /api/orders/:id              { items, serveAt, note } edit; total is worked out again
//   POST /api/staff-order             { stayUid, items, serveAt, note, served } add to a stay
//   GET  /api/stays                   stays with their orders, totals and paid status
//   POST /api/stays/paid              { stayUid, method, amount } / { stayUid, undo:true }
//   POST /api/menu/off                { name, off }
//   POST /api/menu/price              { name, price, from }   from = the price that phone showed; 409 if it changed meanwhile
//   GET  /api/settings                { upi }   shared app settings (anyone signed in)
//   POST /api/settings                { upi }   '' removes it
//   /api/laundry...                   linen, bundles, bills: see laundry.js (anyone signed in)
//
// Secrets: KITCHEN_PIN (Ajay sets it: npx wrangler secret put KITCHEN_PIN).
// The push (VAPID) key pair is made by the Worker on first use and kept in D1.

import { MENU, SECTIONS, DETAILS } from './menu.js';
import { laundry } from './laundry.js';
import { vapidKeys, sendPush } from './push.js';

const WHO = { mom: 'Mom', dad: 'Dad', ajay: 'Ajay', hon: 'HON phone' };
const WHO_HI = { mom: 'मम्मी', dad: 'पापा', ajay: 'अजय', hon: 'HON फ़ोन', guest: 'मेहमान' };
const ORIGINS = ['https://hariomniwas.in', 'https://www.hariomniwas.in'];
const IST = 330 * 60e3;
const MIN = 60e3, HOUR = 36e5;
const REPEAT_EVERY = 2 * MIN, MAIL_AFTER = 5 * MIN, MAX_ALERTS = 20, REMIND_BEFORE = 30 * MIN;
const BREAKFAST_HOUR = 9;
// Kitchen captain: one person at a time (Mom by default). Only the captain can change anything;
// everyone else sees the live status. Anyone can tap "make me captain" to take over (e.g. Mom's phone died).
// Alerts: every phone gets the first ring. After that only the captain's phones repeat, until the captain
// taps "Got it". If the captain hasn't tapped within ESCALATE (or has no phone with alerts on), everyone rings again.
const DEFAULT_CAPTAIN = 'mom', ESCALATE_AFTER = 3;   // rings: the first + 2 repeats to the captain (~6 min), then everyone
const acksOf = (o) => { try { return JSON.parse(o.acks || '{}'); } catch (e) { return {}; } };
async function captainOf(env) {
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k = 'captain'").first();
  return row && WHO[row.v] ? row.v : DEFAULT_CAPTAIN;
}
// Should this person's phones ring again for this order?
function stillRings(o, who, captain, captainHasPhone) {
  if (o.status !== 'new') return false;                        // a captain has tapped Got it: everyone stops
  if (who === captain) return true;
  // counted in rings, not minutes, so a night-deferred order still gives the captain her own rings at 6 am
  return !captainHasPhone || o.alerts >= ESCALATE_AFTER;
}

// ---------- small helpers ----------
const now = () => Date.now();
function cors(req) {
  const o = req.headers.get('Origin') || '';
  const ok = ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, PUT',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
function json(req, status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(req) } });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sha(text) { return (await hmacHex('hon-kitchen', text)).slice(0, 24); }
function same(a, b) {   // constant-time string compare
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const randomToken = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B-\u001F]/g, '').trim().slice(0, n);

// IST calendar helpers (Workers run in UTC)
const istDate = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const istHour = (ms) => new Date(ms + IST).getUTCHours();
const istAt = (date, h, m) => Date.parse(date + 'T00:00:00Z') - IST + (h * 60 + (m || 0)) * MIN;   // 'YYYY-MM-DD' h:m IST -> ms

// "7:40 बजे शाम" (+ "कल" when it is tomorrow) for the Hindi push text
function hiTime(ms, ref) {
  const d = new Date(ms + IST), h = d.getUTCHours(), m = d.getUTCMinutes();
  const part = h < 4 ? 'रात' : h < 12 ? 'सुबह' : h < 16 ? 'दोपहर' : h < 20 ? 'शाम' : 'रात';
  const dd = istDate(ms), today = istDate(ref || now());
  const day = dd === today ? '' : dd === istDate((ref || now()) + 24 * HOUR) ? 'कल ' : dd + ' ';
  return day + part + ' ' + ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + ' बजे';
}

// "tomorrow 7:40 pm" for phones set to English
function enTime(ms, ref) {
  const d = new Date(ms + IST), h = d.getUTCHours(), m = d.getUTCMinutes();
  const dd = istDate(ms), today = istDate(ref || now());
  const day = dd === today ? '' : dd === istDate((ref || now()) + 24 * HOUR) ? 'tomorrow ' : dd + ' ';
  return day + ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' am' : ' pm');
}

// ---------- auth ----------
async function tokenFor(env, who) { return who + '.' + (await hmacHex(env.KITCHEN_PIN, 'staff:' + who)).slice(0, 32); }
async function staff(req, env) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const who = t.split('.')[0];
  if (!env.KITCHEN_PIN || !WHO[who]) return null;
  return same(t, await tokenFor(env, who)) ? who : null;
}

// ---------- the calendar: which stay is this? ----------
let calCache = { at: 0, data: null };
async function calendar(env) {
  if (calCache.data && now() - calCache.at < 5 * MIN) return calCache.data;
  for (let i = 0; i < 2 && !(calCache.data && now() - calCache.at < 5 * MIN); i++) {
    try {
      const r = await fetch(env.SITE + '/dashboard/calendar.json?v=' + Math.floor(now() / MIN) + i, { cf: { cacheTtl: 60 } });
      if (r.ok) calCache = { at: now(), data: await r.json() };
    } catch (e) { /* try once more, then keep the old copy */ }
  }
  return calCache.data || { bookings: [] };
}
// Same rule as the /stay gate: every platform entry up to 30 nights, and direct bookings.
const isStay = (b) => b.nights <= 30 && (b.source !== 'manual' || b.kind === 'direct');
// The calendar names every dashboard entry "Blocked". Only direct bookings count as stays, so here that name means a direct booking
// (applied when reading, so orders saved earlier as "Blocked" are fixed too).
const srcName = (s) => (s === 'Blocked' ? 'Direct' : s);
// A stay's bill is kept under our own reference (HON-270110-A), which the calendar sync gives every stay and keeps when dates change.
// Bills saved before that (31 Dec 2026) are under the platform's ID. Nothing in them is rewritten: findStay knows both, so they
// open on the same stay. "uid" in this file and in the app means this key, whichever kind it is.
const stayKey = (b) => b.ref || b.uid;
const findStay = (list, key) => (key ? list.find((b) => b.ref === key) || list.find((b) => b.uid === key) || list.find((b) => (b.was || []).includes(key)) : null) || null;
const stayOut = (b) => ({ uid: stayKey(b), ...(b.ref ? { ref: b.ref } : {}), src: srcName(b.sourceName), start: b.start, end: b.end });
const staysIn = (cal) => (cal.bookings || []).filter(isStay);
// The key for any ID a stay has had. "gone" is the calendar's list of stays that were cancelled or dropped out.
const keyOf = (cal, k) => { const b = findStay(staysIn(cal), k) || findStay(cal.gone || [], k); return b ? stayKey(b) : k || null; };
// A saved stay as the calendar has it now (dates can have changed since). Gone from the calendar: as it was saved.
function stayNow(cal, s) {
  if (!s) return s;
  const b = findStay(staysIn(cal), s.uid), uid = keyOf(cal, s.uid);
  return b ? stayOut(b) : { ...s, uid, ...(/^HON-/.test(uid) ? { ref: uid } : {}) };
}
async function stayAt(env, ms) {
  const cal = await calendar(env), day = istDate(ms);
  // In-house from check-in day through checkout day (covers late checkouts).
  const here = (cal.bookings || []).filter((b) => isStay(b) && b.start <= day && day <= b.end);
  if (here.length < 2) return here[0] || null;
  // Changeover day (Ajay, 31 Dec 2026): ordered before 10 am (checkout) = the leaving guest's bill, from 10 am = the arriving guest's.
  // The odd one out is moved by hand (/api/orders/:id/move). The /stay gate keeps its own noon rule.
  const leaving = ms < istAt(day, 10);
  const pick = here.filter((b) => (leaving ? b.start < day : b.end > day));
  const list = pick.length ? pick : here;
  return list.reduce((a, b) => (b.start > a.start ? b : a));
}

// The stays an order could belong to: everyone in the house on the day it was placed. More than one only on a changeover day.
async function billsFor(env, orders) {
  const cal = await calendar(env), list = staysIn(cal);
  return orders.map((o) => {
    const v = { ...o, stay: stayNow(cal, o.stay) };
    const day = istDate(v.created);
    const bills = list.filter((b) => b.start <= day && day <= b.end).map(stayOut);
    if (v.stay && !bills.some((b) => b.uid === v.stay.uid)) bills.push(v.stay);
    bills.sort((a, b) => (a.start < b.start ? -1 : 1));
    return bills.length > 1 || (bills.length && !v.stay) ? { ...v, bills } : v;
  });
}

// ---------- room-tag key (same key that unlocks Wi-Fi on /stay) ----------
async function keyOk(env, k) {
  if (!k || k.length > 200) return false;
  const h = await sha('k:' + k);
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k = 'roomkey'").first();
  if (row && row.v === h) return true;
  if (env.DEV_ROOM_KEY) return same(k, env.DEV_ROOM_KEY);
  try {
    const r = await env.SYNC.fetch('https://hon-sync-timer/wifi?k=' + encodeURIComponent(k));
    if (r.status !== 200) return false;
  } catch (e) { return false; }
  await env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('roomkey', ?)").bind(h).run();
  return true;
}

// ---------- menu & items ----------
async function offList(env) {
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k = 'off'").first();
  return row ? JSON.parse(row.v) : [];
}
// Prices changed in the family app: { dish name: rupees }. Everything else keeps its price from menu.js.
async function priceList(env) {
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k = 'prices'").first();
  return row ? JSON.parse(row.v) : {};
}
const PRICE_MIN = 1, PRICE_MAX = 5000;
const goodPrice = (n) => Number.isInteger(n) && n >= PRICE_MIN && n <= PRICE_MAX;
const priceOf = (name, prices) => (goodPrice(prices[name]) ? prices[name] : MENU[name].price);
const allPrices = (prices) => Object.fromEntries(Object.keys(MENU).map((name) => [name, priceOf(name, prices)]));

// Guest items: names must be on the menu; the price always comes from the menu.
// If the guest's page showed a different price, nothing is ordered: the page shows the new one and asks again.
function guestItems(list, off, prices) {
  if (!Array.isArray(list) || !list.length || list.length > 30) throw new Error('Nothing to order.');
  const out = [];
  let moved = false;
  for (const x of list) {
    const m = MENU[x && x.name], qty = Math.floor(+(x && x.qty));
    if (!m) throw new Error('Not on the menu: ' + clean(x && x.name, 60));
    if (off.includes(m.name)) throw new Error(m.name + ' is not available today.');
    if (!(qty >= 1 && qty <= 20)) throw new Error('Bad quantity.');
    const price = priceOf(m.name, prices);
    if (x.price != null && x.price !== price) moved = true;
    const dup = out.find((o) => o.name === m.name);
    if (dup) dup.qty = Math.min(20, dup.qty + qty); else out.push({ name: m.name, hi: m.hi, qty, price });
  }
  if (moved) throw Object.assign(new Error('Some prices have changed. Please check the total and send again.'), { prices: allPrices(prices) });
  return out;
}
// Family items: menu items or anything custom with its own price (e.g. a late-checkout chai on the house = ₹0).
function staffItems(list, prices) {
  if (!Array.isArray(list) || list.length > 40) throw new Error('Bad items.');
  return list.map((x) => {
    const name = clean(x && x.name, 60), m = MENU[name];
    const qty = Math.floor(+x.qty), price = x.price == null && m ? priceOf(name, prices) : Math.round(+x.price);
    if (!name || !(qty >= 1 && qty <= 99) || !(price >= 0 && price <= 50000)) throw new Error('Bad item: ' + name);
    return { name, hi: m ? m.hi : clean(x.hi, 60) || name, qty, price };
  });
}
const totalOf = (items) => items.reduce((n, i) => n + i.qty * i.price, 0);
const notice = (items) => Math.max(0, ...items.map((i) => (MENU[i.name] || {}).notice || 0));
const itemsHi = (items) => items.map((i) => i.qty + ' × ' + i.hi).join(', ');
const itemsEn = (items) => items.map((i) => i.qty + ' × ' + i.name).join(', ');

// When the guest wants it, as a clock time.
function serveTime(when, time, created, needH) {
  let at, kind = when, text;
  if (when === '1h') { at = created + HOUR; text = 'In about an hour'; }
  else if (when === 'breakfast') {
    const d = istHour(created) < 5 ? istDate(created) : istDate(created + 24 * HOUR);
    at = istAt(d, BREAKFAST_HOUR); text = 'Breakfast tomorrow';
  } else if (when === 'time' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(time || '')) {
    const [h, m] = time.split(':').map(Number);
    at = istAt(istDate(created), h, m);
    if (at < created - 10 * MIN) at += 24 * HOUR;     // a time already gone = tomorrow
    text = 'At ' + time;
  } else { kind = 'now'; at = created; text = 'Now'; }
  return { at, kind, text, tooSoon: at < created + needH * HOUR - 5 * MIN ? 1 : 0 };
}

async function translate(env, text) {
  if (!text || !env.AI) return null;
  try {
    const r = await Promise.race([
      env.AI.run('@cf/meta/m2m100-1.2b', { text, source_lang: 'english', target_lang: 'hindi' }),
      sleep(4000).then(() => null),
    ]);
    return r && r.translated_text ? clean(r.translated_text, 600) : null;
  } catch (e) { return null; }
}

// ---------- push ----------
// trace = { id, kind }: write one log line with what each phone's push service answered (201 = accepted by Apple/Google).
// Accepted only means the push service took it; if a phone still didn't ring, the cause is on the phone (Focus, silent, settings).
async function pushAll(env, message, exceptEndpoint, onlyWho, trace) {
  const subs = (await env.DB.prepare('SELECT * FROM subs').all()).results || [];
  if (!subs.length) { if (trace) await log(env, trace.id, 'system', 'push ' + trace.kind + ': no phones signed up').catch(() => {}); return 0; }
  const keys = await vapidKeys(env.DB);
  let sent = 0;
  const res = [];
  // r lets a phone tell us when it really showed the alert (POST /api/got). Noted alongside, never before: the alert must not wait for it.
  const to = subs.filter((s) => s.endpoint !== exceptEndpoint && (!onlyWho || onlyWho(s.who)))
    .map((s) => ({ ...s, r: [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('') }));
  const noted = to.length ? env.DB.batch(to.map((s) => env.DB.prepare('INSERT INTO rings (id, who, kind, sent) VALUES (?, ?, ?, ?)').bind(s.r, s.who, message.tag || '', now()))).catch(() => {}) : null;
  await Promise.all(to.map(async (s) => {
    try {
      // phones set to English get the message's English text, when it has one
      const { en, ...base } = message;   // never send both languages: keeps the payload small
      const msg = s.lang === 'en' && en ? { ...base, ...en } : { ...base };
      msg.r = s.r;
      const st = await sendPush(keys, s, msg, 'mailto:stay@hariomniwas.in');
      res.push(s.who + (s.endpoint.includes('apple') ? '/iphone' : '/android') + ' ' + st);
      // 404/410 = phone dropped it. 400/403 = made for another key (e.g. a rebuilt database), or a passing fault at Apple/Google:
      // keep a phone that worked in the last 3 days, so one bad minute can't sign everybody off.
      const fresh = Math.max(s.last_ok || 0, s.created || 0) > now() - 72 * HOUR;
      if ([404, 410].includes(st) || ([400, 403].includes(st) && !fresh)) await env.DB.prepare('DELETE FROM subs WHERE endpoint = ?').bind(s.endpoint).run();
      else if (st < 300) { sent++; await env.DB.prepare('UPDATE subs SET last_ok = ? WHERE endpoint = ?').bind(now(), s.endpoint).run(); }
    } catch (e) { res.push(s.who + ' error: ' + String(e && e.message || e).slice(0, 60)); /* one bad phone must not stop the others */ }
  }));
  await noted;
  if (trace) await log(env, trace.id, 'system', 'push ' + trace.kind + ': ' + (res.join(', ') || 'no phone matched')).catch(() => {});
  return sent;
}
function orderPush(o, kind, captain) {
  const items = JSON.parse(o.items);
  const title = kind === 'escalate' ? '⚠️ ऑर्डर #' + o.id + ' — कप्तान (' + WHO_HI[captain] + ') ने नहीं देखा'
    : kind === 'repeat' ? '⏰ ऑर्डर #' + o.id + ' — अभी तक नहीं देखा'
    : kind === 'remind' ? '🍳 ऑर्डर #' + o.id + ' — 30 मिनट में परोसना है'
    : '🔔 नया ऑर्डर #' + o.id + ' · ₹' + o.total;
  const titleEn = kind === 'escalate' ? '⚠️ Order #' + o.id + ' — captain (' + WHO[captain] + ') hasn\'t seen it'
    : kind === 'repeat' ? '⏰ Order #' + o.id + ' — not seen yet'
    : kind === 'remind' ? '🍳 Order #' + o.id + ' — serve in 30 minutes'
    : '🔔 New order #' + o.id + ' · ₹' + o.total;
  const when = o.when_kind === 'now' ? 'अभी' : hiTime(o.serve_at);
  const whenEn = o.when_kind === 'now' ? 'now' : enTime(o.serve_at);
  return {
    title,
    body: itemsHi(items) + '\nपरोसना: ' + when + (o.note_hi || o.note ? '\n“' + (o.note_hi || o.note) + '”' : ''),
    en: { title: titleEn, body: itemsEn(items) + '\nServe: ' + whenEn + (o.note ? '\n“' + o.note + '”' : '') },
    tag: 'order-' + o.id,
    url: '/kitchen/#o' + o.id,
    loud: true,
  };
}

// ---------- order rows for the app ----------
function view(o) {
  return {
    id: o.id, created: o.created, by: o.by, status: o.status,
    stay: o.stay_uid ? { uid: o.stay_uid, src: srcName(o.stay_src), start: o.stay_start, end: o.stay_end } : null,
    room: o.room, whenKind: o.when_kind, whenText: o.when_text, serveAt: o.serve_at, tooSoon: !!o.too_soon,
    items: JSON.parse(o.items), total: o.total, note: o.note, noteHi: o.note_hi,
    ackBy: o.ack_by, ackAt: o.ack_at, servedBy: o.served_by, servedAt: o.served_at, acks: acksOf(o),
  };
}
async function log(env, id, who, what) {
  await env.DB.prepare('INSERT INTO log (order_id, at, who, what) VALUES (?, ?, ?, ?)').bind(id, now(), who, clean(what, 500)).run();
}
async function getOrder(env, id) { return env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first(); }

// ---------- routes ----------
async function guestOrder(req, env, ctx) {
  const b = await req.json().catch(() => null);
  if (!b) return json(req, 400, { error: 'Bad request.' });
  if (!(await keyOk(env, String(b.k || '')))) { await sleep(800); return json(req, 403, { error: 'no-key' }); }
  // The page gives each order its own random number and sends it again when the signal drops: the same number is the same order.
  const rid = /^[0-9a-f]{32}$/.test(b.rid || '') ? b.rid : null;
  const placed = (r) => json(req, 200, { id: r.id, token: r.token, serveAt: r.serve_at, total: r.total, tooSoon: !!r.too_soon, items: JSON.parse(r.items) });
  const sent = () => env.DB.prepare('SELECT * FROM orders WHERE token = ?').bind(rid).first();
  const before = rid && await sent();
  if (before) return placed(before);
  const ip = await sha('ip:' + (req.headers.get('CF-Connecting-IP') || ''));
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM orders WHERE ip = ? AND created > ?').bind(ip, now() - HOUR).first();
  if (recent.n >= 10) return json(req, 429, { error: 'Too many orders in an hour. Please message us on WhatsApp.' });
  let items;
  const off = await offList(env), prices = await priceList(env);
  try { items = guestItems(b.items, off, prices); } catch (e) { return json(req, e.prices ? 409 : 400, { error: e.message, prices: e.prices }); }
  const created = now();
  const st = serveTime(b.when, b.time, created, notice(items));
  const stay = await stayAt(env, created);
  const note = clean(b.note, 500) || null;
  const noteHi = await translate(env, note);
  const token = rid || randomToken();
  const room = ['bedroom', 'living'].includes(b.room) ? b.room : null;
  const r = await env.DB.prepare(`INSERT INTO orders (created, by, stay_uid, stay_src, stay_start, stay_end, room, when_kind, when_text,
      serve_at, too_soon, items, total, note, note_hi, status, alerts, last_alert, token, ip)
      SELECT ?, 'guest', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM orders WHERE token = ?) RETURNING *`)
    .bind(created, stay ? stayKey(stay) : null, stay ? srcName(stay.sourceName) : null, stay ? stay.start : null, stay ? stay.end : null,
      room, st.kind, st.text, st.at, st.tooSoon, JSON.stringify(items), totalOf(items), note, noteHi, created, token, ip, token).first();
  if (!r) return placed(await sent());   // two tries arrived together: the other one saved it
  // The order is saved: from here nothing may fail the request, or the guest would also send it on WhatsApp.
  ctx.waitUntil(pushAll(env, orderPush(r, 'new'), null, null, { id: r.id, kind: 'new' }).catch(() => {}));
  try { await log(env, r.id, 'guest', 'placed: ' + items.map((i) => i.qty + ' × ' + i.name).join(', ')); } catch (e) { /* log only */ }
  return placed(r);
}

async function guestStatus(req, env, id, url) {
  const o = await getOrder(env, id);
  if (!o || !same(url.searchParams.get('t') || '', o.token || '')) { await sleep(500); return json(req, 404, { error: 'Not found.' }); }
  const v = view(o);
  return json(req, 200, { id: v.id, status: v.status === 'deleted' ? 'cancelled' : v.status, serveAt: v.serveAt, items: v.items, total: v.total, seenAt: v.ackAt });
}

async function staffRoute(req, env, ctx, url, who) {
  const p = url.pathname, m = req.method;
  const body = m === 'GET' ? {} : await req.json().catch(() => ({}));

  if (p === '/api/vapid') return json(req, 200, { key: (await vapidKeys(env.DB)).pub });
  if (p === '/api/subscribe' && m === 'POST') {
    const s = body.subscription || {};
    if (!/^https:\/\//.test(s.endpoint || '') || !s.keys || !s.keys.p256dh || !s.keys.auth) return json(req, 400, { error: 'Bad subscription.' });
    // One phone per person: the newest sign-up wins, so re-installing the app can't leave a second copy ringing.
    const older = (await env.DB.prepare('SELECT * FROM subs WHERE who = ? AND endpoint != ?').bind(who, s.endpoint).all()).results || [];
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO subs (endpoint, p256dh, auth, who, created, last_ok, lang) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(s.endpoint, s.keys.p256dh, s.keys.auth, who, now(), now(), body.lang === 'en' ? 'en' : 'hi'),
      env.DB.prepare('DELETE FROM subs WHERE who = ? AND endpoint != ?').bind(who, s.endpoint),
    ]);
    // Tell the replaced phone, so nobody is left waiting for alerts that now ring somewhere else.
    if (older.length) ctx.waitUntil(vapidKeys(env.DB).then((keys) => Promise.all(older.map((o) => sendPush(keys, o, {
      ...(o.lang === 'en' ? { title: '🔕 Alerts moved to another phone', body: 'Orders for ' + WHO[who] + ' now ring on the phone signed in last. To get them here, open the app and turn on alerts.' }
        : { title: '🔕 अलर्ट अब दूसरे फ़ोन पर', body: WHO_HI[who] + ' के ऑर्डर अब दूसरे फ़ोन पर बजेंगे। यहाँ चाहिए तो ऐप खोलकर अलर्ट चालू करें।' }),
      tag: 'moved', url: '/kitchen/', loud: true }, 'mailto:stay@hariomniwas.in').catch(() => {})))).catch(() => {}));
    return json(req, 200, { ok: true });
  }
  // Is this phone still the one that rings for this person?
  if (p === '/api/alerts-on' && m === 'POST') {
    const on = await env.DB.prepare('SELECT 1 FROM subs WHERE endpoint = ? AND who = ?').bind(String(body.endpoint || ''), who).first();
    return json(req, 200, { on: !!on });
  }
  // This phone's language for its alerts (each phone chooses for itself; not a captain thing)
  if (p === '/api/lang' && m === 'POST') {
    await env.DB.prepare('UPDATE subs SET lang = ? WHERE endpoint = ? AND who = ?').bind(body.lang === 'en' ? 'en' : 'hi', String(body.endpoint || ''), who).run();
    return json(req, 200, { ok: true });
  }
  if (p === '/api/unsubscribe' && m === 'POST') {
    await env.DB.prepare('DELETE FROM subs WHERE endpoint = ? AND who = ?').bind(String(body.endpoint || ''), who).run();
    return json(req, 200, { ok: true });
  }
  if (p === '/api/test-push' && m === 'POST') {
    const to = WHO[body.who] ? body.who : who;   // one person's phone, never everyone's
    const n = await pushAll(env, { title: '🔔 टेस्ट — Test alert', body: WHO_HI[who] + ' ने टेस्ट भेजा। अलर्ट काम कर रहा है।', en: { title: '🔔 Test alert', body: WHO[who] + ' sent a test. Alerts are working.' }, tag: 'test', url: '/kitchen/', loud: true }, null, (w) => w === to, { id: null, kind: 'test from ' + who });
    return json(req, 200, { sent: n });
  }
  if (p === '/api/subs' && m === 'GET') {
    const r = (await env.DB.prepare('SELECT who, created, last_ok FROM subs ORDER BY who').all()).results;
    const last = await env.DB.prepare('SELECT who, MAX(sent) AS sent, got FROM rings GROUP BY who').all().catch(() => ({ results: [] }));
    r.forEach((s) => { const g = last.results.find((x) => x.who === s.who); s.last = g ? { sent: g.sent, got: g.got } : null; });
    return json(req, 200, { subs: r });
  }

  // Laundry has no captain: anyone signed in can do everything.
  if (p === '/api/laundry' || p.startsWith('/api/laundry/')) return laundry(req, env, { json, now, clean, istDate, calendar, isStay, findStay, stayOut, stayNow }, url, who, body || {});

  const captain = await captainOf(env);
  if (p === '/api/captain' && m === 'POST') {
    if (captain !== who) {
      // compare-and-set: if two people tap at once, only one becomes captain
      const row = await env.DB.prepare("SELECT v FROM kv WHERE k = 'captain'").first();
      const r = row
        ? await env.DB.prepare("UPDATE kv SET v = ? WHERE k = 'captain' AND v = ?").bind(who, row.v).run()
        : await env.DB.prepare("INSERT OR IGNORE INTO kv (k, v) VALUES ('captain', ?)").bind(who).run();
      if (!r.meta.changes) return json(req, 200, { captain: await captainOf(env) });
      await log(env, null, who, 'took over as captain from ' + captain);
      ctx.waitUntil(pushAll(env, { title: '👑 अब ' + WHO_HI[who] + ' कप्तान हैं', body: WHO_HI[captain] + ' अब सिर्फ़ देख सकते हैं। Orders now ring on ' + WHO[who] + "'s phone.", en: { title: '👑 ' + WHO[who] + ' is now kitchen captain', body: WHO[captain] + ' can only view now. Orders ring on ' + WHO[who] + "'s phone." }, tag: 'captain', url: '/kitchen/', loud: false }, body.endpoint).catch(() => {}));
    }
    return json(req, 200, { captain: who });
  }
  // Everything below that changes something is for the kitchen captain only (shared app settings are for everyone).
  const changes = m !== 'GET' && !['/api/subscribe', '/api/unsubscribe', '/api/test-push', '/api/lang', '/api/settings'].includes(p);
  if (changes && who !== captain) return json(req, 403, { error: 'सिर्फ़ कप्तान बदल सकते हैं — only the captain (' + WHO_HI[captain] + ') can change this. Tap “मुझे कप्तान बनाओ” first.', captain });

  if (p === '/api/orders' && m === 'GET') {
    const r = (await env.DB.prepare("SELECT * FROM orders WHERE status != 'deleted' AND (status IN ('new','ack') OR created > ? OR served_at > ?) ORDER BY serve_at")
      .bind(now() - 36 * HOUR, now() - 36 * HOUR).all()).results;
    return json(req, 200, { now: now(), captain, orders: await billsFor(env, r.map(view)), off: await offList(env) });
  }

  let mm = p.match(/^\/api\/orders\/(\d+)(?:\/(ack|served|cancel|reopen|delete|move))?$/);
  if (mm) {
    const id = +mm[1], act = mm[2], o = await getOrder(env, id);
    if (!o || o.status === 'deleted') return json(req, 404, { error: 'No such order.' });
    if (act === 'move' && m === 'POST') {   // to the other stay's bill
      const [v] = await billsFor(env, [view(o)]);
      const cal = await calendar(env);   // keyOf: a phone can still show the older ID
      const to = (v.bills || []).find((b) => b.uid === keyOf(cal, body.stayUid));
      if (!to) return json(req, 400, { error: 'यह ऑर्डर उस बिल में नहीं जा सकता — this order can\'t go on that bill.' });
      // "from" is the bill the phone was showing: if another phone moved it meanwhile, say so
      if (keyOf(cal, body.from) !== keyOf(cal, o.stay_uid)) return json(req, 409, { error: 'बिल अभी किसी और ने बदला है, फिर देखें — someone just changed this bill, look again.' });
      const done = await env.DB.prepare('UPDATE orders SET stay_uid = ?, stay_src = ?, stay_start = ?, stay_end = ? WHERE id = ? AND stay_uid IS ?')
        .bind(to.uid, to.src, to.start, to.end, id, o.stay_uid).run();
      if (!done.meta.changes) return json(req, 409, { error: 'बिल अभी किसी और ने बदला है, फिर देखें — someone just changed this bill, look again.' });
      if (to.uid !== keyOf(cal, o.stay_uid)) await log(env, id, who, 'bill: ' + (o.stay_uid ? srcName(o.stay_src) + ' ' + o.stay_start + ' to ' + o.stay_end : 'none') + ' -> ' + to.src + ' ' + to.start + ' to ' + to.end);
      return json(req, 200, (await billsFor(env, [view(await getOrder(env, id))]))[0]);
    }
    if (act && m === 'POST') {
      const t = now();
      if (act === 'ack') {
        const a = acksOf(o);
        if (a[who] || o.status === 'served' || o.status === 'cancelled') return json(req, 200, view(o));
        // merged in SQL so two people tapping at the same moment can't overwrite each other
        await env.DB.prepare("UPDATE orders SET status = CASE WHEN status = 'new' THEN 'ack' ELSE status END, ack_by = COALESCE(ack_by, ?), ack_at = COALESCE(ack_at, ?), acks = json_set(COALESCE(acks, '{}'), '$.' || ?, ?) WHERE id = ?")
          .bind(who, t, who, t, id).run();
        // A quiet note to the others; same tag, so it replaces the order's ringing alert on their phones.
        ctx.waitUntil(pushAll(env, { title: '✓ ' + WHO_HI[who] + ' ने ऑर्डर #' + id + ' देख लिया', body: itemsHi(JSON.parse(o.items)), en: { title: '✓ ' + WHO[who] + ' saw order #' + id, body: itemsEn(JSON.parse(o.items)) }, tag: 'order-' + id, url: '/kitchen/#o' + id, loud: false }, body.endpoint));
      } else if (act === 'served') {
        await env.DB.prepare("UPDATE orders SET status = 'served', served_by = ?, served_at = ?, ack_by = COALESCE(ack_by, ?), ack_at = COALESCE(ack_at, ?) WHERE id = ?").bind(who, t, who, t, id).run();
        ctx.waitUntil(pushAll(env, { title: '✅ ऑर्डर #' + id + ' परोस दिया — ' + WHO_HI[who], body: itemsHi(JSON.parse(o.items)), en: { title: '✅ Order #' + id + ' served — ' + WHO[who], body: itemsEn(JSON.parse(o.items)) }, tag: 'order-' + id, url: '/kitchen/#o' + id, loud: false }, body.endpoint));
      } else if (act === 'cancel') {
        await env.DB.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").bind(id).run();
      } else if (act === 'delete') {
        if (o.status !== 'cancelled') return json(req, 400, { error: 'पहले रद्द करें — cancel the order first, then delete it.' });
        await env.DB.prepare("UPDATE orders SET status = 'deleted' WHERE id = ? AND status = 'cancelled'").bind(id).run();
      } else if (act === 'reopen') {
        await env.DB.prepare("UPDATE orders SET status = 'ack', served_at = NULL, served_by = NULL, ack_by = COALESCE(ack_by, ?), ack_at = COALESCE(ack_at, ?), alerts = ? WHERE id = ?").bind(who, t, MAX_ALERTS, id).run();
      }
      await log(env, id, who, act);
      return json(req, 200, (await billsFor(env, [view(await getOrder(env, id))]))[0]);
    }
    if (!act && m === 'PUT') {
      let items;
      const prices = await priceList(env);
      try { items = staffItems(body.items, prices); } catch (e) { return json(req, 400, { error: e.message }); }
      if (!items.length) return json(req, 400, { error: 'An order needs at least one item. Cancel it instead.' });
      const asked = Number.isFinite(+body.serveAt) && +body.serveAt > 0 ? +body.serveAt : null;
      const serveAt = asked != null && Math.floor(asked / MIN) !== Math.floor(o.serve_at / MIN) ? asked : o.serve_at;
      const note = body.note === undefined ? o.note : clean(body.note, 500) || null;
      const noteHi = note === o.note ? o.note_hi : await translate(env, note);
      const before = JSON.parse(o.items).map((i) => i.qty + '×' + i.name + '@' + i.price).join(', ');
      const kind = serveAt !== o.serve_at ? 'time' : o.when_kind;
      const moved = serveAt !== o.serve_at;
      await env.DB.prepare('UPDATE orders SET items = ?, total = ?, serve_at = ?, when_kind = ?, too_soon = ?, note = ?, note_hi = ?, reminded = ? WHERE id = ?')
        .bind(JSON.stringify(items), totalOf(items), serveAt, kind, moved ? 0 : o.too_soon, note, noteHi, moved ? 0 : o.reminded, id).run();
      await log(env, id, who, 'edited: ' + before + ' -> ' + items.map((i) => i.qty + '×' + i.name + '@' + i.price).join(', ') + (serveAt !== o.serve_at ? '; time ' + new Date(serveAt).toISOString() : ''));
      return json(req, 200, (await billsFor(env, [view(await getOrder(env, id))]))[0]);
    }
    if (!act && m === 'GET') {
      const lg = (await env.DB.prepare('SELECT at, who, what FROM log WHERE order_id = ? ORDER BY at').bind(id).all()).results;
      return json(req, 200, { ...view(o), log: lg });
    }
  }

  if (p === '/api/staff-order' && m === 'POST') {
    let items;
    const prices = await priceList(env);
    try { items = staffItems(body.items, prices); } catch (e) { return json(req, 400, { error: e.message }); }
    if (!items.length) return json(req, 400, { error: 'Add at least one item.' });
    const t = now(), serveAt = Number.isFinite(+body.serveAt) && +body.serveAt > 0 ? +body.serveAt : t;
    let stay = null;
    if (body.stayUid) {
      stay = findStay((await calendar(env)).bookings || [], body.stayUid);
      if (!stay) {   // gone from the calendar feed: take it from that stay's earlier orders
        const o = await env.DB.prepare('SELECT stay_uid, stay_src, stay_start, stay_end FROM orders WHERE stay_uid = ? LIMIT 1').bind(body.stayUid).first();
        if (!o) return json(req, 400, { error: 'That stay is not in the calendar any more.' });
        stay = { uid: o.stay_uid, sourceName: o.stay_src, start: o.stay_start, end: o.stay_end };
      }
    } else if (!body.noStay) stay = await stayAt(env, t);
    const note = clean(body.note, 500) || null;
    const served = !!body.served;
    const r = await env.DB.prepare(`INSERT INTO orders (created, by, stay_uid, stay_src, stay_start, stay_end, when_kind, when_text, serve_at,
        items, total, note, status, ack_by, ack_at, served_by, served_at, acks, alerts, last_alert) VALUES (?, ?, ?, ?, ?, ?, 'time', 'Added by family', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) RETURNING *`)
      .bind(t, who, stay ? stayKey(stay) : null, stay ? srcName(stay.sourceName) : null, stay ? stay.start : null, stay ? stay.end : null, serveAt,
        JSON.stringify(items), totalOf(items), note, served ? 'served' : 'ack', who, t, served ? who : null, served ? t : null,
        JSON.stringify({ [who]: t }), served ? MAX_ALERTS : 0).first();
    await log(env, r.id, who, 'added by family: ' + items.map((i) => i.qty + ' × ' + i.name + ' @' + i.price).join(', '));
    return json(req, 200, (await billsFor(env, [view(r)]))[0]);
  }

  if (p === '/api/stays' && m === 'GET') {
    const cal = await calendar(env), today = istDate(now());
    const since = istDate(now() - 45 * 24 * HOUR);
    const orders = await billsFor(env, (await env.DB.prepare("SELECT * FROM orders WHERE status NOT IN ('cancelled','deleted') AND (stay_end >= ? OR stay_uid IS NULL AND created > ?) ORDER BY created")
      .bind(since, now() - 45 * 24 * HOUR).all()).results.map(view));
    const paid = Object.fromEntries(((await env.DB.prepare('SELECT * FROM paid ORDER BY at').all()).results || []).map((x) => [keyOf(cal, x.stay_uid), x]));   // the latest wins
    const map = new Map();
    for (const b of staysIn(cal)) {
      if (b.end >= since && b.start <= istDate(now() + 2 * 24 * HOUR)) map.set(stayKey(b), { ...stayOut(b), nights: b.nights, orders: [] });
    }
    for (const o of orders) {
      const k = o.stay ? o.stay.uid : 'none-' + istDate(o.created);
      if (!map.has(k)) map.set(k, o.stay ? { ...o.stay, orders: [] } : { uid: k, src: null, start: istDate(o.created), end: istDate(o.created), orders: [] });
      map.get(k).orders.push(o);
    }
    const stays = [...map.values()].map((s) => ({
      ...s, total: s.orders.reduce((n, o) => n + o.total, 0),
      // "here now" = checked in: from check-in (12 noon) on arrival day to 12 noon on checkout day (checkout 10 am + a little grace)
      current: now() >= Date.parse(s.start + 'T12:00:00+05:30') && now() < Date.parse(s.end + 'T12:00:00+05:30'), paid: paid[s.uid] || null,
    })).sort((a, b) => (b.current - a.current) || (b.start < a.start ? -1 : 1));
    return json(req, 200, { today, stays });
  }
  if (p === '/api/stays/paid' && m === 'POST') {
    const uid = clean(body.stayUid, 200);
    if (!uid) return json(req, 400, { error: 'Which stay?' });
    // Never save a payment we couldn't read as ₹0
    const amount = String(body.amount == null ? '' : body.amount).replace(/[₹,\s]/g, '');
    if (!body.undo && !/^\d{1,7}(\.\d+)?$/.test(amount)) return json(req, 400, { error: 'राशि में सिर्फ़ अंक डालें — amount: digits only' });
    // One payment per stay: drop any saved under the stay's other IDs, then save this one.
    const cal = await calendar(env), b = findStay(staysIn(cal), uid) || findStay(cal.gone || [], uid);
    const key = b ? stayKey(b) : uid, ids = [...new Set([uid, key, ...(b ? [b.uid, ...(b.was || [])] : [])])];
    const todo = ids.map((k) => env.DB.prepare('DELETE FROM paid WHERE stay_uid = ?').bind(k));
    if (!body.undo) todo.push(env.DB.prepare('INSERT OR REPLACE INTO paid (stay_uid, amount, method, who, at) VALUES (?, ?, ?, ?, ?)')
      .bind(key, Math.round(+amount), ['cash', 'upi', 'other'].includes(body.method) ? body.method : 'other', who, now()));
    await env.DB.batch(todo);
    await log(env, null, who, (body.undo ? 'unpaid ' : 'paid ' + body.method + ' ₹' + amount + ' ') + uid);
    return json(req, 200, { ok: true });
  }

  // Shared app settings. Anyone signed in can read and change them (not a captain thing).
  if (p === '/api/settings' && m === 'GET') {
    const r = await env.DB.prepare("SELECT v FROM kv WHERE k = 'upi'").first();
    return json(req, 200, { upi: r ? r.v : null });
  }
  if (p === '/api/settings' && m === 'POST') {
    const upi = String(body.upi == null ? '' : body.upi).trim();
    if (upi && !/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/.test(upi)) return json(req, 400, { error: 'UPI ID गलत लग रही है · That doesn\'t look like a UPI ID' });
    if (upi) await env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('upi', ?)").bind(upi).run();
    else await env.DB.prepare("DELETE FROM kv WHERE k = 'upi'").run();
    await log(env, null, who, 'UPI ID ' + (upi ? 'set to ' + upi : 'removed'));
    // A wrong UPI ID would send guests' money elsewhere, so every phone hears about a change.
    ctx.waitUntil(pushAll(env, { title: '📲 UPI ID बदली — ' + WHO_HI[who], body: upi ? 'नई UPI ID: ' + upi : 'UPI ID हटाई गई', en: { title: '📲 UPI ID changed by ' + WHO[who], body: upi ? 'New UPI ID: ' + upi : 'UPI ID removed' }, tag: 'upi', url: '/kitchen/', loud: false }).catch(() => {}));
    return json(req, 200, { upi: upi || null });
  }

  if (p === '/api/menu/off' && m === 'POST') {
    const off = await offList(env), name = String(body.name || '');
    if (!MENU[name]) return json(req, 400, { error: 'Not on the menu.' });
    const next = body.off ? [...new Set([...off, name])] : off.filter((x) => x !== name);
    await env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('off', ?)").bind(JSON.stringify(next)).run();
    return json(req, 200, { off: next });
  }
  // A dish's new price. Orders already placed keep the price saved in them.
  if (p === '/api/menu/price' && m === 'POST') {
    const name = String(body.name || ''), price = body.price, from = body.from;
    if (!MENU[name]) return json(req, 400, { error: 'Not on the menu.' });
    if (!goodPrice(price)) return json(req, 400, { error: 'दाम ₹' + PRICE_MIN + ' से ₹' + PRICE_MAX + ' के बीच, पूरे रुपये में · Whole rupees, ₹' + PRICE_MIN + ' to ₹' + PRICE_MAX });
    const changed = async () => {
      const cur = priceOf(name, await priceList(env));
      return json(req, 409, { error: 'दाम अभी-अभी बदला गया है, अब ₹' + cur + ' · The price was just changed, it is ₹' + cur + ' now', price: cur });
    };
    if (from !== priceOf(name, await priceList(env))) return changed();
    if (price === from) return json(req, 200, { name, price });
    // Only this dish is touched, and only if it still has the price that phone showed: two phones saving at once can't undo each other.
    const path = '$."' + name + '"';
    const r = await env.DB.batch([
      env.DB.prepare(`INSERT INTO kv (k, v) VALUES ('prices', json_object(?1, CAST(?2 AS INTEGER)))
          ON CONFLICT(k) DO UPDATE SET v = json_set(v, ?3, CAST(?2 AS INTEGER)) WHERE COALESCE(json_extract(v, ?3), ?4) = ?5`)
        .bind(name, price, path, MENU[name].price, from),
      env.DB.prepare('INSERT INTO log (order_id, at, who, what) SELECT NULL, ?, ?, ? WHERE changes() = 1')
        .bind(now(), who, 'price: ' + name + ' ₹' + from + ' -> ₹' + price),
    ]);
    if (!r[0].meta.changes) return changed();
    return json(req, 200, { name, price });
  }
  return json(req, 404, { error: 'Not found.' });
}

async function handle(req, env, ctx) {
  const url = new URL(req.url), p = url.pathname, m = req.method;
  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (p === '/api/menu' && m === 'GET') {
    const off = await offList(env), prices = await priceList(env);
    return json(req, 200, { sections: SECTIONS.map(([t, items]) => ({ t, items: items.map(([name, , hi, n]) => ({ name, price: priceOf(name, prices), hi, notice: n || 0, d: DETAILS[name] || null, off: off.includes(name) })) })) });
  }
  if (p === '/api/order' && m === 'POST') return guestOrder(req, env, ctx);
  const g = p.match(/^\/api\/order\/(\d+)$/);
  if (g && m === 'GET') return guestStatus(req, env, +g[1], url);
  // A phone reporting that it showed an alert. No sign-in: the random id came inside that phone's own encrypted alert.
  if (p === '/api/got' && m === 'POST') {
    const b = await req.json().catch(() => null);
    const r = String((b && b.r) || '');
    if (/^[0-9a-f]{24}$/.test(r)) await env.DB.prepare('UPDATE rings SET got = ? WHERE id = ? AND got IS NULL').bind(now(), r).run();
    return json(req, 200, { ok: true });
  }
  if (p === '/api/login' && m === 'POST') {
    const b = await req.json().catch(() => ({}));
    if (!env.KITCHEN_PIN) return json(req, 503, { error: 'PIN is not set up yet.' });
    // Wrong PINs are counted atomically (parallel guesses can't slip past); 8 in a row locks logins for 15 minutes.
    const until = +(((await env.DB.prepare("SELECT v FROM kv WHERE k = 'lock_until'").first()) || {}).v || 0);
    if (until > now()) return json(req, 429, { error: 'बहुत बार गलत PIN — 15 मिनट बाद · Too many wrong PINs, wait 15 min' });
    if (!WHO[b.who] || !same(String(b.pin || ''), env.KITCHEN_PIN)) {
      const r = await env.DB.prepare("INSERT INTO kv (k, v) VALUES ('fails', '1') ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + 1 RETURNING v").first();
      if (+r.v >= 8) await env.DB.batch([
        env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('lock_until', ?)").bind(String(now() + 15 * MIN)),
        env.DB.prepare("DELETE FROM kv WHERE k = 'fails'"),
      ]);
      await sleep(1500); return json(req, 403, { error: 'गलत PIN — Wrong PIN' });
    }
    await env.DB.prepare("DELETE FROM kv WHERE k = 'fails'").run();
    return json(req, 200, { token: await tokenFor(env, b.who), who: b.who });
  }
  if (p.startsWith('/api/')) {
    const who = await staff(req, env);
    if (!who) { await sleep(500); return json(req, 401, { error: 'login' }); }
    return staffRoute(req, env, ctx, url, who);
  }
  return new Response('Hari Om Niwas kitchen', { status: 200 });
}

// Backup for the phones: one mail to stay@ for an order nobody has tapped after 5 minutes, or at once when no phone has alerts on.
// kv row "mail:<order>" marks it as sent; if the mail fails the row goes, and the next minute tries again.
async function mailUnseen(env, t, noPhones, night) {
  if (!env.ALERT) return;
  const list = (await env.DB.prepare("SELECT * FROM orders WHERE status = 'new' AND by = 'guest' AND created <= ? AND created > ? ORDER BY created LIMIT 5")
    .bind(t - (noPhones ? 0 : MAIL_AFTER), t - 24 * HOUR).all()).results || [];
  for (const o of list) {
    if (night && o.serve_at - t > 3 * HOUR) continue;      // tomorrow's breakfast can wait till 6 am, as the ringing does
    const k = 'mail:' + o.id;
    const mine = await env.DB.prepare('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').bind(k, String(t)).run();
    if (!mine.meta.changes) continue;
    const sent = await env.ALERT.orderAlert({ id: o.id, items: itemsEn(JSON.parse(o.items)), serve: o.when_kind === 'now' ? 'now' : enTime(o.serve_at, t), note: o.note || '' }).catch(() => false);
    if (sent) await log(env, o.id, 'system', 'nobody had seen it: mailed stay@').catch(() => {});
    else await env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(k).run();
  }
  if (Math.floor(t / MIN) % 60 === 0) await env.DB.prepare("DELETE FROM kv WHERE k LIKE 'mail:%' AND CAST(v AS INTEGER) < ?").bind(t - 3 * 24 * HOUR).run();
}

// Every minute: ring again for orders nobody has seen; remind 30 minutes before a scheduled serve time.
async function tick(env) {
  const t = now();
  const unseen = (await env.DB.prepare("SELECT * FROM orders WHERE status = 'new' AND last_alert < ? AND alerts < ?").bind(t - REPEAT_EVERY + 5000, MAX_ALERTS).all()).results;
  const subWho = new Set(((await env.DB.prepare('SELECT who FROM subs').all()).results || []).map((x) => x.who));
  const captain = await captainOf(env), capPhone = subWho.has(captain);
  const h = istHour(t), night = h >= 22 || h < 6;
  for (const o of unseen) {
    // At night, don't keep ringing for something not due for 3+ hours (e.g. tomorrow's breakfast); it rings again from 6 am.
    if (night && o.serve_at - t > 3 * HOUR) continue;
    const rings = (w) => stillRings(o, w, captain, capPhone);
    if (![...subWho].some(rings)) continue;
    const all = !capPhone || o.alerts >= ESCALATE_AFTER;
    await env.DB.prepare('UPDATE orders SET alerts = alerts + 1, last_alert = ? WHERE id = ?').bind(t, o.id).run();
    await pushAll(env, orderPush(o, all ? 'escalate' : 'repeat', captain), null, rings, { id: o.id, kind: all ? 'escalate' : 'repeat' });
  }
  await mailUnseen(env, t, !subWho.size, night).catch((e) => console.log('order mail', String(e)));
  const due = (await env.DB.prepare("SELECT * FROM orders WHERE status IN ('new','ack') AND reminded = 0 AND serve_at - created >= ? AND serve_at - ? <= ?")
    .bind(HOUR, t, REMIND_BEFORE).all()).results;
  for (const o of due) {
    await env.DB.prepare('UPDATE orders SET reminded = 1 WHERE id = ?').bind(o.id).run();
    if (o.serve_at > t - 15 * MIN) await pushAll(env, orderPush(o, 'remind'), null, null, { id: o.id, kind: 'remind' });
  }
  if (Math.floor(t / MIN) % 60 === 0) await env.DB.prepare('DELETE FROM rings WHERE sent < ?').bind(t - 30 * 24 * HOUR).run().catch(() => {});
}

export default {
  async fetch(req, env, ctx) {
    try { return await handle(req, env, ctx); }
    catch (e) { console.log('error', e && e.stack); return json(req, 500, { error: 'Something went wrong. Please message us on WhatsApp.' }); }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(tick(env)); },
};
