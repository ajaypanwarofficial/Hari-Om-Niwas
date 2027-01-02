// Hari Om Niwas — calendar hub sync
//
// Fetches each OTA's iCal feed, merges them, and writes to docs/dashboard/:
//   calendar.json          data for the family app
//   merged.ics             every booking from every platform
//   feed-for-airbnb.ics    everything EXCEPT Airbnb's own bookings
//   feed-for-booking.ics   everything EXCEPT Booking.com's own bookings
//   feed-for-mmt.ics       everything EXCEPT MMT/Goibibo's own bookings
//   feed-for-ag.ics        everything EXCEPT Agoda's own bookings
//
// Each platform imports its own feed-for-*.ics, so it never re-imports
// its own reservations as blocks.
//
// Safety rules:
//   1. If a feed fails, that platform's last known bookings are kept.
//      Dropping them would unblock those nights on every other platform.
//   2. Files are only rewritten when bookings or feed status change, so the
//      workflow doesn't commit (and rebuild Pages) every 15 minutes.
//   5. Past stays are kept as history. Platforms drop a stay from their feed
//      a day or so after checkout; a stay that disappears after its checkout
//      date is kept in calendar.json. A stay that disappears BEFORE its
//      checkout date was cancelled, so it is dropped and the nights reopen.
//   6. Booking.com also trims the nights already passed from a stay in
//      progress (an 18-20 Nov stay reads 19-20 on the 19th, under a new UID).
//      If a stay from that platform keeps its checkout but its check-in moves
//      up to today, the original check-in is kept, and so is the original UID:
//      the family app groups a guest's food bill by it.
//   3. From Airbnb, only "Reserved" entries are used. Airbnb labels every
//      other unavailable date "Airbnb (Not available)", including copies of
//      other platforms' bookings it imported. Passing those on would send
//      bookings back to the platform they came from.
//   4. Booking.com labels everything "CLOSED - Not available", guests and
//      copies alike. Any Booking.com, MMT or Agoda entry whose nights are all
//      already covered by an Airbnb reservation or a date you blocked is
//      treated as a copy and dropped.
//   7. Booking.com's end-of-calendar "CLOSED" block (30+ nights reaching
//      ~18 months out) is not a guest and is ignored.
//   8. MMT sends one entry per night: back-to-back MMT nights are joined
//      into one stay with a fixed UID. If two different MMT guests stay
//      back-to-back, list the second guest's check-in in mmt-splits.json.
//
//   9. A platform that answers properly but with NO upcoming stays, when it had
//      some a moment ago, is not believed at once: its last known stays are
//      kept for a while (EMPTY_WAIT_H) and it shows as failing. Really
//      cancelled stays reopen after that.
//  10. If blocked-dates.json can't be read, the sync stops and nothing is
//      written. Carrying on would reopen every night you blocked.
//  11. Every guest stay gets our own reference as soon as it appears:
//      HON-<arrival yyMMdd>-<room>, then A2, A3... if that one is taken. It
//      stays with the guest when their dates change. The family app keeps the
//      food bill under it and the check-in form files under it. A direct
//      booking's reference is the one on its voucher ("ref" in
//      blocked-dates.json). See giveRefs.
//
// Dates you want blocked everywhere (family, maintenance) go in
// blocked-dates.json at the repo root. See that file for the format.

const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FEEDS = [
  { name: 'Airbnb', key: 'airbnb', url: process.env.AIRBNB_ICAL_URL, keep: (e) => /^reserved$/i.test((e.summary || '').trim()) },
  // Rule 7: Booking.com marks every date past the end of its loaded calendar
  // "CLOSED", which reads as one long stay that grows a night every day
  // (1 Apr 2028 onwards, 50 nights on 21 Nov 2026). Not a guest: ignored.
  { name: 'Booking.com', key: 'booking', url: process.env.BOOKING_ICAL_URL, keep: (e) => !isCalendarEdge(e) },
  // MMT refuses to import a link containing "ingo", "google", "booking", "airbnb"
  // or "agoda" (it takes those for another platform's link), hence feed-for-mmt.
  { name: 'MMT / Goibibo', key: 'ingo', file: 'mmt', url: process.env.INGO_ICAL_URL },
  // Agoda also says "Please enter a valid link" for a link containing "agoda", hence feed-for-ag.
  // Agoda's importer also refused our usual feed ("Unable to import calendar"),
  // so it gets a plain one: one "@" per UID and no platform names.
  { name: 'Agoda', key: 'agoda', file: 'ag', plain: true, url: process.env.AGODA_ICAL_URL },
];

