// Hari Om Niwas — sync timer and booking helper
//
// The old dashboard page is gone (31 Dec 2026); its work is in the family app's
// Calendar (docs/kitchen/cal.js), which sends its requests here. "Dashboard"
// below means that. This Worker does these jobs.
//
// 1. Timer. GitHub runs the sync workflow's own 15-minute schedule whenever
//    it has spare capacity, which in practice means every 2-5 hours. A run
//    started through GitHub's API ("workflow_dispatch") starts at once. So
//    this Worker wakes up every 15 minutes on Cloudflare's clock and asks
//    GitHub to run the sync now. The workflow's own schedule stays on as a
//    backup in case this Worker ever stops.
//
// 2. Dashboard helper. The dashboard is a static page and can't change
//    anything itself. It sends these requests here instead:
//      POST /check    is the PIN right?
//      POST /block    { from, to, kind, note }  adds a line to blocked-dates.json
//      POST /unblock  { from, to }              removes that line
//      POST /booking  { name, checkIn, checkOut, ... }  records a direct
//                     booking and sends its voucher (see 3 below)
//      POST /formc    { action: 'list' | 'mark', ... }  Form C status (Guest Records)
//    Each change is committed to blocked-dates.json on GitHub and the sync
//    is started straight away, so the dashboard shows it in about 2 minutes.
//
// 3. Booking relay. blocked-dates.json is public, so a guest's name, phone,
//    email and money never go in it. /booking passes them straight on to the
//    Apps Script web app, which writes the private Google Sheet, makes the
//    voucher PDF and emails it. The dashboard calls /block first and
//    /booking second, so the nights are closed even if the voucher fails;
//    posting the same booking again is safe (Apps Script finds the same row).
//    The request body is never logged here: it carries guest details.
//
//    The PIN lives only in this Worker's secrets, never in the public code.
//    Every request must carry it. Tries are counted in the kitchen app's D1
//    database (binding DB, table kv, keys "dl:..."): 8 wrong ones from one
//    connection, or 30 from everywhere, stop all tries for up to 15 minutes.
//
// 4. Unseen food orders. hon-kitchen calls Internal.orderAlert (a service
//    binding, not reachable from the internet); it goes to Apps Script as a mail.
//
// Deploy: `npx -y wrangler deploy` in this folder. Deploy this Worker before
// hon-kitchen, which is bound to its Internal entrypoint.
// 2. Settings -> Variables and Secrets. Two secrets are needed:
//      GITHUB_TOKEN   a GitHub fine-grained personal access token with access
//                     to ONLY the Hari-Om-Niwas repo, and two permissions:
//                     "Actions: Read and write" and "Contents: Read and write".
//      DASHBOARD_PIN  the dashboard PIN.
//    And two more for the booking relay. Without them /booking answers
//    "not set up" and blocking dates still works:
//      APPS_SCRIPT_URL  the Apps Script web app's /exec URL
//      BOOKING_SECRET   the same value as Script Property BOOKING_SECRET
// 3. Settings -> Trigger Events -> Cron Triggers -> "*/15 * * * *".

import { WorkerEntrypoint } from 'cloudflare:workers';

const OWNER = 'ajaypanwarofficial';
const REPO = 'Hari-Om-Niwas';
const WORKFLOW_FILE = 'sync-calendar.yml';
const BLOCKED_FILE = 'blocked-dates.json';
const CALENDAR_FILE = 'docs/dashboard/calendar.json';
const PLATFORM = { airbnb: 'Airbnb', booking: 'Booking.com', ingo: 'MMT / Goibibo', agoda: 'Agoda' };
const TRIES_ONE = 8, TRIES_ALL = 30, TRY_WINDOW_MS = 15 * 60000;
const ALLOWED_ORIGIN = 'https://hariomniwas.in';
const MAX_NIGHTS = 90;
const MAX_NOTE = 60;
// Apps Script takes ~15 s to make and email a voucher; give it room.
const BOOKING_TIMEOUT_MS = 60000;
// Only these fields are passed on. Apps Script validates them properly.
const BOOKING_FIELDS = ['name', 'email', 'phone', 'adults', 'children', 'checkIn', 'checkOut',
  'arrival', 'tariff', 'roomTotal', 'advance', 'paymentRef', 'note', 'send'];

