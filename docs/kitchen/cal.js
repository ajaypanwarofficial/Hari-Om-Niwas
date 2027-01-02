// Hari Om Niwas app — the Calendar section.
//
// Everyone signed in sees it: dates, platform and nights only (a public file the sync writes).
// Booking, blocking and managing dates go to the booking helper (cloudflare-worker/sync-timer.js), which
// asks for the booking PIN every time (the old dashboard's PIN: same secret, DASHBOARD_PIN). The app's own PIN
// is shared by the family, so it does not open guest details. The booking PIN is typed once per phone.
window.HonCalendar = function (x) {
  'use strict';
  var $ = x.$, esc = x.esc, rs = x.rs, L = x.L, B = x.B, say = x.say;
  var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var HELPER = LOCAL ? 'http://localhost:8788' : 'https://hon-sync-timer.panwarajay149.workers.dev';
  var RUNS = 'https://api.github.com/repos/ajaypanwarofficial/Hari-Om-Niwas/actions/workflows/sync-calendar.yml/runs?per_page=1';
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MON_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var MON_HI = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
  var DOW_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], DOW_HI = ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'];
  // How long a change made on this phone is shown while the synced calendar catches up. Nights taken here stay
  // taken for hours if the sync is slow; nights reopened here are hidden only briefly, so a rebooking can't be missed.
  var ADDED_FOR = 3 * 36e5, GONE_FOR = 10 * 60000, KEEP = 'hon-cal-local';
  var FREE_DAYS = 60;

  var data = null, holidays = [], loadErr = false, checked = null, runAsked = 0, ym = null, painted = '';
  var added = [], gone = [];    // changes made on this phone that the synced calendar doesn't show yet (dates and kind only)
  try { var kept0 = JSON.parse(localStorage.getItem(KEEP) || '{}'); added = kept0.added || []; gone = kept0.gone || []; } catch (e) {}
  function keep() { try { localStorage.setItem(KEEP, JSON.stringify({ added: added, gone: gone })); } catch (e) {} }
  var epoch = 0;                // goes up at sign-out, so work still running for the last person can't touch the screen

  // ---------- dates: plain 'YYYY-MM-DD' keys, always worked out in UTC so no phone's time zone matters ----------
  function D(k) { return new Date(k + 'T00:00:00Z'); }
  function add(k, n) { var d = D(k); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function diff(a, b) { return Math.round((D(b) - D(a)) / 864e5); }
  function dm(k) { var d = D(k); return d.getUTCDate() + ' ' + MON[d.getUTCMonth()] + (Math.abs(diff(x.today(), k)) > 240 ? ' ' + k.slice(0, 4) : ''); }
  function dow(k) { return (x.en() ? DOW_EN : DOW_HI)[D(k).getUTCDay()]; }
  function nightsTxt(n) { return n + L(' रात', n === 1 ? ' night' : ' nights'); }

  // ---------- bookings ----------
  function kindOf(b) { return b.source === 'manual' ? (b.kind === 'direct' ? 'direct' : 'closed') : b.source; }
  function nameOf(b) {
    var k = kindOf(b);
    return k === 'direct' ? L('डायरेक्ट', 'Direct') : k === 'closed' ? L('बंद', 'Closed') : { airbnb: 'Airbnb', booking: 'Booking', ingo: 'MMT', agoda: 'Agoda' }[k] || b.sourceName || k;
  }
  function own(b) { return b.source === 'manual'; }
  function same(a, b) { return a.start === b.start && a.end === b.end; }
  function list() {
    if (!data) return [];
    var base = data.bookings.filter(function (b) { return !(own(b) && gone.some(function (g) { return same(g, b); })); });
    var extra = added.filter(function (a) { return !base.some(function (b) { return own(b) && same(a, b); }); });
    return base.concat(extra).sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
  }
  // Drop local changes the synced calendar has caught up with. It must be newer than the change: after a cancel
  // and a rebooking of the same dates, the old calendar still "shows" them.
  function settle() {
    var gen = Date.parse(data.generatedAt) || 0, has = function (o) { return data.bookings.some(function (b) { return own(b) && same(o, b); }); };
    added = added.filter(function (a) { return Date.now() - a.at < ADDED_FOR && !(gen > a.at && has(a)); });
    gone = gone.filter(function (g) { return Date.now() - g.at < GONE_FOR && !(gen > g.at && !has(g)); });
    keep();
  }
  function onNight(k) { return list().filter(function (b) { return b.start <= k && k < b.end; }); }
  function clash(from, out, skip) { return list().filter(function (b) { return !(skip && own(b) && same(skip, b)) && b.start < out && from < b.end; })[0]; }
  function markAdded(from, out, kind) { gone = gone.filter(function (g) { return !same(g, { start: from, end: out }); }); added.push({ source: 'manual', kind: kind, start: from, end: out, nights: diff(from, out), at: Date.now(), fresh: true }); keep(); }
  function markGone(from, out) { added = added.filter(function (a) { return !same(a, { start: from, end: out }); }); gone.push({ start: from, end: out, at: Date.now() }); keep(); }

  // ---------- loading ----------
  function getJson(u) { return fetch(u + (u.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now(), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }); }
  function fetchCal() {
    return getJson('/dashboard/calendar.json').then(function (j) {
      if (!j || !Array.isArray(j.bookings)) throw new Error('bad calendar');
      j.bookings.forEach(function (b) { b.start = String(b.start).slice(0, 10); b.end = String(b.end).slice(0, 10); });
      data = j; loadErr = false; settle();
      if (pk) { pkDraw(); if (mode === 'form') formSum(); }   // a night just sold elsewhere switches off in an open form too
    });
  }
  function load() {
    var jobs = [fetchCal().catch(function () { loadErr = true; })];
    if (!holidays.length) jobs.push(getJson('/dashboard/holidays.json').then(function (h) { holidays = Array.isArray(h) ? h : []; }).catch(function () {}));
    // GitHub allows few of these per hour, so ask at most every 5 minutes
    if (Date.now() - runAsked > 5 * 60000) {
      runAsked = Date.now();
      jobs.push(getJson(RUNS).then(function (j) { var r = j.workflow_runs && j.workflow_runs[0]; if (r) checked = { at: Date.parse(r.updated_at), bad: r.conclusion && r.conclusion !== 'success' }; }).catch(function () {}));
    }
    return Promise.all(jobs).then(function () { paint(); });
  }

  // ---------- the screen ----------
  function curYm() { return x.today().slice(0, 7); }
  function moveYm(n) { var p = ym.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1)); ym = d.toISOString().slice(0, 7); }
  function freeRuns() {
    var t = x.today(), runs = [], run = null;
    for (var i = 0; i < FREE_DAYS; i++) {
      var k = add(t, i);
      if (onNight(k).length) run = null;
      else if (run) run.n++;
      else runs.push(run = { from: k, n: 1 });
    }
    if (run) run.open = true;   // carries on past the days we looked at
    return runs;
  }
  function warnings() {
    var w = [];
    if (loadErr) w.push(data ? L('नया कैलेंडर नहीं खुला — यह पुराना हो सकता है।', 'Couldn\'t refresh. This may be out of date.') : L('कैलेंडर नहीं खुला। इंटरनेट देखें।', 'Couldn\'t load the calendar. Check the internet.'));
    if (!data) return w;
    (data.sources || []).filter(function (s) { return !s.ok; }).forEach(function (s) { w.push(esc(s.name) + L(' का कैलेंडर नहीं आ रहा — उसकी नई बुकिंग शायद न दिखे।', ' isn\'t answering, so its newest bookings may be missing.')); });
    if (checked) {
      var hrs = Math.floor((Date.now() - checked.at) / 36e5);
      if (checked.bad) w.push(L('पिछली जाँच नहीं हो पाई — कैलेंडर पुराना हो सकता है।', 'The last sync failed, so this may be out of date.'));
      else if (hrs >= 1) w.push(L(hrs + ' घंटे से जाँच नहीं हुई — कैलेंडर पुराना हो सकता है।', 'No sync for ' + hrs + ' h, so this may be out of date.'));
    }
    if (x.manager() && data.tokenExpires && diff(x.today(), data.tokenExpires) <= 7) w.push(L('कैलेंडर की GitHub key ' + dm(data.tokenExpires) + ' को खत्म।', 'The calendar\'s GitHub key expires ' + dm(data.tokenExpires) + '.'));
    var t = x.today(), up = list().filter(function (b) { return b.end > t && kindOf(b) !== 'closed'; });
    for (var i = 1; i < up.length; i++) for (var j = 0; j < i; j++) if (up[j].end > up[i].start && up[i].end > up[j].start)
      w.push('⚠️ ' + L('एक ही रात पर दो बुकिंग: ', 'Two bookings on the same night: ') + esc(nameOf(up[j])) + ' + ' + esc(nameOf(up[i])) + ', ' + dm(up[i].start));
    return w;
  }
  // Runs of 3+ days off (weekends and holidays) that touch the month on screen.
  function longWeekends() {
    var runs = [], run = null, end = add(ym + '-01', 45);
    for (var k = add(ym + '-01', -10); k < end; k = add(k, 1)) {
      var wd = D(k).getUTCDay(), hol = holidays.filter(function (z) { return z.date === k; })[0];
      if (wd !== 0 && wd !== 6 && !hol) { run = null; continue; }
      if (run) run.to = k; else runs.push(run = { from: k, to: k, names: [] });
      if (hol) run.names.push(hol.name);
    }
    return runs.filter(function (w) { return diff(w.from, w.to) >= 2 && w.from.slice(0, 7) <= ym && w.to.slice(0, 7) >= ym; });
  }
  function monthHtml() {
    var lws = longWeekends();
    var first = ym + '-01', start = add(first, -D(first).getUTCDay()), t = x.today(), all = list(), h = '';
    for (var w = 0; w < 6; w++) {
      var ws = add(start, w * 7), we = add(ws, 7);
      if (w && ws.slice(0, 7) !== ym) break;
      // bars run from the middle of the check-in day to the middle of the checkout day
      var lanes = [], bars = '';
      all.filter(function (b) { return b.start < we && b.end >= ws; }).forEach(function (b) {
        var from = b.start < ws ? 0 : diff(ws, b.start) + 0.5, to = b.end >= we ? 7 : diff(ws, b.end) + 0.5;
        if (to <= from) return;
        var lane = 0; while (lanes[lane] > from) lane++;
        lanes[lane] = to;
        bars += '<span class="cbar k-' + esc(kindOf(b)) + (b.start < ws ? ' l' : '') + (b.end >= we ? ' r' : '') + (b.end <= t ? ' past' : '') + (b.fresh ? ' fresh' : '') +
          '" style="left:' + (from / 7 * 100).toFixed(3) + '%;width:' + ((to - from) / 7 * 100).toFixed(3) + '%;top:' + (32 + lane * 24) + 'px">' + (to - from >= 0.9 ? esc(nameOf(b)) : '') + '</span>';
      });
      var cells = '';
      for (var i = 0; i < 7; i++) {
        var k = add(ws, i), out = k.slice(0, 7) !== ym, bs = onNight(k), hol = holidays.filter(function (z) { return z.date === k; })[0];
        var free = !bs.length && k >= t, tap = bs.length || (free && x.manager());
        cells += '<button class="cday' + (out ? ' out' : '') + (k === t ? ' today' : '') + (k < t ? ' old' : '') + (free ? ' free' : '') + (lws.some(function (w) { return w.from <= k && k <= w.to; }) ? ' lw' : '') + '" data-day="' + k + '"' + (tap ? '' : ' disabled') +
          ' aria-label="' + dm(k) + ', ' + (bs.length ? esc(bs.map(nameOf).join(', ')) : k >= t ? L('खाली', 'free') : '') + (hol ? ', ' + esc(hol.name) : '') + '"><b>' + D(k).getUTCDate() + '</b>' + (hol ? '<i></i>' : '') + '</button>';
      }
      h += '<div class="cweek" style="height:' + (62 + Math.max(0, lanes.length - 1) * 24) + 'px">' + cells + bars + '</div>';
    }
    return h;
  }
  function rowHtml(b) {
    var t = x.today(), n = diff(t, b.start), when, now = b.start <= t;
    if (b.end === t) when = L('आज जाएंगे', 'Leaves today');
    else if (b.start === t) when = L('आज आएंगे', 'Arrives today');
    else if (now) when = L('अभी यहाँ', 'Here now');
    else when = n === 1 ? L('कल', 'Tomorrow') : L(n + ' दिन में', 'In ' + n + ' days');
    if (now && kindOf(b) === 'closed') when = L('अभी बंद', 'Closed now');
    return '<button class="crow" data-stay="' + b.start + '|' + b.end + '|' + esc(b.source) + '"><span class="cdot k-' + esc(kindOf(b)) + '"></span><span class="cmain"><b>' + esc(nameOf(b)) + '</b> · ' + nightsTxt(diff(b.start, b.end)) +
      '<span class="dates">' + dow(b.start) + ' ' + dm(b.start) + ' → ' + dow(b.end) + ' ' + dm(b.end) + '</span></span><span class="cwhen' + (now ? ' now' : '') + '">' + when + '</span></button>';
  }
  function html() {
    var warn = warnings().map(function (m) { return '<div class="warn" style="margin:0 0 10px">' + m + '</div>'; }).join('');
    warn = formCHtml() + warn;
    // Never draw an empty month when nothing loaded: it would look like every night is free.
    if (!data) return warn + (loadErr ? '<button class="btn ghost" data-cal="reload" style="width:100%">' + B('फिर से खोलें', 'Try again') + '</button>' : '<div class="empty">' + L('कैलेंडर खुल रहा है…', 'Loading the calendar…') + '</div>');
    var t = x.today(), p = ym.split('-'), en = x.en(), h = warn;
    if (x.manager()) h += '<button class="btn" data-cal="new" style="width:100%;margin-bottom:12px">' + B('+ बुकिंग / तारीख बंद करें', '+ Booking or block dates') + '</button>';
    h += '<div class="card ccard"><div class="chead"><button data-cal="prev" aria-label="' + L('पिछला महीना', 'Previous month') + '">‹</button><b>' + (en ? MON_EN : MON_HI)[+p[1] - 1] + ' ' + p[0] + '</b><button data-cal="next" aria-label="' + L('अगला महीना', 'Next month') + '">›</button></div>' +
      '<div class="cdow">' + (en ? DOW_EN : DOW_HI).map(function (d) { return '<span>' + d + '</span>'; }).join('') + '</div><div class="cgrid">' + monthHtml() + '</div>';
    var hol = holidays.filter(function (z) { return z.date.slice(0, 7) === ym; });
    if (hol.length) h += '<div class="meta chol">' + hol.map(function (z) { return '<i></i>' + dm(z.date) + ' ' + esc(z.name) + (z.provisional ? '*' : ''); }).join(' &nbsp; ') + (hol.some(function (z) { return z.provisional; }) ? '<br>* ' + L('तारीख पक्की नहीं', 'date not final') : '') + '</div>';
    var lw = longWeekends();
    if (lw.length) h += '<div class="meta chol">' + lw.map(function (w) { return '<i class="lwk"></i><b>' + L('लंबा वीकेंड', 'Long weekend') + '</b> ' + dm(w.from) + ' – ' + dm(w.to) + ' · ' + (diff(w.from, w.to) + 1) + L(' दिन', ' days'); }).join('<br>') + '</div>';
    if (ym !== curYm()) h += '<div class="row"><button class="btn ghost small" data-cal="today" style="flex:1">' + L('इस महीने पर जाएं', 'Back to this month') + '</button></div>';
    h += '</div>';

    var runs = freeRuns();
    h += '<h2>' + L('खाली रातें — अगले ' + FREE_DAYS + ' दिन', 'FREE NIGHTS, NEXT ' + FREE_DAYS + ' DAYS') + '</h2><div class="card cfree">' + (runs.length ? runs.map(function (r) {
      return '<button data-day="' + r.from + '"' + (x.manager() ? '' : ' disabled') + '><b>' + dow(r.from) + ' ' + dm(r.from) + (r.open ? L(' से आगे', ' onwards') : r.n > 1 ? ' – ' + dm(add(r.from, r.n - 1)) : '') + '</b><span>' + (r.open ? '' : nightsTxt(r.n)) + '</span></button>';
    }).join('') : '<div class="meta" style="margin:0">' + L('सब भरा है 🎉', 'All booked 🎉') + '</div>') + '</div>';

    var up = list().filter(function (b) { return b.end >= t; });
    h += '<h2>' + L('आने वाली बुकिंग', 'UPCOMING BOOKINGS') + '</h2><div class="card" style="padding:4px 14px">' + (up.length ? up.map(rowHtml).join('') : '<div class="empty">' + L('कोई बुकिंग नहीं', 'No bookings') + '</div>') + '</div>';
    if (checked) h += '<div class="meta" style="text-align:center">' + L('आखिरी जाँच ', 'Last checked ') + x.clock(checked.at) + '</div>';
    return h;
  }
  function paint() {
    if (!x.open()) return;   // drawn again when the tab is opened
    if (!ym) ym = curYm();
    var h = html();
    if (h === painted) return;   // nothing changed: leave the screen (and any tap in progress) alone
    painted = h; $('#tab-cal').innerHTML = h;
  }
  $('#tab-cal').addEventListener('click', function (e) {
    var b;
    if ((b = e.target.closest('[data-cal]'))) {
      var a = b.getAttribute('data-cal');
      if (a === 'new') return openForm('');
      if (a === 'fcpin') return withPin(function () { close(); painted = ''; paint(); loadFormC(true); });
      if (a === 'fcagain') { b.disabled = true; painted = ''; return loadFormC(true); }
      if (a === 'reload') { b.disabled = true; painted = ''; return load(); }
      if (a === 'prev') moveYm(-1); if (a === 'next') moveYm(1); if (a === 'today') ym = curYm();
      return paint();
    }
    if ((b = e.target.closest('[data-day]'))) {
      var k = b.getAttribute('data-day'), on = onNight(k)[0];
      return on ? openStay(on) : x.manager() ? openForm(k) : undefined;
    }
    if ((b = e.target.closest('[data-fc]'))) { var due = fcDue()[+b.getAttribute('data-fc')]; return due && openFiled(due); }
    if ((b = e.target.closest('[data-stay]'))) {
      var q = b.getAttribute('data-stay').split('|');
      var s = list().filter(function (z) { return z.start === q[0] && z.end === q[1] && z.source === q[2]; })[0];
      if (s) openStay(s);
    }
  });

  // ---------- the sheet ----------
  // Its own sheet, not the order editor's: a new order arriving must never wipe a half-typed booking.
  var sheet = $('#cal-sheet'), panel = $('#cal-panel'), mode = null, busy = false;
  function show(m, h) { mode = m; if (m !== 'form' && m !== 'manage') pk = null; panel.innerHTML = h; sheet.hidden = !x.open(); panel.scrollTop = 0; }
  function close() { mode = null; mg = null; pk = null; last = null; unsaved = false; sheet.hidden = true; panel.innerHTML = ''; }
  function closeBtn() { return '<div class="row"><button class="btn ghost" data-x="close" style="flex:1">' + L('बंद', 'Close') + '</button></div>'; }
  function sub(b) { return '<div class="meta" style="margin:0 0 6px;font-size:16px">' + dow(b.start) + ' ' + dm(b.start) + ' → ' + dow(b.end) + ' ' + dm(b.end) + ' · ' + nightsTxt(diff(b.start, b.end)) + '</div>'; }

  function openStay(b) {
    var k = kindOf(b), can = own(b) && x.manager();
    var h = '<h3><span class="cdot k-' + esc(k) + '"></span> ' + esc(nameOf(b)) + '</h3>' + sub(b) + (b.ref ? '<div class="meta">' + esc(b.ref) + '</div>' : '') +
      (k === 'closed' ? '' : '<div class="meta">' + L('आना: दोपहर 12 बजे · जाना: सुबह 10 बजे', 'Check-in 12 noon · checkout 10 am') + '</div>');
    // A change saved a moment ago can be managed straight away: the helper reads the saved list, not the synced calendar.
    if (b.fresh) h += '<div class="tip">' + L('अभी सेव हुआ है। बाकी कैलेंडर कुछ मिनट में बदलेंगे।', 'Just saved. The other calendars catch up in a few minutes.') + '</div>';
    if (can) h += '<div class="row"><button class="btn" data-x="manage">' + B('बदलें / रद्द करें', 'Change or cancel') + '</button></div>';
    else if (!own(b) && x.manager()) h += '<div class="meta">' + L('इसे बदलना हो तो ' + esc(nameOf(b)) + ' पर जाकर बदलें।', 'To change this one, use ' + esc(nameOf(b)) + ' itself.') + '</div>';
    show('stay', h + closeBtn());
    mg = { b: b };
  }

  // ---------- booking helper calls ----------
  var KEY = 'hon_pin';
  function pin() { try { return localStorage.getItem(KEY) || sessionStorage.getItem(KEY); } catch (e) { return null; } }
  function forget() { try { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); } catch (e) {} }
  function helper(path, body, code) {
    var used = code || pin() || '', ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 75000);
    return fetch(HELPER + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pin': used }, body: JSON.stringify(body || {}), signal: ctl.signal })
      .catch(function () { clearTimeout(timer); throw { status: 0, message: L('इंटरनेट नहीं — फिर से कोशिश करें', 'No connection. Check the internet and try again.') }; })
      .then(function (r) {
        clearTimeout(timer);
        return (r.status === 204 ? Promise.resolve({}) : r.json().catch(function () { return {}; })).then(function (j) {
          if (r.status === 401 && used && pin() === used) forget();
          if (!r.ok) throw { status: r.status, message: r.status === 401 ? L('गलत PIN', 'Wrong PIN') : j.error || L('गड़बड़ हुई — फिर से कोशिश करें', 'Something went wrong. Try again.') };
          return j;
        });
      });
  }
  // Runs `then` once this phone holds the booking PIN; asks for it the first time.
  var afterPin = null;
  function withPin(then) {
    if (pin()) return then();
    afterPin = then;
    show('pin', '<h3>' + B('बुकिंग का PIN', 'Booking PIN') + '</h3><div class="meta">' + L('बुकिंग में मेहमान की जानकारी होती है, इसलिए अलग PIN है (पुराने डैशबोर्ड वाला)। इस फ़ोन पर बस एक बार डालना है।', 'Bookings hold guest details, so they have their own PIN (the old dashboard one), not the app\'s. You only type it once on this phone.') + '</div>' +
      '<input class="inp pin" id="c-pin" type="password" autocomplete="off" style="margin-top:12px" aria-label="' + L('बुकिंग का PIN', 'Booking PIN') + '"><div class="err" id="c-msg" role="alert"></div>' +
      '<div class="row"><button class="btn" data-x="pin">' + B('आगे', 'Continue') + '</button><button class="btn ghost" data-x="close">' + L('बंद', 'Close') + '</button></div>');
    $('#c-pin').focus();
  }
  function savePin() {
    var v = $('#c-pin').value.trim(), btn = $('[data-x=pin]', panel);
    if (!v || btn.disabled) return;
    btn.disabled = true; $('#c-msg').textContent = L('देख रहे हैं…', 'Checking…');
    var ep = epoch;
    helper('/check', {}, v).then(function () {
      if (ep !== epoch) return;
      try { localStorage.setItem(KEY, v); } catch (e) {}
      if (mode !== 'pin') return;
      var f = afterPin; afterPin = null; f();
    }).catch(function (e) { if (mode === 'pin') { btn.disabled = false; $('#c-msg').textContent = e.message; } });
  }

  // ---------- Form C (foreign guests, due within 24 hours of arrival) ----------
  // Names come from the private Guest Records sheet, so only Ajay and the HON phone see this, with the booking PIN.
  var fc = { stays: null, at: 0, err: '', busy: false };
  function fcDue() {
    var out = [];
    (fc.stays || []).forEach(function (s) { (s.people || []).forEach(function (p) { if (!p.filed) out.push({ ref: s.ref, checkIn: s.checkIn, name: p.name }); }); });
    return out;
  }
  function loadFormC(force) {
    if (!x.manager() || !pin()) { fc.stays = null; badge(); return Promise.resolve(); }
    if (fc.busy || (!force && Date.now() - fc.at < 5 * 60000)) return Promise.resolve();
    var ep = epoch; fc.busy = true;
    return helper('/formc', { action: 'list' }).then(function (r) { if (ep !== epoch) return; fc.stays = r.stays || []; fc.err = ''; fc.at = Date.now(); })
      .catch(function (e) { if (ep !== epoch) return; fc.err = e.status === 401 ? '' : e.message; fc.at = Date.now(); })
      .then(function () { if (ep !== epoch) return; fc.busy = false; badge(); paint(); });
  }
  function badge() { var t = x.today(), n = fcDue().filter(function (p) { return !p.checkIn || p.checkIn <= t; }).length; $('#cal-badge').innerHTML = n ? '<span class="badge">' + n + '</span>' : ''; }
  function fcWhen(k) {
    if (!k) return '';
    var hrs = (x.now() - Date.parse(k + 'T12:00:00+05:30')) / 36e5;   // check-in is 12 noon
    return hrs >= 24 ? '<span class="late">' + L('समय निकल गया', 'Overdue') + '</span>' : hrs >= 20 ? '<span class="late">' + L('अभी भरें', 'Due now') + '</span>'
      : hrs < 0 ? L(dm(k) + ' को आएंगे', 'Arrives ' + dm(k)) : L(dm(k) + ' को आए · 24 घंटे में', 'Arrived ' + dm(k) + ' · due in 24 h');
  }
  function formCHtml() {
    if (!x.manager()) return '';
    if (!pin()) return '<button class="btn ghost small" data-cal="fcpin" style="width:100%;margin-bottom:12px">🛂 ' + L('Form C देखने के लिए PIN डालें', 'Enter the PIN to see Form C') + '</button>';
    var due = fcDue(), h = '';
    if (fc.err) h += '<div class="warn" style="margin:0 0 10px">' + L('Form C की लिस्ट नहीं खुली: ', 'Couldn\'t load the Form C list: ') + esc(fc.err) + ' <button class="btn ghost small" data-cal="fcagain">' + L('फिर से', 'Try again') + '</button></div>';
    if (due.length) h += '<div class="card"><b>🛂 ' + L('Form C बाकी', 'Form C due') + '</b><div class="meta" style="margin-top:2px">' + L('आने के 24 घंटे में indianfrro.gov.in पर भरें, फिर “भर दिया” दबाएं।', 'File on indianfrro.gov.in within 24 hours of arrival, then tap Filed.') + '</div>' +
      due.map(function (p, i) { return '<div class="mi"><div class="n"><b>' + esc(p.name) + '</b><div class="meta" style="margin:0">' + fcWhen(p.checkIn) + '</div></div><button class="btn small" style="flex:0 0 auto" data-fc="' + i + '">' + L('भर दिया', 'Filed') + '</button></div>'; }).join('') + '</div>';
    return h;
  }
  var fcNow = null;
  function openFiled(p) {
    fcNow = p;
    show('formc', '<h3>🛂 Form C · ' + esc(p.name) + '</h3><div class="meta">' + esc(p.ref) + '</div>' + fld('f-no', L('एप्लिकेशन नंबर (ज़रूरी नहीं)', 'Application number (optional)'), 'maxlength="40" autocomplete="off"') +
      '<div class="err" id="c-msg" role="alert"></div><div class="row"><button class="btn ok" data-x="filed">' + B('भर दिया, सेव करें', 'Filed, save') + '</button><button class="btn ghost" data-x="close">' + L('बंद', 'Close') + '</button></div>');
  }
  function saveFiled() {
    var p = fcNow, ep = epoch, msg = $('#c-msg');
    lock(true); msg.textContent = L('सेव हो रहा है…', 'Saving…');
    helper('/formc', { action: 'mark', ref: p.ref, name: p.name, appNo: v('f-no') }).then(function () {
      if (ep !== epoch) return;
      lock(false);
      (fc.stays || []).forEach(function (s) { if (s.ref === p.ref) s.people.forEach(function (q) { if (q.name === p.name) q.filed = true; }); });
      close(); badge(); paint(); say(L('✓ Form C सेव', '✓ Form C saved'));
    }).catch(function (e) { if (ep !== epoch) return; lock(false); if (e.status === 401) return needPin(msg); msg.textContent = e.message; });
  }

  // ---------- choosing dates ----------
  // Our own month instead of the phone's date box, which can't switch off nights that are already taken.
  // The chosen dates sit in two hidden inputs, so the forms read them like any other field.
  var pk = null;   // { a, b: ids of the check-in and check-out inputs; step: 'in', 'out' or ''; ym; min; skip: the block being moved; locked }
  function pickHtml(a, b, from, out) {
    return '<div class="two"><div><label class="f" for="pk-in">' + L('आना', 'Check-in') + '</label><button type="button" class="inp cpick" id="pk-in" data-pk="in"></button></div>' +
      '<div><label class="f" for="pk-out">' + L('जाना', 'Check-out') + '</label><button type="button" class="inp cpick" id="pk-out" data-pk="out"></button></div></div>' +
      '<input type="hidden" id="' + a + '" value="' + esc(from || '') + '"><input type="hidden" id="' + b + '" value="' + esc(out || '') + '"><div id="c-grid"></div>';
  }
  function pkSkip() { return pk.skip || tried; }
  // Check-in: that night must be free. Check-out: every night up to it must be free, so the day the next guest arrives is fine.
  function pkCan(k) {
    if (pk.step === 'in') return k >= pk.min && !clash(k, add(k, 1), pkSkip());
    var i = v(pk.a); return !!i && k > i && k > x.today() && !clash(i, k, pkSkip());
  }
  function pkDraw() {
    var box = pk && $('#c-grid', panel); if (!box) return;
    var i = v(pk.a), o = v(pk.b), sel = { 'in': i, out: o };
    ['in', 'out'].forEach(function (z) {
      var t = $('#pk-' + z, panel), off = pk.locked || (z === 'out' && !i);
      t.textContent = sel[z] ? dow(sel[z]) + ' ' + dm(sel[z]) : L('तारीख चुनें', 'Choose');
      t.setAttribute('aria-expanded', pk.step === z ? 'true' : 'false');
      t.disabled = off; if (off) t.setAttribute('data-off', ''); else t.removeAttribute('data-off');
    });
    if (!pk.step || pk.locked) { box.innerHTML = ''; return; }
    var p = pk.ym.split('-'), first = pk.ym + '-01', start = add(first, -D(first).getUTCDay()), h = '';
    for (var n = 0; n < 42; n++) {
      var k = add(start, n);
      if (n % 7 === 0 && n && k.slice(0, 7) > pk.ym) break;
      if (k.slice(0, 7) !== pk.ym) { h += '<span></span>'; continue; }
      var can = pkCan(k), took = k >= x.today() && !!clash(k, add(k, 1), pkSkip());
      var cls = k === i || k === o ? ' end' : i && o && k > i && k < o ? ' mid' : '';
      h += '<button type="button" class="pday' + cls + (took && !can ? ' took' : '') + '" data-pd="' + k + '"' + (can ? '' : ' disabled data-off') +
        ' aria-label="' + dm(k) + (took ? ', ' + L('बुक है', 'booked') : '') + (k === i ? ', ' + L('आना', 'check-in') : k === o ? ', ' + L('जाना', 'check-out') : '') + '">' + D(k).getUTCDate() + '</button>';
    }
    var back = pk.ym > pk.min.slice(0, 7);
    box.innerHTML = '<div class="card ccard pcard"><div class="chead"><button type="button" data-pm="-1" aria-label="' + L('पिछला महीना', 'Previous month') + '"' + (back ? '' : ' disabled data-off') + '>‹</button><b>' + (x.en() ? MON_EN : MON_HI)[+p[1] - 1] + ' ' + p[0] +
      '</b><button type="button" data-pm="1" aria-label="' + L('अगला महीना', 'Next month') + '">›</button></div><div class="meta" style="text-align:center;margin:0 0 4px">' +
      (pk.step === 'in' ? L('आने की तारीख चुनें', 'Choose the check-in date') : L('जाने की तारीख चुनें', 'Choose the check-out date')) + '</div><div class="cdow">' + (x.en() ? DOW_EN : DOW_HI).map(function (d) { return '<span>' + d + '</span>'; }).join('') +
      '</div><div class="pgrid">' + h + '</div><div class="meta" style="margin:6px 6px 0"><s>15</s> ' + L('= पहले से बुक या बंद', '= already booked or closed') + '</div></div>';
  }
  function pkTap(b) {
    if (b.hasAttribute('data-pk')) {
      var z = b.getAttribute('data-pk'); pk.step = pk.step === z ? '' : z;
      pk.ym = (v(z === 'in' ? pk.a : pk.b) || v(pk.a) || pk.min).slice(0, 7);
    } else if (b.hasAttribute('data-pm')) {
      var q = pk.ym.split('-'); pk.ym = new Date(Date.UTC(+q[0], +q[1] - 1 + +b.getAttribute('data-pm'), 1)).toISOString().slice(0, 7);
    } else {
      var k = b.getAttribute('data-pd'), o = v(pk.b);
      if (!pkCan(k)) return pkDraw();      // taken while the month was on screen
      if (pk.step === 'in') {
        $('#' + pk.a, panel).value = k;
        // keep the check-out if it still works, else one night
        if (!(o > k && o > x.today() && !clash(k, o, pkSkip()))) $('#' + pk.b, panel).value = add(k, 1);
        pk.step = 'out'; pk.ym = v(pk.b).slice(0, 7) === add(k, 1).slice(0, 7) ? k.slice(0, 7) : v(pk.b).slice(0, 7);
      } else { $('#' + pk.b, panel).value = k; pk.step = ''; }
      $('#c-msg', panel).textContent = '';
      if (mode === 'form') formSum();
      if (mode === 'manage' && mg) { mg.newIn = v(pk.a); mg.newOut = v(pk.b); mg.msg = ''; if (mg.confirm) { mg.confirm = false; $('[data-x=mgo]', panel).textContent = L('नई तारीख सेव करें', 'Save new dates'); } }
    }
    pkDraw();
  }

  // ---------- new booking / block dates ----------
  var last = null;       // the booking being sent, kept in memory only, for "Try again" and "Edit details"
  var unsaved = false;   // the dates are blocked but the guest is not in the sheet yet
  var editing = false;   // correcting a guest whose dates are already blocked
  var tried = null;      // dates whose block may or may not have been saved (the reply never came)
  function fld(id, label, attrs) { return '<div><label class="f" for="' + id + '">' + label + '</label><input class="inp" id="' + id + '" ' + (attrs || '') + '></div>'; }
  function openForm(day) { withPin(function () { drawForm(day); }); }
  function drawForm(day, g) {
    var t = x.today();
    tried = null; editing = !!g;
    show('form', '<h3>' + B('नई बुकिंग', 'New booking') + '</h3>' +
      '<div class="seg" id="c-kind"><button data-kind="direct" aria-pressed="true">' + L('डायरेक्ट बुकिंग', 'Direct booking') + '</button><button data-kind="closed" aria-pressed="false">' + L('तारीख बंद', 'Closed') + '</button></div>' +
      pickHtml('c-in', 'c-out', day, day ? add(day, 1) : '') +
      '<div id="c-guest"><div class="meta">' + L('नाम खाली छोड़ें तो सिर्फ़ तारीख बंद होगी।', 'Leave the name empty to only block the dates.') + '</div>' +
      fld('c-name', L('मेहमान का नाम', 'Guest name'), 'maxlength="120" autocomplete="off"') +
      '<div class="two">' + fld('c-phone', 'WhatsApp', 'type="tel" maxlength="40" autocomplete="off"') + fld('c-email', L('ईमेल', 'Email'), 'type="email" maxlength="200" autocomplete="off" autocapitalize="off"') + '</div>' +
      '<div class="two">' + fld('c-adults', L('बड़े', 'Adults'), 'type="number" inputmode="numeric" min="1" max="10" value="2"') + fld('c-children', L('बच्चे', 'Children'), 'type="number" inputmode="numeric" min="0" max="10" value="0"') + fld('c-arrival', L('समय', 'Arrival'), 'maxlength="20" placeholder="2 pm"') + '</div>' +
      '<div class="two">' + fld('c-tariff', L('एक रात ₹', 'Per night ₹'), 'inputmode="numeric"') + fld('c-total', L('या कुल ₹', 'Or total ₹'), 'inputmode="numeric"') + fld('c-adv', L('एडवांस ₹', 'Advance ₹'), 'inputmode="numeric" placeholder="0"') + '</div>' +
      fld('c-ref', L('UPI / पेमेंट नंबर', 'UPI / payment ref'), 'maxlength="100" autocomplete="off"') +
      fld('c-note', L('नोट (सिर्फ़ हमारे लिए)', 'Private note'), 'maxlength="1000" autocomplete="off"') +
      '<label class="ccheck"><input type="checkbox" id="c-send" checked> ' + L('मेहमान को वाउचर ईमेल करें', 'Email the voucher to the guest') + '</label></div>' +
      '<div class="meta" id="c-sum" style="font-size:16px"></div><div class="err" id="c-msg" role="alert"></div>' +
      '<div class="row"><button class="btn" data-x="save" id="c-save"></button><button class="btn ghost" data-x="close">' + L('बंद', 'Close') + '</button></div>');
    if (g) {
      var put = { 'c-in': g.checkIn, 'c-out': g.checkOut, 'c-name': g.name, 'c-phone': g.phone, 'c-email': g.email, 'c-adults': g.adults, 'c-children': g.children, 'c-arrival': g.arrival, 'c-tariff': g.tariff, 'c-total': g.roomTotal, 'c-adv': g.advance, 'c-ref': g.paymentRef, 'c-note': g.note };
      Object.keys(put).forEach(function (id) { $('#' + id).value = put[id]; });
      $('#c-send').checked = g.send; $('#c-kind').hidden = true;
      $('#c-guest .meta').textContent = L('तारीख पहले ही बंद है। मेहमान की जानकारी ठीक करके सेव करें।', 'The dates are already blocked. Correct the guest details and save.');
    }
    var open = day || t; for (var n = 0; !day && n < 365 && clash(open, add(open, 1)); n++) open = add(open, 1);   // start on the month of the first free night
    pk = { a: 'c-in', b: 'c-out', step: g ? '' : day ? 'out' : 'in', ym: (clash(open, add(open, 1)) ? t : open).slice(0, 7), min: t, locked: !!g };
    pkDraw(); formSum();
  }
  function v(id) { var e = $('#' + id); return e ? e.value.trim() : ''; }
  function amt(id) { var s = v(id).replace(/[₹,\s]/g, ''); return s === '' ? null : /^\d+$/.test(s) ? Number(s) : NaN; }
  function kind() { return $('#c-kind [aria-pressed=true]').getAttribute('data-kind'); }
  function room() { var n = v('c-in') && v('c-out') > v('c-in') ? diff(v('c-in'), v('c-out')) : 0, tot = amt('c-total'), tar = amt('c-tariff'); return tot !== null ? tot : tar !== null && n ? tar * n : null; }
  function formSum() {
    var direct = kind() === 'direct', guest = direct && v('c-name'), from = v('c-in'), out = v('c-out'), s = '';
    $('#c-guest').hidden = !direct;
    $('#c-save').innerHTML = guest ? B('बुक करें और वाउचर बनाएं', 'Book and make voucher') : B('ये रातें बंद करें', 'Block these nights');
    if (from && out > from) {
      s = nightsTxt(diff(from, out));
      var c = !editing && clash(from, out, tried);
      if (c) s = '<span style="color:var(--red);font-weight:600">' + clashTxt(c) + '</span>';
      else if (direct) {
        var r = room(), a = amt('c-adv') || 0;
        if (r !== null && !isNaN(r) && !isNaN(a)) s += ' · ' + L('कुल ', 'Total ') + rs(r) + ' · ' + (r - a > 0 ? L('बाकी ', 'Due on arrival ') + rs(r - a) : r === a ? L('पूरा पेमेंट', 'Paid in full') : '');
      }
    }
    $('#c-sum').innerHTML = s;
  }
  function clashTxt(c) { return L('इन तारीखों पर पहले से है: ', 'Already taken: ') + esc(nameOf(c)) + ', ' + dm(c.start) + ' – ' + dm(c.end); }
  function formProblem() {
    var from = v('c-in'), out = v('c-out');
    if (!from || !out || out <= from) return L('जाने की तारीख आने के बाद की होनी चाहिए', 'Check-out must be after check-in.');
    if (editing && !v('c-name')) return L('मेहमान का नाम डालें', 'Enter the guest\'s name.');
    if (!editing && from < x.today()) return L('यह तारीख निकल चुकी है', 'That date has already passed.');
    if (kind() !== 'direct' || !v('c-name')) return '';
    var tar = amt('c-tariff'), tot = amt('c-total'), a = amt('c-adv'), em = v('c-email');
    if ([tar, tot, a].some(function (n) { return n !== null && isNaN(n); })) return L('राशि में सिर्फ़ अंक डालें, जैसे 3500', 'Amounts: digits only, e.g. 3500.');
    if (tar === null && tot === null) return L('एक रात का रेट या कुल राशि डालें', 'Enter the per-night rate or the total. The voucher needs it.');
    if ((a || 0) > room()) return L('एडवांस कुल से ज़्यादा है', 'The advance is more than the total.');
    if (!v('c-phone') && !em) return L('WhatsApp नंबर या ईमेल डालें', 'Add a WhatsApp number or an email.');
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return L('ईमेल गलत लग रहा है', 'That email doesn\'t look right.');
    return '';
  }
  function saveForm() {
    if (busy) return;
    var msg = $('#c-msg'), bad = formProblem();
    if (bad) { msg.textContent = bad; return; }
    var from = v('c-in'), out = v('c-out'), k = kind(), n = function (id) { var a = amt(id); return a === null ? '' : a; };
    var guest = k === 'direct' && v('c-name') ? {
      name: v('c-name'), phone: v('c-phone'), email: v('c-email'), adults: Number(v('c-adults')) || 1, children: Number(v('c-children')) || 0, arrival: v('c-arrival'),
      tariff: n('c-tariff'), roomTotal: n('c-total'), advance: n('c-adv'), paymentRef: v('c-ref'), note: v('c-note'), send: $('#c-send').checked, checkIn: from, checkOut: out,
    } : null;
    if (editing) { last = guest; return sendBooking(); }
    var ep = epoch, code = pin();
    lock(true); msg.textContent = L('कैलेंडर देख रहे हैं…', 'Checking the calendar…');
    // Look at the newest calendar first, so a booking that came in a minute ago is not double-booked.
    fetchCal().catch(function () { throw { message: L('कैलेंडर नहीं खुला, इसलिए सेव नहीं किया। फिर से कोशिश करें।', 'Couldn\'t check the calendar, so nothing was saved. Try again.') }; }).then(function () {
      var c = clash(from, out, tried);
      if (c) throw { message: L('इन तारीखों पर पहले से है: ', 'Already taken: ') + nameOf(c) + ', ' + dm(c.start) + ' – ' + dm(c.end) };
      msg.textContent = L('सेव हो रहा है…', 'Saving…');
      if (ep !== epoch) throw { stale: true };
      // The nights close first, on their own: a failed voucher must never leave them open.
      return helper('/block', { from: from, to: add(out, -1), kind: k }, code).catch(function (e) {
        if (!e.status || e.status >= 500) tried = { start: from, end: out };   // it may have been saved: let a second try through
        throw e;
      });
    }).then(function (r) {
      // Someone else blocked exactly these dates moments ago and the calendar doesn't show it yet.
      if (r.already && !(tried && same(tried, { start: from, end: out }))) throw { message: L('ये तारीखें किसी ने अभी-अभी बंद की हैं।', 'Someone has just blocked these same dates.') };
      markAdded(from, out, k);
      // Signed out meanwhile: still record the guest, or the nights would be blocked with nobody's name on them.
      if (ep !== epoch) return guest && helper('/booking', guest, code);
      lock(false); ym = from.slice(0, 7); paint(); later();
      if (guest) { last = guest; return sendBooking(); }
      close(); say(L('✓ तारीख बंद हो गई', '✓ Dates blocked'));
    }).catch(function (e) {
      if (ep !== epoch) return;
      lock(false);
      if (e.status === 401) return needPin(msg);
      msg.textContent = e.message || L('गड़बड़ हुई', 'Something went wrong.');
    });
  }
  // The PIN was changed: keep what is typed and ask for the new one in place.
  function needPin(msg) {
    msg.innerHTML = L('बुकिंग का PIN बदल गया है। नया डालें और फिर से सेव दबाएं:', 'The booking PIN has changed. Type the new one, then save again:') + '<input class="inp pin" id="c-repin" type="password" autocomplete="off" style="margin-top:8px" aria-label="PIN">';
    $('#c-repin').oninput = function () { var p = this.value.trim(); if (p) try { localStorage.setItem(KEY, p); } catch (e) {} };
  }
  function lock(on) { busy = on; Array.prototype.forEach.call(panel.querySelectorAll('button'), function (b) { b.disabled = on || b.hasAttribute('data-off'); }); }

  function sendBooking() {
    var g = last;
    busy = true; unsaved = true;
    show('result', '<h3>' + L('तारीख बंद हो गई ✓', 'Dates blocked ✓') + '</h3><div class="tip">' + L('वाउचर बन रहा है, करीब 15 सेकंड…', 'Making the voucher, about 15 seconds…') + '</div>');
    return helper('/booking', g).then(function (r) { if (last !== g) return; busy = false; unsaved = false; result(r, g); }).catch(function (e) {
      if (last !== g) return;
      busy = false;
      show('result', '<h3>' + L('तारीख बंद है, वाउचर नहीं बना', 'Dates blocked, voucher not made') + '</h3><div class="warn">' + esc(e.message) + '</div>' +
        (e.status === 401 ? '<div class="err" id="c-msg"></div>' : '') + '<div class="row"><button class="btn" data-x="retry">' + B('फिर से', 'Try again') + '</button><button class="btn ghost" data-x="edit" style="flex:1">' + B('जानकारी बदलें', 'Edit details') + '</button></div><div class="row"><button class="btn ghost" data-x="close" style="flex:1">' + L('बंद', 'Close') + '</button></div>');
      if (e.status === 401) needPin($('#c-msg'));
    });
  }
  function link(u, label, cls) { return /^https:\/\//.test(u || '') ? '<div class="row"><a class="btn ' + (cls || 'ghost') + '" target="_blank" rel="noopener" href="' + esc(u) + '" style="flex:1;text-align:center;text-decoration:none">' + label + '</a></div>' : ''; }
  function result(r, g) {
    var total = g.roomTotal !== '' ? g.roomTotal : g.tariff * diff(g.checkIn, g.checkOut), due = Math.max(0, total - (g.advance || 0));
    var bad = r.voucher === 'pdf_failed' || r.voucher === 'email_failed';
    var text = r.voucher === 'emailed' ? L('वाउचर ईमेल हो गया। WhatsApp भी भेज दें।', 'The voucher has been emailed. Send the WhatsApp too.')
      : r.voucher === 'made' ? L('वाउचर तैयार है। WhatsApp पर भेजें।', 'The voucher is ready. Send it on WhatsApp.')
      : r.voucher === 'email_failed' ? L('ईमेल नहीं गया। WhatsApp पर भेजें।', 'The email didn\'t go. Send it on WhatsApp.')
      : r.voucher === 'pdf_failed' ? L('बुकिंग सेव है, पर वाउचर नहीं बना।', 'The booking is saved, but the voucher wasn\'t made.') : L('सेव हो गया।', 'Saved.');
    show('result', '<h3>✓ ' + esc(r.ref) + '</h3><div class="meta" style="font-size:16px">' + esc(g.name) + ' · ' + dm(g.checkIn) + ' – ' + dm(g.checkOut) + '</div><div class="' + (bad ? 'warn' : 'tip') + '">' + text +
      (r.duplicate ? ' ' + L('(यह बुकिंग पहले से थी, दोबारा नहीं बनी)', '(This booking already existed; nothing was duplicated.)') : '') + '</div>' +
      (r.voucherUrl ? link(r.whatsappUrl, B('WhatsApp पर वाउचर भेजें', 'WhatsApp the voucher'), 'ok') + link(r.voucherUrl, B('वाउचर देखें', 'Open voucher')) : '') +
      (r.voucher === 'pdf_failed' ? '<div class="row"><button class="btn" data-x="retry">' + B('वाउचर फिर से बनाएं', 'Try the voucher again') + '</button></div>' : '') +
      (due > 0 && x.upi() ? '<div class="row"><button class="btn ghost" data-x="qr" data-due="' + due + '" data-ref="' + esc(r.ref) + '" style="flex:1">📲 ' + L('QR दिखाएं · ', 'Show QR · ') + rs(due) + '</button></div>' : '') + closeBtn());
  }

  // ---------- manage our own blocks: move, cancel, no-show, reopen ----------
  var mg = null;
  function openManage(b) { withPin(function () {
    var m = mg = { b: b, loading: true }; paintMg();
    helper('/manage', { action: 'info', from: b.start, to: add(b.end, -1) }).then(function (r) { m.bk = r.found ? r.booking : null; m.loading = false; if (mg === m) paintMg(); })
      .catch(function (e) {
        if (mg !== m) return;
        if (e.status === 401) return openManage(b);   // the PIN changed: ask again
        m.loading = false; m.failed = true; m.msg = e.message; paintMg();
      });
  }); }
  function paintMg() {
    var m = mg, b = m.b, bk = m.bk, h = '<h3>' + esc(nameOf(b)) + '</h3>' + sub(b);
    if (m.loading) return show('manage', h + '<div class="tip">' + L('बुकिंग देख रहे हैं…', 'Looking up the booking…') + '</div>' + closeBtn());
    if (m.done) return show('manage', h + '<div class="tip">✓ ' + esc(m.msg) + '</div>' + closeBtn());
    // The sheet didn't answer, so we don't know whether a guest is on these dates: don't offer changes that would leave it behind.
    if (m.failed) return show('manage', h + '<div class="warn">' + L('बुकिंग शीट नहीं खुली: ', 'Couldn\'t read the booking sheet: ') + esc(m.msg) + '</div><div class="row"><button class="btn" data-x="manage">' + B('फिर से', 'Try again') + '</button></div>' + closeBtn());
    h += bk ? '<div class="tip"><b>' + esc(bk.name) + '</b> · ' + esc(bk.ref) + '<div class="meta">' + L('एडवांस ', 'Advance ') + rs(bk.advance) + (bk.roomTotal ? ' / ' + rs(bk.roomTotal) : '') + (bk.balance ? ' · ' + L('बाकी ', 'due ') + rs(bk.balance) : '') + '</div></div>'
      : '<div class="tip">' + L('इन तारीखों पर मेहमान की जानकारी नहीं है, सिर्फ़ तारीख बंद है।', 'No guest details on these dates; they\'re only blocked.') + '</div>';
    var opt = function (id, t) { return '<button data-mode="' + id + '" aria-pressed="' + (m.mode === id) + '">' + t + '</button>'; };
    h += '<div class="seg" style="flex-wrap:wrap;margin-top:12px">' + opt('dates', L('तारीख बदलें', 'Change dates')) + (bk ? opt('Cancelled', L('रद्द', 'Cancel')) + opt('No-show', L('नहीं आए', 'No-show')) : opt('reopen', L('तारीख खोलें', 'Reopen dates'))) + '</div>';
    var go = '';
    if (m.mode === 'dates') {
      h += pickHtml('m-in', 'm-out', m.newIn || b.start, m.newOut || b.end) +
        '<div class="meta">' + (bk ? L('रातें और बाकी पैसे नई तारीख से बदलेंगे। मेहमान को ईमेल नहीं जाएगा।', 'Nights, total and balance follow the new dates. The guest isn\'t emailed.') : L('हर कैलेंडर पर तारीख बदलेगी।', 'Moves the block on every calendar.')) + '</div>';
      go = L('नई तारीख सेव करें', 'Save new dates');
    } else if (m.mode === 'Cancelled' || m.mode === 'No-show') {
      h += fld('m-kept', L('कितने पैसे रखे ₹', 'Amount kept ₹'), 'inputmode="numeric" value="' + esc(m.kept !== undefined ? m.kept : m.mode === 'No-show' ? bk.advance || 0 : 0) + '"') +
        '<div class="meta">' + L('तारीख सब जगह खुल जाएगी। रखे हुए पैसे Income में जुड़ेंगे।', 'Reopens the nights everywhere. Any amount kept is added to the Income sheet.') + '</div>';
      go = m.mode === 'No-show' ? L('नहीं आए, सेव करें', 'Mark as no-show') : L('बुकिंग रद्द करें', 'Cancel this booking');
    } else if (m.mode === 'reopen') { h += '<div class="meta">' + L('ये रातें हर कैलेंडर पर बुकिंग के लिए खुल जाएंगी।', 'These nights can be booked again on every calendar.') + '</div>'; go = L('तारीख खोलें', 'Reopen dates'); }
    h += '<div class="err" id="c-msg" role="alert">' + esc(m.msg || '') + '</div>';
    if (go) h += '<div class="row"><button class="btn go" data-x="mgo"' + (m.busy ? ' disabled' : '') + '>' + (m.busy ? L('सेव हो रहा है…', 'Saving…') : m.confirm ? L('पक्का? फिर से दबाएं', 'Sure? Tap again') : go) + '</button></div>';
    show('manage', h + closeBtn());
    if (m.mode !== 'dates') { pk = null; return; }
    // Redrawn after every tap on Save: stay on the month being looked at
    if (!pk || pk.skip !== b) { var t = x.today(), min = b.start < t ? b.start : t; pk = { a: 'm-in', b: 'm-out', step: '', ym: b.start.slice(0, 7), min: min, skip: b }; }
    pkDraw();
  }
  function doManage() {
    var m = mg, b = m.b, bk = m.bk, from = b.start, to = add(b.end, -1), path = '/manage', body, check = Promise.resolve();
    if (m.busy || busy) return;
    var stop = function (t) { m.msg = t; m.confirm = false; paintMg(); };
    if (m.mode === 'dates') {
      m.newIn = v('m-in'); m.newOut = v('m-out');
      if (!m.newIn || !m.newOut || m.newOut <= m.newIn) return stop(L('जाने की तारीख आने के बाद की होनी चाहिए', 'Check-out must be after check-in.'));
      if (m.newIn === b.start && m.newOut === b.end) return stop(L('तारीख वही है', 'Those are the same dates.'));
      var hit = function () { var c = clash(m.newIn, m.newOut, b); return c && L('इन तारीखों पर पहले से है: ', 'Already taken: ') + nameOf(c) + ', ' + dm(c.start) + ' – ' + dm(c.end); };
      if (hit()) return stop(hit());
      body = { action: 'dates', from: from, to: to, newFrom: m.newIn, newTo: add(m.newOut, -1), ref: bk ? bk.ref : '' };
      if (m.confirm) check = fetchCal().catch(function () { throw { message: L('कैलेंडर नहीं खुला, इसलिए सेव नहीं किया। फिर से कोशिश करें।', 'Couldn\'t check the calendar, so nothing was saved. Try again.') }; }).then(function () { if (hit()) throw { message: hit() }; });
    } else if (m.mode === 'Cancelled' || m.mode === 'No-show') {
      var kept = amt('m-kept');
      if (kept !== null && isNaN(kept)) return stop(L('राशि में सिर्फ़ अंक डालें', 'Amount: digits only.'));
      m.kept = kept || 0;
      body = { action: 'status', from: from, to: to, ref: bk.ref, status: m.mode, kept: m.kept };
    } else if (m.mode === 'reopen') { path = '/unblock'; body = { from: from, to: to }; } else return;
    if (!m.confirm) { m.confirm = true; m.msg = ''; return paintMg(); }
    m.busy = true; m.confirm = false; m.msg = ''; paintMg(); lock(true);
    var ep = epoch;
    check.then(function () { if (ep !== epoch) throw { stale: true }; return helper(path, body); }).then(function (r) {
      if (ep === epoch) busy = false;
      m.busy = false; m.done = true;
      markGone(b.start, b.end);
      if (m.mode === 'dates') { markAdded(m.newIn, m.newOut, b.kind); m.b = { source: 'manual', kind: b.kind, start: m.newIn, end: m.newOut }; }
      m.msg = (m.mode === 'dates' ? L('तारीख बदल गई।', 'Dates changed.') : m.mode === 'reopen' ? L('तारीख खुल गई।', 'Dates reopened.') : m.mode === 'Cancelled' ? L('बुकिंग रद्द हो गई।', 'Booking cancelled.') : L('नहीं आए — सेव हो गया।', 'Marked as no-show.')) +
        (r.kept ? ' ' + (/already/.test(r.income || '') ? L('Income में पहले से राशि है, वहाँ देख लें।', 'Income already had an amount for this booking, so check it there.') : rs(r.kept) + L(' Income में जुड़ गए।', ' added to Income.')) : '') + ' ' +
        L('बाकी कैलेंडर कुछ मिनट में बदलेंगे।', 'The other calendars catch up in a few minutes.');
      paint(); later();
      if (mg === m) paintMg();
    }).catch(function (e) {
      if (ep === epoch) busy = false;
      m.busy = false; m.msg = e.message || L('गड़बड़ हुई', 'Something went wrong.');
      if (mg !== m) return;
      paintMg();
      if (e.status === 401) needPin($('#c-msg'));
    });
  }

  panel.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b || b.disabled) return;
    var a = b.getAttribute('data-x');
    if (busy) return;
    if (a === 'close') { if ((unsaved || mode === 'form' && (v('c-name') || v('c-phone'))) && !window.confirm(L('भरी हुई जानकारी हट जाएगी। बंद करें?', 'What you typed will be lost. Close?'))) return; return close(); }
    if (a === 'pin') return savePin();
    if (a === 'save') return saveForm();
    if (a === 'filed') return saveFiled();
    if (a === 'retry') return sendBooking();
    if (a === 'edit') return drawForm('', last);
    if (a === 'manage') return openManage(mg.b);
    if (a === 'mgo') return doManage();
    if (a === 'qr') return x.showQr(+b.getAttribute('data-due'), 'Stay ' + b.getAttribute('data-ref'), b.getAttribute('data-ref'));
    if (pk && (b.hasAttribute('data-pk') || b.hasAttribute('data-pm') || b.hasAttribute('data-pd'))) return pkTap(b);
    if (b.hasAttribute('data-kind')) { Array.prototype.forEach.call(b.parentNode.children, function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false'); }); return formSum(); }
    if (b.hasAttribute('data-mode') && !mg.busy) { mg.mode = b.getAttribute('data-mode'); mg.confirm = false; mg.msg = ''; mg.kept = undefined; paintMg(); }
  });
  panel.addEventListener('input', function (e) {
    if (mode === 'form' && e.target.id !== 'c-repin') formSum();
    // Anything edited after the first tap needs a fresh "sure?"
    if (mode === 'manage' && mg && mg.confirm && /^m-/.test(e.target.id)) { mg.confirm = false; $('[data-x=mgo]', panel).textContent = L('सेव करें', 'Save'); }
  });
  panel.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.id === 'c-pin') savePin(); });

  // The other calendars take a couple of minutes to follow a change; look again then.
  var timers = [];
  function later() { timers.forEach(clearTimeout); timers = [120000, 300000, 600000].map(function (ms) { return setTimeout(function () { if (x.open()) load(); }, ms); }); }

  return {
    // Opening the tab brings back a sheet left open (say, by tapping an order alert half way through a booking).
    enter: function () { paint(); load(); loadFormC(); if (mode) sheet.hidden = false; },
    leave: function () { sheet.hidden = true; },
    warm: function () { if (!data) load(); },   // fetch ahead, so the tab opens at once
    busy: function () { return !!mode || busy; },   // something half done, even if its sheet is out of sight
    refresh: function () { loadFormC(); return load(); },
    start: function () { loadFormC(true); },   // so the badge shows without opening the tab
    repaint: function () { painted = ''; paint(); },
    signOut: function () { epoch++; busy = false; tried = null; afterPin = null; forget(); close(); fc = { stays: null, at: 0, err: '', busy: false }; badge(); painted = ''; $('#tab-cal').innerHTML = ''; },
  };
};