const OUT_DIR = path.join(__dirname, '..', 'docs', 'dashboard');
const CAL_PATH = path.join(OUT_DIR, 'calendar.json');
const BLOCKED_PATH = path.join(__dirname, '..', 'blocked-dates.json');
const TRUSTED = new Set(['airbnb', 'manual']);
// Raise this when the feed file layout changes, so the next sync rewrites the feeds even if no booking changed.
const FEED_FORMAT = 6;
// Rule 11: the room letter in a reference. A is the flat, the only room today; R is kept for the rooftop room.
const ROOM = 'A';
const REF = /^HON-\d{6}-[A-Z0-9]{1,4}$/;
// Rule 9: hours to keep a platform's stays after it suddenly lists none. One stay
// vanishing is probably a real cancellation; several at once almost never are.
const EMPTY_WAIT_H = (stays) => (stays > 1 ? 24 : 3);

function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function todayIST() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}

// Rule 7: longer than 28 nights AND reaching 15+ months ahead (Booking's
// calendar edge is ~18 months out and moves forward daily, while the start
// stays put). A real guest never matches both.
function isCalendarEdge(e) {
  return (e.nights || 0) > 28 && e.end.slice(0, 10) >= addDays(todayIST(), 450);
}

// mmt-splits.json: ["2026-12-21"] = a new MMT guest checks in that day, so
// back-to-back MMT nights are NOT joined across it (rule 8). Only needed
// when two different MMT guests stay back-to-back.
function readMmtSplits() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mmt-splits.json'), 'utf8'));
    return new Set(Array.isArray(raw) ? raw.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : []);
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('mmt-splits.json could not be read: ' + e.message);
    return new Set();
  }
}

// Rule 8: MMT sends one entry per NIGHT, not per stay, and gives some nights
// a new UID on almost every fetch. Back-to-back MMT nights are joined into
// one stay. Nights that are only copies of Airbnb / your blocks are left
// alone (rule 4 drops them later), so a copy never gets glued onto a guest.
function joinNightly(events, sourceKey, trustedNights, splits) {
  // Only entries fetched this run: ones carried forward from the last run (feed
  // down) are already joined and must not be glued onto anything.
  const fresh = (e) => e.source === sourceKey && e.allDay && fetchedNow.has(e);
  const mine = events.filter(fresh)
    .sort((a, b) => (a.start < b.start ? -1 : 1));
  const isCopy = (e) => nightsOf(e).every((n) => trustedNights.has(n));
  const out = [];
  for (const e of mine) {
    const last = out[out.length - 1];
    if (last && !isCopy(e) && !isCopy(last) && last.end === e.start && !splits.has(e.start)) {
      last.end = e.end;
      last.nights = nightsOf(last).length;
    } else {
      out.push({ ...e });
    }
  }
  return events.filter((e) => !fresh(e)).concat(out);
}