const GITHUB_HEADERS = (env) => ({
  Authorization: `Bearer ${env.GITHUB_TOKEN}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'hon-sync-timer',
});

// GitHub reports a fine-grained token's expiry in a header on every reply.
// Passed to the sync so the dashboard can warn a week ahead. "none" means
// the token never expires; "" means we couldn't tell (keeps the last value).
async function tokenExpiry(env) {
  try {
    const res = await fetch('https://api.github.com/rate_limit', { headers: GITHUB_HEADERS(env) });
    if (!res.ok) return '';
    return res.headers.get('github-authentication-token-expiration') || 'none';
  } catch { return ''; }
}

async function startSync(env) {
  const inputs = { token_expires: await tokenExpiry(env) };
  const res = await fetch(
    `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
    { method: 'POST', headers: GITHUB_HEADERS(env), body: JSON.stringify({ ref: 'main', inputs }) }
  );
  // GitHub answers 204 on success.
  if (res.status !== 204) throw new Error(`GitHub dispatch failed: ${res.status} ${await res.text()}`);
}

// blocked-dates.json is read and written through GitHub's contents API.
// It's base64 there; the notes can hold any text, so decode as UTF-8.
async function readBlocked(env) {
  const res = await fetch(
    `https://api.github.com/repos/${OWNER}/${REPO}/contents/${BLOCKED_FILE}?ref=main`,
    { headers: GITHUB_HEADERS(env) }
  );
  if (res.status === 404) return { list: [], sha: undefined };
  if (!res.ok) throw new Error(`Reading ${BLOCKED_FILE} failed: ${res.status}`);
  const file = await res.json();
  const bytes = Uint8Array.from(atob(file.content.replace(/\n/g, '')), (c) => c.charCodeAt(0));
  const list = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(list)) throw new Error(`${BLOCKED_FILE} is not a list`);
  return { list, sha: file.sha };
}

// Stays sold on the platforms, from the merged calendar as it stands on GitHub
// (the public copy can be a few minutes older). Our own blocks are left out:
// blocked-dates.json has those, and is newer. Throws if it can't be read, so
// nothing is ever saved without this check.
async function readCalendar(env) {
  const res = await fetch(
    `https://api.github.com/repos/${OWNER}/${REPO}/contents/${CALENDAR_FILE}?ref=main`,
    { headers: { ...GITHUB_HEADERS(env), Accept: 'application/vnd.github.raw+json' } }
  );
  if (!res.ok) throw new Error(`Reading ${CALENDAR_FILE} failed: ${res.status}`);
  const cal = await res.json();
  if (!cal || !Array.isArray(cal.bookings)) throw new Error(`${CALENDAR_FILE} has no bookings list`);
  return cal;
}
async function platformStays(env) {
  return (await readCalendar(env)).bookings.filter((b) => b && b.source !== 'manual')
    .map((b) => ({ name: PLATFORM[b.source] || 'Another platform', start: String(b.start).slice(0, 10), end: String(b.end).slice(0, 10) }));
}
// from and to are the first and last night; a stay's end is its checkout day, which is free to book.
const soldOn = (stays, from, to) => stays.find((b) => b.start <= to && from < b.end) || null;
const soldText = (b) => `Already booked on ${b.name}: ${short(b.start)} to ${short(b.end)}. Nothing was saved.`;

