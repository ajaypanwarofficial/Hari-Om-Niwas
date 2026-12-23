// Hari Om Niwas app — Laundry (linen counts, what is at the laundry, bills, payments).
//
// Anyone signed in to the app can do everything here (no captain). Counts, rates and the laundry's
// name and number live only in the database: this file is public.
//
// How the numbers fit together, per item:
//   own      pieces we have (includes the ones we can't find yet)
//   missing  can't be found right now, still ours
//   gone     lost for good or torn, already taken out of own (a running count)
//   at laundry = sent - back - lost, over the bundles that are out
//   at home    = own - at laundry - missing
//
// Every change carries a `key`. A repeat of the same key (double tap, lost reply) changes nothing and answers with the
// current picture. All changes also take turns: see commit().
//
// GET  /api/laundry                         everything the screen needs
// POST /api/laundry/bundle                  { key, lines:[{id,qty}], stayUid, date, note }        send
// POST /api/laundry/bundle/:id/edit         { rev, lines, stayUid, date, note }                   before anything is back or paid
// POST /api/laundry/bundle/:id/back         { rev, lines:[{id,qty}], bill, expected?, pay:{method,amount}? }  qty = pieces that came back now; pay = paid in the same go
// POST /api/laundry/bundle/:id/unback       { rev }                                               undo back / not found: all at the laundry again
// POST /api/laundry/bundle/:id/missing      { rev }                                               what is still out can't be found
// POST /api/laundry/bundle/:id/bill         { rev, bill }                                         null = work it out from the rates
// POST /api/laundry/bundle/:id/remove       { rev }
// POST /api/laundry/pay                     { key, ids, amount, method } | { undo: payId }
// POST /api/laundry/item                    { id?, rev?, name, hi, rate, newPrice?, own, missing, gone } | { id, rev, remove:true } | { id, rev, archive:true|false }   archived = ours, but it doesn't go to the laundry
// POST /api/laundry/rate                    { id?, rev?, name, hi, price } | { id, remove:true }      price null = not known yet
// POST /api/laundry/partner                 { rev, name, phone }

const DAY = 864e5;
const okKey = (k) => typeof k === 'string' && /^[a-z0-9]{12,40}$/.test(k);
const int = (v, lo, hi) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const okDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
class Bad extends Error { constructor(msg, status) { super(msg); this.status = status || 400; } }
const STALE = () => new Bad('किसी और फ़ोन ने अभी बदला — दोबारा देखें · Changed on another phone just now. Check again.', 409);

const out = (l) => l.sent - l.back - l.lost;
const rows = async (st) => (await st.all()).results || [];

// The bill from the rates. A line sent before its rate was known uses the rate card as it is now.
function priced(lines, rates) {
  let sum = 0, unknown = 0;
  const L = lines.map((l) => {
    const r = l.price != null ? l.price : rates.priceOf(l);
    if (r == null) unknown += l.sent; else sum += r * l.sent;
    return { ...l, price: r == null ? null : r };
  });
  return { lines: L, sum, unknown };
}
function bundleView(b, rates) {
  const p = priced(JSON.parse(b.lines), rates);
  return {
    id: b.id, rev: b.rev, date: b.date, by: b.by, note: b.note, partner: b.partner,
    stay: b.stay_uid ? { uid: b.stay_uid, src: b.stay_src, start: b.stay_start, end: b.stay_end } : null,
    lines: p.lines, pieces: p.lines.reduce((n, l) => n + l.sent, 0), out: p.lines.reduce((n, l) => n + out(l), 0),
    expected: p.sum, unknown: b.bill == null ? p.unknown : 0, bill: b.bill, amount: b.bill == null ? p.sum : b.bill,
    backAt: b.back_at, backBy: b.back_by, paid: b.paid,
  };
}

// Two phones changing things at the same moment: one goes through, the other is worked out again on the new numbers.
export async function laundry(...args) {
  for (let i = 0; ; i++) {
    try { return await run(...args); }
    catch (e) { if (i >= 8 || !/laundry_lock/.test(String(e && e.message))) throw e; await new Promise((r) => setTimeout(r, 15 + Math.random() * 60 * (i + 1))); }
  }
}