// Rule 11. Returns the stays with their references, plus the references of
// stays that left the calendar ("gone"), so a cancelled guest's is never given
// to someone else and a stay that drops out for a while gets its own back.
//   ref   the reference
//   was   earlier UIDs of the same stay, so bills saved under them are still found
function giveRefs(all, prevBookings, prevGone, nowISO) {
  const id = (b) => b.source + '|' + b.uid;
  const isGuest = (b) => b.source !== 'manual' || b.kind === 'direct';
  const now = new Map(all.filter(isGuest).map((b) => [id(b), b]));
  const before = prevBookings.filter((b) => b.ref && isGuest(b));
  const from = new Map();     // stay now -> the same stay in the last run

  for (const b of before) if (now.has(id(b))) from.set(id(b), b);
  // A direct booking you moved to other dates carries its reference with it.
  for (const b of now.values()) {
    const p = b.source === 'manual' && b.ref && !from.has(id(b)) && before.find((o) => o.source === 'manual' && o.ref === b.ref && !now.has(id(o)));
    if (p) from.set(id(b), p);
  }
  // Airbnb and Agoda keep a reservation's UID when its dates change. The others
  // can change it, so there a stay is the same one if it shares nights with
  // exactly one that has just left: first by check-in day, then by any night.
  const lost = () => before.filter((b) => !now.has(id(b)) && ![...from.values()].includes(b));
  const loose = (b) => ['booking', 'ingo', 'manual'].includes(b.source) && !from.has(id(b)) && !b.ref;
  const tests = [
    (a, b) => a.start.slice(0, 10) === b.start.slice(0, 10),
    (a, b) => a.start.slice(0, 10) < b.end.slice(0, 10) && b.start.slice(0, 10) < a.end.slice(0, 10),
  ];
  for (const same of tests) {
    const old = lost(), fresh = [...now.values()].filter(loose);
    const match = (a, b) => a.source === b.source && same(a, b);
    for (const b of fresh) {
      const hits = old.filter((o) => match(o, b));
      if (hits.length === 1 && fresh.filter((f) => match(hits[0], f)).length === 1) from.set(id(b), hits[0]);
    }
  }
  // Back after dropping out. MMT UIDs are only dates, so there just for a day; your own list never drops out by itself.
  for (const b of now.values()) {
    if (from.has(id(b)) || b.ref || b.source === 'manual') continue;
    const g = prevGone.find((x) => id(x) === id(b) && (b.source !== 'ingo' || Date.parse(nowISO) - Date.parse(x.at) < 86400000));
    if (g) from.set(id(b), g);
  }

  const gone = [
    ...prevGone.filter((g) => ![...from.values()].includes(g)),
    ...lost().map((b) => ({ ref: b.ref, source: b.source, uid: b.uid, ...(b.was ? { was: b.was } : {}), at: nowISO })),
  ];
  const used = new Set([...gone, ...from.values(), ...all].map((b) => b.ref).filter(Boolean));
  const next = (start) => {
    const base = `HON-${start.slice(2, 10).replace(/-/g, '')}-${ROOM}`;
    let ref = base;
    for (let n = 2; used.has(ref); n++) ref = base + n;
    used.add(ref);
    return ref;
  };
  const bookings = all.map((b) => {
    const { ref: given, was: _, ...rest } = b;
    if (!isGuest(b)) return rest;
    const p = from.get(id(b));
    const ref = (b.source === 'manual' && given) || (p && p.ref) || given || next(b.start);
    const was = p ? [...new Set([...(p.was || []), p.uid])].filter((u) => u !== b.uid) : [];
    return { ...rest, ref, ...(was.length ? { was } : {}) };
  });
  return { bookings, gone };
}

// Entries fetched live this run (rule 8 joins only these).
const fetchedNow = new WeakSet();

function nightsOf(ev) {
  const out = [];
  for (let d = ev.start.slice(0, 10); d < ev.end.slice(0, 10); d = addDays(d, 1)) out.push(d);
  return out;
}

// blocked-dates.json: [{ "from": "2026-12-24", "to": "2026-12-26", "kind": "closed", "note": "Family" }]
// "from" and "to" are the first and last NIGHT blocked, both included.
// "kind" is "direct" for a guest who booked with us directly; anything else
// (or nothing) means closed. It only changes the dashboard's label: every
// platform sees the same "Blocked — Hari Om Niwas" either way.
// Rule 10: anything wrong in the file stops the sync.
function readManualBlocks() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(BLOCKED_PATH, 'utf8')); }
  catch (e) { throw new Error('blocked-dates.json could not be read, so nothing was changed: ' + e.message); }
  if (!Array.isArray(raw)) throw new Error('blocked-dates.json must be a list, so nothing was changed');
  const ok = /^\d{4}-\d{2}-\d{2}$/;
  return raw.flatMap((b, i) => {
    if (!b || !ok.test(b.from) || !ok.test(b.to) || b.to < b.from) {
      throw new Error(`blocked-dates.json entry ${i + 1} is wrong, so nothing was changed: needs "from" and "to" as YYYY-MM-DD, with "to" not before "from"`);
    }
    const end = addDays(b.to, 1);
    return [{
      uid: `manual-${b.from}-${b.to}`, source: 'manual', sourceName: 'Blocked',
      kind: b.kind === 'direct' ? 'direct' : 'closed',
      summary: b.kind === 'direct' ? 'Direct booking' : 'Blocked', start  /* notes never go public */: b.from, end, allDay: true,
      nights: nightsOf({ start: b.from, end }).length,
      // Rule 11: from the voucher. Anything else in "ref" is ignored, so nothing private can go public here.
      ...(b.kind === 'direct' && REF.test(b.ref) ? { ref: b.ref } : {}),
    }];
  });
}