async function writeBlocked(env, list, sha, message) {
  // One entry per line, the same layout as the README example, so the file stays easy to edit by hand.
  const text = list.length ? '[\n' + list.map((b) => '  ' + JSON.stringify(b)).join(',\n') + '\n]\n' : '[]\n';
  let bin = '';
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${BLOCKED_FILE}`, {
    method: 'PUT',
    headers: GITHUB_HEADERS(env),
    body: JSON.stringify({
      message, content: btoa(bin), sha, branch: 'main',
      committer: { name: 'hon-dashboard', email: 'actions@users.noreply.github.com' },
    }),
  });
}

// Read, change, write. If someone else changed the file in between, GitHub
// refuses the write (409), so read again and retry once.
async function changeBlocked(env, change, message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { list, sha } = await readBlocked(env);
    const next = change(list);
    if (next === null) return false;
    const res = await writeBlocked(env, next, sha, message);
    if (res.ok) return true;
    if (res.status !== 409 && res.status !== 422) throw new Error(`Saving ${BLOCKED_FILE} failed: ${res.status}`);
  }
  throw new Error(`${BLOCKED_FILE} kept changing; try again`);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(s) { return typeof s === 'string' && DATE.test(s) && !isNaN(new Date(s + 'T00:00:00Z')); }
function nightsBetween(from, to) { return Math.round((new Date(to + 'T00:00:00Z') - new Date(from + 'T00:00:00Z')) / 86400000) + 1; }
function todayInIndia() { return new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10); }
function short(s) { return new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); }

// Compares the whole string every time, so the answer's timing doesn't hint at how much of the PIN was right.
function samePin(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
  return diff === 0;
}

// Counts a PIN try BEFORE looking at it, so many guesses sent at once can't slip past.
// Returns { ok } or { locked }. A right PIN gives its try back.
// If the database can't answer, the PIN alone decides: a booking must not fail for that.
async function checkPin(request, env) {
  const good = samePin(request.headers.get('X-Pin'), env.DASHBOARD_PIN);
  if (!env.DB) return { ok: good };
  const slot = Math.floor(Date.now() / TRY_WINDOW_MS);
  // One home connection's IPv6 addresses all share the first four groups.
  const ip = request.headers.get('CF-Connecting-IP') || 'none';
  const keys = [`dl:${ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip}:${slot}`, `dl:all:${slot}`];
  const limits = [TRIES_ONE, TRIES_ALL];
  try {
    const seen = (await env.DB.prepare('SELECT k, CAST(v AS INTEGER) AS n FROM kv WHERE k IN (?, ?)').bind(...keys).all()).results || [];
    if (keys.some((k, i) => ((seen.find((x) => x.k === k) || {}).n || 0) >= limits[i])) return { locked: true };
    const put = env.DB.prepare("INSERT INTO kv (k, v) VALUES (?, '1') ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + 1 RETURNING CAST(v AS INTEGER) AS n");
    const now = (await env.DB.batch(keys.map((k) => put.bind(k)))).map((x) => x.results[0].n);
    if (now.some((n, i) => n > limits[i])) return { locked: true };
    if (good) await env.DB.batch(keys.map((k) => env.DB.prepare('UPDATE kv SET v = MAX(0, CAST(v AS INTEGER) - 1) WHERE k = ?').bind(k)));
    // Tidy up: counters from earlier 15-minute slots.
    else if (now[1] === 1) await env.DB.prepare("DELETE FROM kv WHERE k LIKE 'dl:%' AND k NOT LIKE ?").bind('%:' + slot).run();
  } catch (err) { console.error('PIN counter: ' + err); }
  return { ok: good };
}

function reply(status, body) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Content-Type': 'application/json',
      Vary: 'Origin',
    },
  });
}

// In-room guide (hariomniwas.in/stay): hands out the Wi-Fi only to someone holding the room tag's key,
// so the password never sits in the public repo. Secrets: WIFI_NAME, WIFI_PASS, WIFI_KEY.
async function wifi(url, env) {
  if (!env.WIFI_KEY || !env.WIFI_NAME || !env.WIFI_PASS) return reply(503, { error: 'Wi-Fi is not set up on the Worker.' });
  if (!samePin(url.searchParams.get('k') || '', env.WIFI_KEY)) {
    await new Promise((r) => setTimeout(r, 1000));
    return reply(403, { error: 'Ask us for the Wi-Fi.' });
  }
  const res = reply(200, { name: env.WIFI_NAME, pass: env.WIFI_PASS });
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/wifi') return wifi(url, env);
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type, X-Pin',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  if (request.method !== 'POST' || !['/check', '/block', '/unblock', '/booking', '/formc', '/manage'].includes(url.pathname)) {
    return new Response('Not found', { status: 404 });
  }

  const pin = await checkPin(request, env);
  if (pin.locked) return reply(429, { error: 'बहुत बार गलत PIN, 15 मिनट बाद कोशिश करें · Too many wrong PINs. Try again in 15 minutes.' });
  if (!pin.ok) {
    await new Promise((r) => setTimeout(r, 2000));
    return reply(401, { error: 'Wrong code.' });
  }
  if (url.pathname === '/check') return reply(204);

  let body;
  try { body = await request.json(); } catch { return reply(400, { error: 'Bad request.' }); }
  if (url.pathname === '/booking') return relayBooking(body, env);
  if (url.pathname === '/formc') return relayFormC(body, env);
  if (url.pathname === '/manage') return manage(body, env);
  const { from, to } = body || {};
  if (!validDate(from) || !validDate(to) || to < from) return reply(400, { error: 'Check the dates: the last night can\'t be before the first.' });

  if (url.pathname === '/block') {
    if (to < todayInIndia()) return reply(400, { error: 'Those nights are already in the past.' });
    if (nightsBetween(from, to) > MAX_NIGHTS) return reply(400, { error: `That's more than ${MAX_NIGHTS} nights. Block it in smaller parts.` });
    const kind = body.kind === 'direct' ? 'direct' : 'closed';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, MAX_NOTE) : '';
    const entry = { from, to, kind };
    if (note) entry.note = note;
    const label = kind === 'direct' ? 'direct booking' : 'closed';
    // Checked against the saved list itself: the public calendar is minutes behind, so two people could otherwise take the same nights.
    // Platform stays are checked here too, so no screen can book over one.
    const stays = await platformStays(env);
    let hit = null, sold = null;
    const saved = await changeBlocked(env, (list) => {
      hit = sold = null;
      if (list.some((b) => b && b.from === from && b.to === to)) return null;
      hit = list.find((b) => b && b.from <= to && from <= b.to) || null;
      sold = soldOn(stays, from, to);
      return hit || sold ? null : [...list, entry].sort((a, b) => (a.from < b.from ? -1 : 1));
    }, `Block ${short(from)}–${short(to)} (${label}) from dashboard`);
    if (hit) return reply(409, { error: `Those nights overlap another block (nights ${short(hit.from)}–${short(hit.to)}).` });
    if (sold) return reply(409, { error: soldText(sold) });
    // Exactly these dates were already blocked: fine for a retry, and the app needs to know when it wasn't one.
    if (!saved) { await startSync(env); return reply(200, { ok: true, already: true }); }
  } else {
    const removed = await changeBlocked(env,
      (list) => { const next = list.filter((b) => !(b && b.from === from && b.to === to)); return next.length === list.length ? null : next; },
      `Unblock ${short(from)}–${short(to)} from dashboard`);
    if (!removed) return reply(404, { error: 'That block is already gone. Refresh the page.' });
  }
  await startSync(env);
  return reply(200, { ok: true });
}