async function run(req, env, h, url, who, body) {
  const { json, now, clean, istDate, calendar, isStay, srcName } = h;
  const DB = env.DB, m = req.method, path = url.pathname.replace(/^\/api\/laundry/, '');
  const say = (what, bundle, item) => DB.prepare('INSERT INTO laundry_log (at, who, what, bundle, item) VALUES (?, ?, ?, ?, ?)').bind(now(), who, clean(what, 500), bundle || null, item || null);
  const partner = async () => { const r = await DB.prepare("SELECT v FROM kv WHERE k = 'laundry'").first(); try { return r ? JSON.parse(r.v) : { name: '', phone: '' }; } catch (e) { return { name: '', phone: '' }; } };
  const turn = m === 'POST' ? ((await DB.prepare('SELECT MAX(n) AS n FROM laundry_lock').first()).n || 0) : 0;   // read before anything else
  // All or nothing. The first statement fails, and the whole change with it, if anyone else changed anything since `turn` was read.
  const commit = (list) => DB.batch([DB.prepare('INSERT INTO laundry_lock (n, key) VALUES (?, ?)').bind(turn + 1, body.key), ...list]);
  const rateMap = async () => {
    const [r, i] = await Promise.all([rows(DB.prepare('SELECT * FROM laundry_rates')), rows(DB.prepare('SELECT id, rate FROM laundry_items'))]);
    const map = new Map(r.map((x) => [x.id, x])), now = new Map(i.map((x) => [x.id, x.rate]));
    map.priceOf = (l) => { const x = map.get(now.get(l.id)) || map.get(l.rate); return x && x.price != null ? x.price : null; };
    return map;
  };
  // Bundles that still hold pieces: only these matter for "at the laundry"
  const outNow = async (skip) => {
    const n = new Map();
    for (const b of await rows(DB.prepare('SELECT id, lines FROM laundry_bundles WHERE removed = 0 AND open = 1'))) {
      if (b.id === skip) continue;
      for (const l of JSON.parse(b.lines)) n.set(l.id, (n.get(l.id) || 0) + out(l));
    }
    return n;
  };

  async function everything(extra) {
    const today = istDate(now()), since = istDate(now() - 200 * DAY);
    const [items, rates, bundles, pays, log, p, cal] = await Promise.all([
      rows(DB.prepare('SELECT * FROM laundry_items WHERE removed = 0 ORDER BY ord, id')),
      rows(DB.prepare('SELECT * FROM laundry_rates WHERE removed = 0 ORDER BY ord, id')),
      rows(DB.prepare('SELECT * FROM laundry_bundles WHERE removed = 0 AND (open = 1 OR paid IS NULL OR date >= ?) ORDER BY date DESC, id DESC').bind(since)),
      rows(DB.prepare('SELECT * FROM laundry_pays WHERE undone = 0 AND at >= ? ORDER BY at DESC').bind(now() - 200 * DAY)),
      rows(DB.prepare('SELECT at, who, what, bundle, item FROM laundry_log ORDER BY id DESC LIMIT 60')),
      partner(), calendar(env),
    ]);
    const rm = await rateMap(), n = await outNow();
    const itemView = (i) => ({ id: i.id, rev: i.rev, name: i.name, hi: i.hi, rate: i.rate, own: i.own, missing: i.missing, gone: i.gone, laundry: n.get(i.id) || 0, home: i.own - i.missing - (n.get(i.id) || 0) });
    const stays = (cal.bookings || []).filter((b) => isStay(b) && b.start <= today && b.end >= istDate(now() - 14 * DAY))
      .map((b) => ({ uid: b.uid, src: srcName(b.sourceName), start: b.start, end: b.end })).sort((a, b) => (a.end < b.end ? 1 : -1));
    return json(req, 200, {
      ...extra, now: now(), today, partner: p, rates: rates.map((r) => ({ id: r.id, rev: r.rev, name: r.name, hi: r.hi, price: r.price })),
      items: items.filter((i) => !i.archived).map(itemView), archived: items.filter((i) => i.archived).map(itemView),
      bundles: bundles.map((b) => bundleView(b, rm)),
      pays: pays.map((x) => ({ id: x.id, at: x.at, who: x.who, method: x.method, amount: x.amount, bundles: JSON.parse(x.bundles), billed: x.billed })),
      log, stays,
    });
  }

  // Lines for a new or edited bundle: names and rates are copied in, so later changes never alter an old bill.
  async function buildLines(list, skip, old) {
    if (!Array.isArray(list) || list.length > 100) throw new Bad('Bad list.');
    const items = new Map((await rows(DB.prepare('SELECT * FROM laundry_items WHERE removed = 0 AND archived = 0'))).map((i) => [i.id, i]));
    const rm = await rateMap(), n = await outNow(skip), lines = [];
    for (const x of list) {
      const qty = int(x && x.qty, 0, 999), i = items.get(x && x.id);
      if (qty === null) throw new Bad('Bad request.');
      if (!i || lines.some((l) => l.id === i.id)) throw new Bad('यह सामान सूची में नहीं है · That item is not in the list any more.', 409);
      if (!qty) continue;
      const home = i.own - i.missing - (n.get(i.id) || 0);
      if (qty > home) throw new Bad((i.hi || i.name) + ': घर पर सिर्फ़ ' + Math.max(0, home) + ' · only ' + Math.max(0, home) + ' of ' + i.name + ' at home', 409);
      const was = (old || []).find((l) => l.id === i.id), r = rm.get(i.rate);
      lines.push({ id: i.id, name: i.name, hi: i.hi, rate: i.rate, price: was && was.price != null ? was.price : r ? r.price : null, sent: qty, back: 0, lost: 0 });
    }
    if (!lines.length) throw new Bad('कम से कम एक चीज़ चुनें · Pick at least one item.');
    return lines;
  }
  async function details(b, old) {
    const today = istDate(now()), date = b.date === undefined ? today : b.date;
    if (!okDate(date) || date > today || date < istDate(now() - 60 * DAY)) throw new Bad('तारीख ठीक नहीं है · That date doesn\'t look right.');
    let stay = null;
    if (b.stayUid) {
      const s = ((await calendar(env)).bookings || []).find((x) => x.uid === b.stayUid && isStay(x));
      if (s) stay = { uid: s.uid, src: srcName(s.sourceName), start: s.start, end: s.end };
      else if (old && old.stay_uid === b.stayUid) stay = { uid: old.stay_uid, src: old.stay_src, start: old.stay_start, end: old.stay_end };
    }
    return { date, stay: stay || {}, note: clean(b.note, 300) || null };
  }
  const summary = (lines) => lines.map((l) => l.sent + ' × ' + l.name).join(', ');
  const getBundle = async (id) => { const b = await DB.prepare('SELECT * FROM laundry_bundles WHERE id = ? AND removed = 0').bind(id).first(); if (!b) throw new Bad('यह गठरी नहीं मिली · That bundle is not there any more.', 404); return b; };
  async function change(b, set, vals, what, more) {
    if (body.rev !== b.rev) throw STALE();
    await commit([DB.prepare('UPDATE laundry_bundles SET ' + set + ', rev = rev + 1 WHERE id = ?').bind(...vals, b.id), ...(more || []), say(what, b.id)]);
    return everything();
  }

  try {
    if (path === '' && m === 'GET') return everything();
    if (m !== 'POST') return json(req, 404, { error: 'Not found.' });
    if (!okKey(body.key)) throw new Bad('Bad request.');
    if (await DB.prepare('SELECT n FROM laundry_lock WHERE key = ?').bind(body.key).first()) {     // this very change already arrived
      const b = await DB.prepare('SELECT id FROM laundry_bundles WHERE key = ?').bind(body.key).first();
      return everything({ bundle: b ? b.id : undefined, pay: body.key });
    }

    if (path === '/bundle') {
      const lines = await buildLines(body.lines), d = await details(body), p = await partner();
      const res = await commit([
        DB.prepare(`INSERT INTO laundry_bundles (key, created, by, date, stay_uid, stay_src, stay_start, stay_end, partner, lines, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
          .bind(body.key, now(), who, d.date, d.stay.uid || null, d.stay.src || null, d.stay.start || null, d.stay.end || null, p.name || null, JSON.stringify(lines), d.note),
        DB.prepare('INSERT INTO laundry_log (at, who, what, bundle) SELECT ?, ?, ?, MAX(id) FROM laundry_bundles').bind(now(), who, clean('sent: ' + summary(lines), 500)),
      ]);
      return everything({ bundle: res[1].results[0].id });
    }

    const mm = path.match(/^\/bundle\/(\d+)\/(edit|back|unback|missing|bill|remove)$/);
    if (mm) {
      const b = await getBundle(+mm[1]), act = mm[2], lines = JSON.parse(b.lines);
      const touched = lines.some((l) => l.back || l.lost);
      if (['edit', 'bill', 'remove'].includes(act) && b.paid) throw new Bad('यह बिल चुका दिया है। पहले भुगतान हटाएं · This bill is paid. Undo the payment first.', 409);
      if (act === 'edit' || act === 'remove') {
        if (body.rev !== b.rev) throw STALE();
        if (touched) throw new Bad('कुछ वापस आ चुका है। पहले “वापस” हटाएं · Some of it is already back. Undo that first.', 409);
        if (act === 'remove') return await change(b, 'removed = 1, open = 0', [], 'deleted: ' + summary(lines));
        const next = await buildLines(body.lines, b.id, lines), d = await details(body, b);
        return await change(b, 'lines = ?, date = ?, stay_uid = ?, stay_src = ?, stay_start = ?, stay_end = ?, note = ?',
          [JSON.stringify(next), d.date, d.stay.uid || null, d.stay.src || null, d.stay.start || null, d.stay.end || null, d.note], 'changed: ' + summary(lines) + ' -> ' + summary(next));
      }
      if (act === 'back') {
        if (!Array.isArray(body.lines)) throw new Bad('Bad list.');
        const got = [];
        for (const x of body.lines) {
          const l = lines.find((y) => y.id === (x && x.id)), q = int(x && x.qty, 0, 999);
          if (!l || q === null || q > out(l)) { if (body.rev !== b.rev) throw STALE(); throw new Bad('गिनती भेजे हुए से ज़्यादा है · That is more than was sent.'); }
          l.back += q; if (q) got.push(q + ' × ' + l.name);
        }
        let bill = b.bill;
        if (body.bill !== undefined && !b.paid) { bill = body.bill === null ? null : int(body.bill, 0, 200000); if (body.bill !== null && bill === null) throw new Bad('बिल की राशि ठीक नहीं · That bill amount doesn\'t look right.'); }
        const left = lines.filter((l) => out(l) > 0);
        // Paid in the same go: the amount paid is the bill
        const paid = body.pay && !b.paid ? { amount: int(body.pay.amount, 1, 200000), method: ['cash', 'upi'].includes(body.pay.method) ? body.pay.method : 'other' } : null;
        if (paid && paid.amount === null) throw new Bad('कितने पैसे दिए? · How much was paid?');
        if (!got.length && (paid || bill === b.bill)) throw new Bad('कुछ नहीं चुना · Nothing was marked back.');
        // The amount she saw came from the rates, and a rate has changed since
        if (body.expected !== undefined && !b.paid && bill === null && priced(lines, await rateMap()).sum !== body.expected) throw STALE();
        const was = { [b.id]: { bill, open: lines.filter((l) => l.price == null).map((l) => l.id) } };
        const keep = paid ? priced(lines, await rateMap()).lines : lines;       // a paid bill keeps the rates of that day
        return await change(b, 'lines = ?, open = ?, bill = ?, paid = ?, back_at = ?, back_by = ?', [JSON.stringify(keep), left.length ? 1 : 0, paid ? paid.amount : bill, paid ? body.key : b.paid, now(), who],
          'back: ' + (got.join(', ') || 'nothing') + (left.length ? '; still out: ' + left.map((l) => out(l) + ' × ' + l.name).join(', ') : '') + (bill !== b.bill ? '; bill ' + (bill === null ? 'from rates' : '₹' + bill) : ''),
          paid ? [DB.prepare('INSERT INTO laundry_pays (id, at, who, method, amount, billed, bundles, was) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(body.key, now(), who, paid.method, paid.amount, paid.amount, JSON.stringify([b.id]), JSON.stringify(was)),
            say('paid ₹' + paid.amount + ' (' + paid.method + ') for #' + b.id)] : []);
      }
      if (act === 'unback') {
        if (body.rev !== b.rev) throw STALE();
        if (!touched) throw new Bad('कुछ वापस नहीं आया है · Nothing is marked back.');
        // Those pieces may have gone out again since; then they can't also be in this bundle.
        const n = await outNow(), items = new Map((await rows(DB.prepare('SELECT * FROM laundry_items'))).map((i) => [i.id, i])), found = [];
        for (const l of lines.filter((y) => y.back || y.lost)) {
          const i = items.get(l.id), d = i ? Math.min(l.lost, i.missing) : 0;
          if (!i || i.removed || i.own - (i.missing - d) - (n.get(l.id) || 0) - l.back - l.lost < 0) throw new Bad((l.hi || l.name) + ' की गिनती बाद में बदल गई है, इसलिए यह नहीं हो सकता · ' + l.name + ' has gone out again or its count changed since, so this can\'t be undone.', 409);
          if (d) found.push(DB.prepare('UPDATE laundry_items SET missing = missing - ?, rev = rev + 1 WHERE id = ?').bind(d, l.id));
          if (i.archived) found.push(DB.prepare('UPDATE laundry_items SET archived = 0, rev = rev + 1 WHERE id = ?').bind(l.id));      // out again, so back in the list
          l.back = 0; l.lost = 0;
        }
        return await change(b, 'lines = ?, open = 1, back_at = NULL, back_by = NULL', [JSON.stringify(lines)], 'undo: all at the laundry again', found);
      }
      if (act === 'missing') {
        const left = lines.filter((l) => out(l) > 0).map((l) => ({ id: l.id, name: l.name, n: out(l) }));
        if (body.rev !== b.rev) throw STALE();
        if (!left.length) throw new Bad('सब वापस आ चुका है · Everything is already back.');
        for (const l of lines) l.lost += out(l);
        return await change(b, 'lines = ?, open = 0', [JSON.stringify(lines)], 'not found: ' + left.map((l) => l.n + ' × ' + l.name).join(', '),
          left.map((l) => DB.prepare('UPDATE laundry_items SET missing = missing + ?, rev = rev + 1 WHERE id = ?').bind(l.n, l.id)));
      }
      if (act === 'bill') {
        const bill = body.bill === null ? null : int(body.bill, 0, 200000);
        if (body.bill !== null && bill === null) throw new Bad('बिल की राशि ठीक नहीं · That bill amount doesn\'t look right.');
        return await change(b, 'bill = ?', [bill], bill === null ? 'bill: worked out from the rates' : 'bill: ₹' + bill);
      }
    }

    if (path === '/pay') {
      if (body.undo) {
        const p = await DB.prepare('SELECT * FROM laundry_pays WHERE id = ? AND undone = 0').bind(String(body.undo)).first();
        if (!p) throw new Bad('यह भुगतान नहीं मिला · That payment is not there any more.', 404);
        // Put each bill back to what it was before the payment
        const was = JSON.parse(p.was || '{}'), undo = [];
        for (const b of await rows(DB.prepare('SELECT * FROM laundry_bundles WHERE paid = ?').bind(p.id))) {
          const w = was[b.id] || { bill: b.bill, open: [] }, lines = JSON.parse(b.lines).map((l) => (w.open.includes(l.id) ? { ...l, price: null } : l));
          undo.push(DB.prepare('UPDATE laundry_bundles SET paid = NULL, bill = ?, lines = ?, rev = rev + 1 WHERE id = ?').bind(w.bill, JSON.stringify(lines), b.id));
        }
        await commit([...undo, DB.prepare('UPDATE laundry_pays SET undone = 1 WHERE id = ?').bind(p.id), say('payment undone: ₹' + p.amount)]);
        return everything();
      }
      const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((x) => Number.isInteger(x)))] : [], amount = int(body.amount, 1, 500000);
      if (!ids.length || ids.length > 80) throw new Bad('कौन से बिल? · Which bills?');
      if (amount === null) throw new Bad('कितने पैसे दिए? · How much was paid?');
      const q = ids.map(() => '?').join(','), rm = await rateMap();
      const list = await rows(DB.prepare('SELECT * FROM laundry_bundles WHERE removed = 0 AND paid IS NULL AND id IN (' + q + ')').bind(...ids));
      if (list.length !== ids.length) throw STALE();
      const views = list.map((b) => bundleView(b, rm)), total = views.reduce((n, b) => n + b.amount, 0);
      const blank = views.length > 1 && views.find((b) => b.unknown);
      if (blank) throw new Bad('#' + blank.id + ' का पूरा रेट पता नहीं, पहले उसका बिल डालें · Some rates in #' + blank.id + ' are missing. Enter its bill first.');
      if (body.billed !== total) throw STALE();                 // a bill changed while the pay screen was open
      const billed = views.length === 1 && views[0].unknown ? amount : total;      // no rate known: what was paid is the bill
      const was = Object.fromEntries(list.map((b) => [b.id, { bill: b.bill, open: JSON.parse(b.lines).filter((l) => l.price == null).map((l) => l.id) }]));
      const method = ['cash', 'upi'].includes(body.method) ? body.method : 'other';
      // One bill: what was paid is what it cost. Several: each keeps its own bill, and the payment keeps the total.
      await commit([
        DB.prepare('INSERT INTO laundry_pays (id, at, who, method, amount, billed, bundles, was) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(body.key, now(), who, method, amount, billed, JSON.stringify(ids), JSON.stringify(was)),
        ...views.map((b) => DB.prepare('UPDATE laundry_bundles SET paid = ?, bill = ?, lines = ?, rev = rev + 1 WHERE id = ?').bind(body.key, views.length === 1 ? amount : b.amount, JSON.stringify(b.lines), b.id)),
        say('paid ₹' + amount + ' (' + method + ') for ' + ids.map((i) => '#' + i).join(', ') + (amount !== billed ? '; bills came to ₹' + billed : '')),
      ]);
      return everything({ pay: body.key });
    }

    if (path === '/item') {
      const old = body.id ? await DB.prepare('SELECT * FROM laundry_items WHERE id = ? AND removed = 0').bind(body.id).first() : null;
      if (body.id && !old) throw new Bad('यह सामान नहीं मिला · That item is not there any more.', 404);
      if (old && body.rev !== old.rev) throw STALE();
      const atL = old ? (await outNow()).get(old.id) || 0 : 0;
      if (body.remove) {
        if (!old) throw new Bad('Bad request.');
        if (atL) throw new Bad(atL + ' अभी लॉन्ड्री में हैं · ' + atL + ' are at the laundry. Mark them back first.', 409);
        await commit([DB.prepare('UPDATE laundry_items SET removed = 1, rev = rev + 1 WHERE id = ?').bind(old.id), say('item removed: ' + old.name, null, old.id)]);
        return everything();
      }
      if (body.archive !== undefined) {
        if (!old || typeof body.archive !== 'boolean') throw new Bad('Bad request.');
        if (body.archive && atL) throw new Bad(atL + ' अभी लॉन्ड्री में हैं · ' + atL + ' are at the laundry. Mark them back first.', 409);
        if (!!old.archived === body.archive) return everything();
        await commit([DB.prepare('UPDATE laundry_items SET archived = ?, rev = rev + 1 WHERE id = ?').bind(body.archive ? 1 : 0, old.id), say((body.archive ? 'archived: ' : 'back in the list: ') + old.name, null, old.id)]);
        return everything();
      }
      const name = clean(body.name, 60), hi = clean(body.hi, 60) || null, own = int(body.own, 0, 9999), missing = int(body.missing, 0, 9999), gone = int(body.gone, 0, 9999);
      if (!name) throw new Bad('नाम डालें · Give it a name.');
      if (own === null || missing === null || gone === null) throw new Bad('गिनती ठीक नहीं · Check the counts.');
      if (own - missing - atL < 0) throw new Bad(atL + ' लॉन्ड्री में हैं, इसलिए कुल इतना कम नहीं हो सकता · ' + atL + ' are at the laundry, so the total can\'t be that low.', 409);
      const price = body.newPrice == null ? null : int(body.newPrice, 0, 20000);
      if (body.newPrice != null && price === null) throw new Bad('रेट ठीक नहीं · That rate doesn\'t look right.');
      const rate = body.rate == null ? null : int(body.rate, 1, 1e9), list = [];
      if (price === null && body.rate != null && !(await DB.prepare('SELECT id FROM laundry_rates WHERE id = ? AND removed = 0').bind(rate).first())) throw new Bad('वह रेट नहीं मिला · That rate is not in the list any more.');
      // A price typed with the item fills in its own empty rate, or makes a new rate of the same name
      const empty = price !== null && old && old.rate ? await DB.prepare('SELECT * FROM laundry_rates WHERE id = ? AND removed = 0 AND price IS NULL').bind(old.rate).first() : null;
      if (empty) list.push(DB.prepare('UPDATE laundry_rates SET price = ?, rev = rev + 1 WHERE id = ?').bind(price, empty.id), say('rate: ' + empty.name + ' — -> ₹' + price));
      else if (price !== null) list.push(DB.prepare('INSERT INTO laundry_rates (name, hi, price, ord) SELECT ?, ?, ?, COALESCE(MAX(ord), 0) + 1 FROM laundry_rates').bind(name, hi, price), say('new rate: ' + name + ' ₹' + price));
      const pick = price !== null && !empty ? '(SELECT MAX(id) + 0 * COALESCE(?, 0) FROM laundry_rates)' : '?';
      if (old) {
        list.push(DB.prepare('UPDATE laundry_items SET name = ?, hi = ?, rate = ' + pick + ', own = ?, missing = ?, gone = ?, rev = rev + 1 WHERE id = ?').bind(name, hi, empty ? empty.id : rate, own, missing, gone, old.id));
        const d = [['own', 'total'], ['missing', 'not found'], ['gone', 'lost or torn']].filter(([k]) => old[k] !== { own, missing, gone }[k]).map(([k, t]) => t + ' ' + old[k] + ' -> ' + { own, missing, gone }[k]);
        if (old.name !== name) d.push('name was ' + old.name);
        if (price === null && old.rate !== rate) d.push('rate changed');
        if (d.length) list.push(say(name + ': ' + d.join(', '), null, old.id));
      } else {
        list.push(DB.prepare('INSERT INTO laundry_items (name, hi, rate, own, missing, gone, ord) SELECT ?, ?, ' + pick + ', ?, ?, ?, COALESCE(MAX(ord), 0) + 1 FROM laundry_items').bind(name, hi, rate, own, missing, gone), say('new item: ' + name + ', ' + own));
      }
      await commit(list);
      return everything();
    }

    if (path === '/rate') {
      const old = body.id ? await DB.prepare('SELECT * FROM laundry_rates WHERE id = ? AND removed = 0').bind(body.id).first() : null;
      if (body.id && !old) throw new Bad('यह रेट नहीं मिला · That rate is not there any more.', 404);
      if (old && body.rev !== old.rev) throw STALE();
      if (body.remove) {
        if (!old) throw new Bad('Bad request.');
        const used = await rows(DB.prepare('SELECT name FROM laundry_items WHERE rate = ? AND removed = 0').bind(old.id));
        if (used.length) throw new Bad('यह रेट इस्तेमाल में है · Still used by: ' + used.map((x) => x.name).join(', '), 409);
        await commit([DB.prepare('UPDATE laundry_rates SET removed = 1 WHERE id = ?').bind(old.id), say('rate removed: ' + old.name)]);
        return everything();
      }
      const name = clean(body.name, 60), hi = clean(body.hi, 60) || null, price = body.price === null ? null : int(body.price, 0, 20000);
      if (!name) throw new Bad('नाम डालें · Give it a name.');
      if (body.price !== null && price === null) throw new Bad('रेट ठीक नहीं · That rate doesn\'t look right.');
      if (old) await commit([DB.prepare('UPDATE laundry_rates SET name = ?, hi = ?, price = ?, rev = rev + 1 WHERE id = ?').bind(name, hi, price, old.id),
        say('rate: ' + name + ' ' + (old.price == null ? '—' : '₹' + old.price) + ' -> ' + (price == null ? '—' : '₹' + price))]);
      else await commit([DB.prepare('INSERT INTO laundry_rates (name, hi, price, ord) SELECT ?, ?, ?, COALESCE(MAX(ord), 0) + 1 FROM laundry_rates').bind(name, hi, price), say('new rate: ' + name + ' ' + (price == null ? '—' : '₹' + price))]);
      return everything();
    }

    if (path === '/partner') {
      const old = await partner();
      if ((body.rev || 0) !== (old.rev || 0)) throw STALE();
      const name = clean(body.name, 60), digits = String(body.phone || '').replace(/\D/g, '').replace(/^0+/, '');
      const phone = digits.length === 10 ? '91' + digits : digits;
      if (!name) throw new Bad('लॉन्ड्री का नाम डालें · Give the laundry a name.');
      if (phone && !/^\d{11,15}$/.test(phone)) throw new Bad('नंबर ठीक नहीं · That phone number doesn\'t look right.');
      await commit([DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('laundry', ?)").bind(JSON.stringify({ name, phone, rev: (old.rev || 0) + 1 })), say('laundry is now ' + name)]);
      return everything();
    }
    return json(req, 404, { error: 'Not found.' });
  } catch (e) {
    if (e instanceof Bad) return json(req, e.status, { error: e.message });
    throw e;
  }
}