function fetchText(url, redirectsLeft = 5) {
  if (url.startsWith('file://')) return Promise.resolve(fs.readFileSync(url.slice(7), 'utf8'));
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'hariomniwas-calendar-sync' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        return resolve(fetchText(new URL(res.headers.location, url).toString(), redirectsLeft - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        if (!data.includes('BEGIN:VCALENDAR')) return reject(new Error('Response is not an iCal feed'));
        resolve(data);
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error('Timed out after 20s')));
    req.on('error', reject);
  });
}

function unfold(text) {
  const out = [];
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) out[out.length - 1] += line.slice(1);
    else out.push(line);
  }
  return out;
}

function parseDate(value) {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined) return { date: `${y}-${mo}-${d}`, allDay: true };
  return { date: `${y}-${mo}-${d}T${h}:${mi}:${s}${z ? 'Z' : ''}`, allDay: false };
}

function parseICS(text, sourceKey, sourceName) {
  const events = [];
  let cur = null;
  for (const raw of unfold(text)) {
    const line = raw.trim();
    if (line === 'BEGIN:VEVENT') cur = {};
    else if (line === 'END:VEVENT') { if (cur && cur.start && cur.end) events.push(cur); cur = null; }
    else if (cur) {
      const i = line.indexOf(':');
      if (i === -1) continue;
      const key = line.slice(0, i).split(';')[0];
      const val = line.slice(i + 1);
      if (key === 'DTSTART') cur.start = parseDate(val);
      else if (key === 'DTEND') cur.end = parseDate(val);
      else if (key === 'SUMMARY') cur.summary = val.replace(/\\,/g, ',');
      else if (key === 'UID') cur.uid = val;
    }
  }
  return events
    .filter((e) => e.start && e.end)
    .map((e, i) => ({
      uid: e.uid || `${sourceKey}-${e.start.date}-${i}`,
      source: sourceKey,
      sourceName,
      summary: e.summary || 'Booked',
      start: e.start.date,
      end: e.end.date,
      allDay: e.start.allDay,
      nights: e.start.allDay ? Math.max(1, Math.round((new Date(e.end.date) - new Date(e.start.date)) / 86400000)) : null,
    }));
}

function toICSDate(iso, allDay) {
  return allDay ? iso.replace(/-/g, '') : iso.replace(/[-:]/g, '');
}