// Passes a direct booking to Apps Script and returns its answer as is:
// { ok, ref, voucher, voucherUrl, whatsappUrl, upiUrl, emailed, duplicate, errors }.
// ok means the booking row exists; voucher says whether the guest got it.
async function relayBooking(body, env) {
  if (!env.APPS_SCRIPT_URL || !env.BOOKING_SECRET) {
    return reply(503, { error: 'The voucher system is not set up on the Worker yet. The dates are blocked.' });
  }
  if (!body || typeof body.name !== 'string' || !body.name.trim()) return reply(400, { error: 'Guest name is required.' });
  if (!validDate(body.checkIn) || !validDate(body.checkOut) || body.checkOut <= body.checkIn) {
    return reply(400, { error: 'Check-out must be after check-in.' });
  }
  const payload = { route: 'booking', source: 'Direct' };
  for (const k of BOOKING_FIELDS) if (body[k] !== undefined && body[k] !== null) payload[k] = body[k];
  // References platform guests already have, so this guest never gets the same one. The booking goes ahead without the list.
  try {
    const cal = await readCalendar(env);
    payload.taken = [...cal.bookings, ...(cal.gone || [])].filter((b) => b && b.source !== 'manual' && b.ref).map((b) => b.ref);
  } catch (err) { console.error('booking refs: ' + err); }

  let res;
  try {
    // Apps Script answers a POST with a redirect to the result; fetch follows it.
    res = await fetch(env.APPS_SCRIPT_URL + '?t=' + encodeURIComponent(env.BOOKING_SECRET), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(BOOKING_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('booking relay: ' + (err && err.name));
    return reply(504, { error: 'The voucher system did not answer in time. Check the Bookings sheet before trying again.' });
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!data) {
    console.error('booking relay: HTTP ' + res.status + ', not JSON');
    return reply(502, { error: text.trim() === 'forbidden'
      ? 'The Worker\'s BOOKING_SECRET does not match Apps Script.'
      : 'The voucher system gave an unexpected answer (HTTP ' + res.status + ').' });
  }
  if (!data.ok) return reply(422, { error: data.error || 'The booking was not saved.' });
  await saveRef(env, body.checkIn, addDays(body.checkOut, -1), data.ref);
  return reply(200, data);
}

// Puts the voucher's reference on the calendar entry, so the food bill and check-in use the same one.
// The booking is already saved: a failure here is only logged.
async function saveRef(env, from, to, ref) {
  if (!/^HON-\d{6}-[A-Z0-9]{1,4}$/.test(ref || '')) return;
  try {
    const mine = (x) => x && x.from === from && x.to === to && x.kind === 'direct';
    const saved = await changeBlocked(env,
      (list) => (list.some((x) => mine(x) && x.ref !== ref) ? list.map((x) => (mine(x) ? { ...x, ref } : x)) : null),
      `Reference for ${short(from)}–${short(to)} from dashboard`);
    if (saved) await startSync(env);
  } catch (err) { console.error('booking ref: ' + err); }
}

// Form C status for the dashboard card. Only names, refs and dates come
// back; passport details stay in the private sheet.
//   { action: 'list' }                        stays with a Form C to file
//   { action: 'mark', ref, name, appNo }      one guest's Form C is filed
async function relayFormC(body, env) {
  if (!env.APPS_SCRIPT_URL || !env.BOOKING_SECRET) return reply(503, { error: 'Form C is not set up on the Worker.' });
  const action = body && body.action;
  let payload;
  if (action === 'list') payload = { route: 'formc-list' };
  else if (action === 'mark' && typeof body.ref === 'string' && typeof body.name === 'string') {
    payload = { route: 'formc-mark', ref: body.ref.slice(0, 40), name: body.name.slice(0, 120),
      appNo: typeof body.appNo === 'string' ? body.appNo.slice(0, 40) : '' };
  } else return reply(400, { error: 'Bad request.' });

  let res;
  try {
    res = await fetch(env.APPS_SCRIPT_URL + '?t=' + encodeURIComponent(env.BOOKING_SECRET), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(BOOKING_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('formc relay: ' + (err && err.name));
    return reply(504, { error: 'Guest Records did not answer in time. Try again.' });
  }
  let data;
  try { data = JSON.parse(await res.text()); } catch { data = null; }
  if (!data) return reply(502, { error: 'Guest Records gave an unexpected answer (HTTP ' + res.status + ').' });
  if (!data.ok) return reply(422, { error: data.error || 'Not saved.' });
  return reply(200, data);
}

// Manage one of the dashboard's own blocks (a direct booking or a closed range).
// Dates are the block's first and last NIGHT (from, to), like /block.
//   { action: 'info', from, to }                              the direct booking on those nights, if any
//   { action: 'status', from, to, ref, status, kept }         Cancelled / No-show: sheet first, then the nights reopen
//   { action: 'dates', from, to, newFrom, newTo, ref? }       move the block (and the booking, when ref is given)
async function manage(body, env) {
  const b = body || {};
  if (!validDate(b.from) || !validDate(b.to) || b.to < b.from) return reply(400, { error: 'Bad dates.' });
  const sameBlock = (x) => x && x.from === b.from && x.to === b.to;

  if (b.action === 'info') {
    return relayScript(env, { route: 'manage-info', checkIn: b.from, checkOut: addDays(b.to, 1) });
  }

  if (b.action === 'status') {
    if (typeof b.ref !== 'string' || !b.ref.trim() || !['Cancelled', 'No-show'].includes(b.status)) return reply(400, { error: 'Bad request.' });
    const kept = Math.max(0, Math.min(1000000, Math.round(Number(b.kept) || 0)));
    const res = await relayScript(env, { route: 'manage-status', ref: b.ref.trim().slice(0, 40), status: b.status, kept, wasIn: b.from, wasOut: addDays(b.to, 1) });
    if (!res.ok) return res;
    const data = await res.json();
    let removed;
    try {
      removed = await changeBlocked(env,
        (list) => { const next = list.filter((x) => !sameBlock(x)); return next.length === list.length ? null : next; },
        `${b.status} ${short(b.from)}–${short(b.to)} from dashboard`);
    } catch (err) {
      console.error('manage status calendar: ' + err);
      return reply(502, { error: `${b.status} is saved in the sheet, but the calendar could not be changed. Tap again to retry, or use Reopen dates.` });
    }
    if (removed) await startSync(env);
    return reply(200, { ...data, reopened: removed });
  }

  if (b.action === 'dates') {
    if (!validDate(b.newFrom) || !validDate(b.newTo) || b.newTo < b.newFrom) return reply(400, { error: 'Check the dates: the last night can\'t be before the first.' });
    if (b.newTo < todayInIndia()) return reply(400, { error: 'Those nights are already in the past.' });
    if (nightsBetween(b.newFrom, b.newTo) > MAX_NIGHTS) return reply(400, { error: `That's more than ${MAX_NIGHTS} nights.` });
    const { list } = await readBlocked(env);
    if (!list.some(sameBlock)) return reply(404, { error: 'That block is already gone. Refresh the page.' });
    const hit = list.find((x) => x && !sameBlock(x) && x.from <= b.newTo && b.newFrom <= x.to);
    if (hit) return reply(409, { error: `Those nights overlap another block (${short(hit.from)}–${short(hit.to)}).` });
    const sold = soldOn(await platformStays(env), b.newFrom, b.newTo);
    if (sold) return reply(409, { error: soldText(sold) });
    let data = { ok: true };
    if (typeof b.ref === 'string' && b.ref.trim()) {
      const res = await relayScript(env, { route: 'manage-dates', ref: b.ref.trim().slice(0, 40), checkIn: b.newFrom, checkOut: addDays(b.newTo, 1), wasIn: b.from, wasOut: addDays(b.to, 1) });
      if (!res.ok) return res;
      data = await res.json();
    }
    let moved;
    try {
      moved = await changeBlocked(env, (l) => {
        const old = l.find(sameBlock);
        if (!old) return null;
        const entry = { ...old, from: b.newFrom, to: b.newTo };
        if (data.ref && old.kind === 'direct') entry.ref = data.ref;   // the reference moves with the guest
        return [...l.filter((x) => !sameBlock(x)), entry].sort((x, y) => (x.from < y.from ? -1 : 1));
      }, `Move ${short(b.from)}–${short(b.to)} to ${short(b.newFrom)}–${short(b.newTo)} from dashboard`);
    } catch (err) {
      console.error('manage dates calendar: ' + err);
      return reply(502, { error: 'The booking sheet has the new dates, but the calendar block did not move. Tap Save again to retry.' });
    }
    if (!moved) return reply(409, { error: 'The booking sheet changed, but the calendar block was gone. Block the new dates by hand.' });
    await startSync(env);
    return reply(200, { ...data, moved: true });
  }

  return reply(400, { error: 'Bad request.' });
}

function addDays(key, n) {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Posts to Apps Script and returns a Response: 200 with its JSON when ok, else an error reply.
async function relayScript(env, payload) {
  if (!env.APPS_SCRIPT_URL || !env.BOOKING_SECRET) return reply(503, { error: 'The booking sheet is not set up on the Worker.' });
  let res;
  try {
    res = await fetch(env.APPS_SCRIPT_URL + '?t=' + encodeURIComponent(env.BOOKING_SECRET), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(BOOKING_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('manage relay: ' + (err && err.name));
    return reply(504, { error: 'The booking sheet did not answer in time. Check the Bookings tab before trying again.' });
  }
  let data;
  try { data = JSON.parse(await res.text()); } catch { data = null; }
  if (!data) return reply(502, { error: 'The booking sheet gave an unexpected answer (HTTP ' + res.status + ').' });
  if (!data.ok) return reply(422, { error: data.error || 'Not saved.' });
  return reply(200, data);
}

// Only another of our Workers can call this (service binding with entrypoint "Internal").
export class Internal extends WorkerEntrypoint {
  // o: { id, items, serve, note }. True once Apps Script says the mail went.
  async orderAlert(o) {
    const cut = (v, n) => String(v == null ? '' : v).slice(0, n);
    const res = await relayScript(this.env, { route: 'order-alert', id: Number(o && o.id) || 0, items: cut(o && o.items, 1000), serve: cut(o && o.serve, 60), note: cut(o && o.note, 400) });
    return res.ok;
  }
}

export default {
  async scheduled(event, env, ctx) {
    // Anything but success is thrown so it shows up as a failed run under the Worker's Logs / Cron Events.
    await startSync(env);
  },

  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (err) {
      console.error(err);
      return reply(500, { error: 'Could not save. Try again in a minute.' });
    }
  },
};