// Kept strictly to the iCal standard (RFC 5545) and plain ASCII. Airbnb and
// Booking.com accept looser files, but MMT's importer rejects a feed whose
// events lack DTSTAMP ("Incorrect link. Please add a valid calendar link").
function buildICS(events, calName, plain = false) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = plain
    ? ['BEGIN:VCALENDAR', 'PRODID:-//Hari Om Niwas//Calendar Hub//EN', 'VERSION:2.0']
    : ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hari Om Niwas//Calendar Hub//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${calName}`];
  for (const ev of events) {
    lines.push('BEGIN:VEVENT');
    lines.push(plain
      ? `UID:${crypto.createHash('sha1').update(ev.source + '|' + ev.uid).digest('hex').slice(0, 20)}@hariomniwas.in`
      : `UID:${ev.source}-${ev.uid}@hariomniwas.in`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART${ev.allDay ? ';VALUE=DATE' : ''}:${toICSDate(ev.start, ev.allDay)}`);
    lines.push(`DTEND${ev.allDay ? ';VALUE=DATE' : ''}:${toICSDate(ev.end, ev.allDay)}`);
    lines.push(`SUMMARY:${plain ? 'Not available' : ev.source === 'manual' ? 'Blocked - Hari Om Niwas' : 'Blocked - ' + ev.sourceName}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

// The Worker passes its GitHub token's expiry on each run it starts:
// a date, "none" for a token that never expires, or nothing (GitHub's own
// schedule, or the Worker couldn't tell), which keeps the last known value.
function tokenExpiry(prev) {
  const v = (process.env.TOKEN_EXPIRES || '').trim();
  if (v === 'none') return null;
  const m = v.match(/^\d{4}-\d{2}-\d{2}/);
  if (m) return m[0];
  return (prev && prev.tokenExpires) || null;
}

function readPrevious() {
  try { return JSON.parse(fs.readFileSync(CAL_PATH, 'utf8')); } catch { return null; }
}

async function main() {
  const prev = readPrevious();
  const prevBookings = (prev && Array.isArray(prev.bookings)) ? prev.bookings : [];
  const all = [];
  const status = [];
  // Today in Jodhpur, not UTC: Booking.com drops a stay at midnight IST on
  // checkout day, while UTC is still on the day before (5:30 behind).
  const today = todayIST();
  const nowISO = new Date().toISOString();
  // When a platform started failing, so the daily check can mail about one that stays down.
  const failingSince = (key) => {
    const p = ((prev && prev.sources) || []).find((s) => s.key === key);
    return (p && !p.ok && p.since) || nowISO;
  };

  for (const feed of FEEDS) {
    const carried = prevBookings.filter((b) => b.source === feed.key);
    if (!feed.url) {
      all.push(...carried);
      status.push({ name: feed.name, key: feed.key, ok: false, error: 'No URL configured (missing secret)', since: failingSince(feed.key), carriedForward: carried.length });
      continue;
    }
    try {
      const parsed = parseICS(await fetchText(feed.url), feed.key, feed.name);
      const events = feed.keep ? parsed.filter(feed.keep) : parsed;
      // Rule 9: had upcoming stays, now none at all.
      const upcoming = (b) => b.end.slice(0, 10) > today;
      const had = carried.filter(upcoming).length;
      const before = ((prev && prev.sources) || []).find((s) => s.key === feed.key);
      if (had && !events.some(upcoming)) {
        const since = (before && before.emptySince) || nowISO;
        if (Date.now() - Date.parse(since) < EMPTY_WAIT_H(had) * 3600000) {
          all.push(...carried);
          status.push({ name: feed.name, key: feed.key, ok: false, error: 'Suddenly lists no bookings', since, emptySince: since, carriedForward: carried.length });
          continue;
        }
      }
      for (const ev of events) fetchedNow.add(ev);
      all.push(...events);
      const entry = { name: feed.name, key: feed.key, ok: true, count: events.length };
      if (parsed.length !== events.length) entry.ignoredBlocks = parsed.length - events.length;
      status.push(entry);
    } catch (err) {
      // Keep the last known bookings so the other platforms stay blocked.
      all.push(...carried);
      status.push({ name: feed.name, key: feed.key, ok: false, error: err.message, since: failingSince(feed.key), carriedForward: carried.length });
    }
  }

  // Join MMT's per-night entries into stays (rule 8).
  const manual = readManualBlocks();
  const earlyTrusted = new Set(all.concat(manual).filter((e) => TRUSTED.has(e.source)).flatMap(nightsOf));
  const mmtSplits = readMmtSplits();
  const joined = joinNightly(all, 'ingo', earlyTrusted, mmtSplits);
  all.length = 0;
  all.push(...joined);
  const ingoStatus = status.find((s) => s.key === 'ingo');
  if (ingoStatus && ingoStatus.ok) ingoStatus.count = all.filter((e) => e.source === 'ingo').length;

  // Keep the real check-in of a stay in progress (rule 6). Booking.com trims
  // nights already passed (an 18-20 stay reads 19-20 on the 19th) and gives it
  // a new UID. Same platform, same checkout, start moved up to today or
  // earlier = trimmed, not changed.
  for (const e of all) {
    const p = prevBookings.find((b) => b.source === e.source && b.end === e.end && b.start <= e.start);
    // A split you added (mmt-splits.json) is a new guest's check-in: keep it.
    if (p && e.start.slice(0, 10) <= today && !(e.source === 'ingo' && mmtSplits.has(e.start.slice(0, 10)))) {
      e.start = p.start;
      e.nights = p.nights;
      e.uid = p.uid;
    }
  }

  // MMT stays get a fixed UID from their dates (rule 8), set after rule 6 so a
  // trimmed stay keeps its original UID.
  for (const e of all) if (e.source === 'ingo' && e.allDay) e.uid = `ingo-${e.start.slice(0, 10)}-${e.end.slice(0, 10)}`;

  // Keep finished stays the platforms have stopped listing (rule 5).
  const seen = new Set(all.map((e) => e.source + '|' + e.uid));
  const liveNights = new Set(all.map((e) => nightsOf(e).map((n) => e.source + '|' + n)).flat());
  for (const b of prevBookings) {
    if (b.source === 'manual' || seen.has(b.source + '|' + b.uid) || b.end.slice(0, 10) > today) continue;
    // Already part of a stay still listed (e.g. an old per-night MMT entry now joined).
    if (nightsOf(b).every((n) => liveNights.has(b.source + '|' + n))) continue;
    all.push(b);
  }

  all.push(...manual);
  status.push({ name: 'Blocked by you', key: 'manual', ok: true, count: manual.length });

  // Drop Booking.com / MMT / Agoda entries that are only copies of trusted nights.
  const trustedNights = new Set(all.filter((e) => TRUSTED.has(e.source)).flatMap(nightsOf));
  const copies = {};
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i];
    if (TRUSTED.has(e.source)) continue;
    const nights = nightsOf(e);
    if (nights.length && nights.every((n) => trustedNights.has(n))) {
      copies[e.source] = (copies[e.source] || 0) + 1;
      all.splice(i, 1);
    }
  }
  for (const st of status) {
    if (copies[st.key]) { st.copiesRemoved = copies[st.key]; if (typeof st.count === 'number') st.count -= copies[st.key]; }
  }

  all.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.source.localeCompare(b.source)));

  const { bookings, gone } = giveRefs(all, prevBookings, (prev && Array.isArray(prev.gone)) ? prev.gone : [], nowISO);
  all.length = 0;
  all.push(...bookings);

  const statusForCompare = (s) => (s || []).map(({ key, ok, error }) => ({ key, ok, error: error || null }));
  const tokenExpires = tokenExpiry(prev);
  const unchanged = prev && prev.feedFormat === FEED_FORMAT && (prev.tokenExpires || null) === tokenExpires &&
    JSON.stringify(prev.bookings) === JSON.stringify(all) &&
    JSON.stringify(statusForCompare(prev.sources)) === JSON.stringify(statusForCompare(status));

  console.log(JSON.stringify(status, null, 2));

  if (unchanged && FEEDS.every((f) => fs.existsSync(path.join(OUT_DIR, `feed-for-${f.file || f.key}.ics`)))) {
    console.log('No change since last sync. Nothing written.');
  } else {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(CAL_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), feedFormat: FEED_FORMAT, tokenExpires, sources: status, bookings: all, gone }, null, 2) + '\n');
    // The feeds only need nights that can still be booked; history stays in calendar.json.
    const current = all.filter((e) => e.end.slice(0, 10) > today);
    fs.writeFileSync(path.join(OUT_DIR, 'merged.ics'), buildICS(current, 'Hari Om Niwas - All Platforms'));
    for (const f of FEEDS) {
      fs.writeFileSync(
        path.join(OUT_DIR, `feed-for-${f.file || f.key}.ics`),
        buildICS(current.filter((e) => e.source !== f.key), `Hari Om Niwas - for ${f.name}`, f.plain)
      );
    }
    console.log('Bookings or feed status changed. Files written.');
  }

  if (status.every((s) => !s.ok)) {
    console.error('All feeds failed. Check the secrets and source URLs.');
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { giveRefs, parseICS, buildICS, unfold, parseDate };
