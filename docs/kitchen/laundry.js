// Hari Om Niwas app — the Laundry section: send, get back, pay; what linen we have; rates; the laundry itself.
//
// Anyone signed in can do everything (no captain). Counts, rates and the laundry's number come from the
// app's server (kitchen-worker/src/laundry.js), never from this public file.
// WhatsApp slips open WhatsApp with the message typed in; the person presses send.
window.HonLaundry = function (x) {
  'use strict';
  var $ = x.$, esc = x.esc, rs = x.rs, L = x.L, B = x.B, say = x.say;
  var LATE_DAYS = 4;            // after this many days at the laundry, the day count turns red
  var data = null, err = false, view = 'now', epoch = 0, busy = false, f = null;   // f = the open sheet and what is typed in it
  var turn = 0;                 // goes up with every change saved here, so an older reply can't overwrite it
  var pend = null;              // a change whose answer never came: it may or may not have been saved
  var sw = null, drag = null, dragged = 0;   // the linen row that is swiped open; the finger that is swiping; when a swipe last ended
  var SW = 160;                 // how far the buttons come in: two of 80
  var root = $('#tab-laundry'), sheet = $('#ln-sheet'), panel = $('#ln-panel');

  // ---------- small helpers ----------
  function name(i) { return x.en() ? i.name : i.hi || i.name; }
  function both(i) { return i.hi && i.hi !== i.name ? i.hi + ' / ' + i.name : i.name; }     // for the laundry: Hindi and English
  function pcs(n) { return n + L(' पीस', n === 1 ? ' piece' : ' pieces'); }
  function out(l) { return l.sent - l.back - l.lost; }
  function newKey() { var a = new Uint8Array(12), s = ''; crypto.getRandomValues(a); for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2); return s; }
  function dm(k) { var d = new Date(k + 'T00:00:00Z'); return d.getUTCDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]; }
  function age(k) { return Math.round((Date.parse(data.today) - Date.parse(k)) / 864e5); }
  function ago(n) { return n <= 0 ? L('आज', 'today') : n === 1 ? L('कल (बीता)', 'yesterday') : L(n + ' दिन पहले', n + ' days ago'); }
  function istKey(ms) { return new Date(ms + 330 * 60000).toISOString().slice(0, 10); }
  function stayTxt(s) { return s ? esc(s.src === 'Direct' ? L('डायरेक्ट', 'Direct') : s.src) + ' · ' + x.dateRange(s.start, s.end) : ''; }
  function by(id, list) { return (list || []).filter(function (o) { return String(o.id) === String(id); })[0]; }
  function bundle(id) { return data && by(id, data.bundles); }
  function linesTxt(ls, n) { return ls.map(function (l) { return esc(name(l)) + ' × ' + n(l); }).join(', '); }
  function item(id) { return data && (by(id, data.items) || by(id, data.archived)); }
  function openOnes() { return data.bundles.filter(function (b) { return b.out > 0; }); }
  function free(b) { return !b.paid && !b.unknown && b.amount === 0; }                             // washed for nothing: nothing to pay
  function unpaid() { return data.bundles.filter(function (b) { return !b.paid && !free(b); }); }
  function money(b) { return b.unknown ? (b.amount ? rs(b.amount) + ' + ?' : '₹ ?') : rs(b.amount); }
  function num(id) { var v = $('#' + id, panel).value.replace(/[₹,\s]/g, ''); return v === '' ? null : /^\d+$/.test(v) ? +v : NaN; }

  // ---------- WhatsApp slips (always Hindi + English, whatever this phone's language is) ----------
  function wa(text) { return 'https://wa.me/' + (data.partner.phone || '') + '?text=' + encodeURIComponent(text); }
  function waBtn(text, big) {
    return '<a class="btn wa' + (big ? '' : ' small') + '" href="' + esc(wa(text)) + '" target="_blank" rel="noopener">' + L('WhatsApp पर भेजें', 'Send on WhatsApp') + '</a>';
  }
  function slipSent(b) {
    var t = ['*Hari Om Niwas — धुलाई / Laundry #' + b.id + '*', dm(b.date) + ' ' + b.date.slice(0, 4), ''];
    b.lines.forEach(function (l) { t.push('• ' + both(l) + ' × ' + l.sent + (l.price == null ? '' : ' @ ₹' + l.price + ' = ₹' + l.price * l.sent)); });
    t.push('', 'कुल पीस / Total pieces: *' + b.pieces + '*');
    if (b.bill != null) t.push('बिल / Bill: *₹' + b.bill + '*');
    else if (b.expected) t.push('हिसाब / Amount: *₹' + b.expected + '*' + (b.unknown ? ' + ' + b.unknown + ' पीस का रेट बताएं / please tell the rate for ' + b.unknown + ' pcs' : ''));
    else t.push('कृपया रेट बताएं / Please tell the rate');
    if (b.note) t.push('नोट / Note: ' + b.note);
    return t.join('\n');
  }
  function slipBack(b) {
    var t = ['*Hari Om Niwas — धुलाई / Laundry #' + b.id + '*'], left = b.lines.filter(function (l) { return out(l) + l.lost > 0; });
    var got = b.lines.reduce(function (n, l) { return n + l.back; }, 0);
    t.push('वापस मिले / Received: *' + got + ' / ' + b.pieces + '*');
    if (left.length) { t.push('', '*बाकी हैं / Not received:*'); left.forEach(function (l) { t.push('• ' + both(l) + ' × ' + (out(l) + l.lost)); }); }
    else t.push('सब मिल गया, धन्यवाद / All received, thank you');
    if (!b.unknown) t.push('', 'बिल / Bill: *₹' + b.amount + '*' + (b.paid ? ' (चुका दिया / paid)' : ''));
    return t.join('\n');
  }
  function slipPaid(p) {
    return ['*Hari Om Niwas*', 'भुगतान / Paid: *₹' + p.amount + '* (' + (p.method === 'upi' ? 'UPI' : p.method === 'cash' ? 'नकद / Cash' : '—') + ')', 'तारीख / Date: ' + dm(istKey(p.at)),
      'धुलाई / Laundry: ' + p.bundles.map(function (i) { return '#' + i; }).join(', ')].join('\n');
  }

  // ---------- loading ----------
  function take(j) { data = j; err = false; paint(); return j; }
  function ask(path, opt) {     // never wait for ever on a bad network
    var c = window.AbortController ? new AbortController() : null, t = c && setTimeout(function () { c.abort(); }, 15000);
    return x.api('/api/laundry' + path, Object.assign({ signal: c ? c.signal : undefined }, opt || {})).then(function (j) { clearTimeout(t); return j; }, function (er) { clearTimeout(t); throw er; });
  }
  // `under`: also bring new numbers in while a sheet is open (only for a half-filled "send")
  function load(under) {
    if (sw && !drag && Date.now() - dragged > 20000) shut();      // a row left open must not hold back fresh counts
    var e = epoch, n = turn;
    return ask('').then(function (j) {
      if (e !== epoch || n !== turn || busy || sw || drag || (f && !under)) return;
      pend = null; take(j);
      if (f && f.kind === 'send' && !f.id) data.items.forEach(function (i) { if (i.id in f.max) { f.max[i.id] = i.home; var h = $('#h-' + i.id, panel); if (h) h.textContent = i.home; } });
    }).catch(function () { if (e !== epoch) return; err = true; if (!data) paint(); });
  }
  // Every change answers with the whole fresh picture. The key makes a repeat harmless.
  function post(path, body, then) {
    if (busy) return;
    if (!body.key) body.key = newKey();
    busy = true; lock(true);
    var e = epoch, go = $('#l-go', panel), was = go && go.innerHTML;
    if (go) go.textContent = L('सेव हो रहा है…', 'Saving…');
    ask(path, { method: 'POST', body: body }).then(function (j) {
      busy = false; if (e !== epoch) return;
      turn++; pend = null; take(j); lock(false); then(j);
    }).catch(function (er) {
      busy = false; if (e !== epoch) return;
      lock(false); disarm(); if (go) go.innerHTML = was;
      if (er.message === 'login') return;
      if (!er.status || er.status >= 500) { turn++; pend = { path: path, body: body, then: then }; return openPend(); }
      x.fail(er);
      // Someone else changed it: get the new numbers. A half-filled "send" stays open; the rest must be opened afresh.
      if (er.status === 409 || er.status === 404) { if (f && f.kind === 'send' && !f.id) load(true); else { close(); load(); } }
    });
  }
  // No answer came. The only safe step is to send exactly the same thing again.
  function openPend() {
    f = { kind: 'pend' };
    open('<h3>' + L('नेटवर्क नहीं मिला', 'No network') + '</h3><div class="warn">' + L('पता नहीं चला कि सेव हुआ या नहीं। नीचे दबाएं — दो बार नहीं लिखा जाएगा।', 'We can\'t tell if this was saved. Tap below. It will not be saved twice.') + '</div>' + foot('again', L('दोबारा भेजें', 'Try again')));
  }
  function lock(on) { Array.prototype.forEach.call(panel.querySelectorAll('button[data-l]'), function (b) { b.disabled = on || b.hasAttribute('data-dis'); }); }

  // ---------- the three screens ----------
  function paint() {
    sw = drag = null;
    if (!x.open()) return;
    if (!data) {
      root.innerHTML = '<div class="empty">' + (err ? L('नहीं खुला — नेटवर्क देखें', 'Couldn\'t open. Check the network.') + '<div class="row"><button class="btn small ghost" data-l="retry" style="flex:1">' + L('दोबारा', 'Try again') + '</button></div>' : '…') + '</div>';
      return;
    }
    root.innerHTML = '<div class="seg sub" id="lsub">' + [['now', L('धुलाई', 'Laundry')], ['items', L('सामान', 'Linen')], ['acc', L('हिसाब', 'Money')]].map(function (t) {
      return '<button data-l="view" data-v="' + t[0] + '" aria-pressed="' + (view === t[0]) + '">' + t[1] + '</button>';
    }).join('') + '</div>' + (view === 'now' ? nowHtml() : view === 'items' ? itemsHtml() : accHtml());
  }

  // Back at home but not paid: normally empty, because paying is part of "It's back"
  function dueHtml() {
    var u = unpaid().filter(function (b) { return !b.out; });
    if (!u.length) return '';
    var sum = u.reduce(function (n, b) { return n + b.amount; }, 0), unk = u.some(function (b) { return b.unknown; });
    return '<h2>' + L('पैसे देना बाकी', 'To pay') + ' · ' + (sum ? rs(sum) : '₹ ?') + (sum && unk ? ' + ?' : '') + '</h2><div class="card">' + u.map(function (b) {
      return '<div class="crow"><button class="cmain lplain" data-l="open" data-id="' + b.id + '"><b>#' + b.id + '</b> · ' + money(b) + '<span class="dates">' + dm(b.date) + ' · ' + pcs(b.pieces) + '</span></button><button class="btn small lpay" data-l="pay" data-id="' + b.id + '">' + L('पैसे दिए', 'Paid') + '</button></div>';
    }).join('') + '</div>';
  }
  function bundleCard(b) {
    var n = age(b.date), part = b.out < b.pieces;
    return '<div class="card"><div class="ltop" data-l="open" data-id="' + b.id + '"><div><span class="when" style="font-size:20px">#' + b.id + ' · ' + pcs(b.out) + '</span><div class="dates">' + dm(b.date) + ' · <span class="' + (n >= LATE_DAYS ? 'late' : '') + '">' + ago(n) + '</span></div>' +
      (b.stay ? '<div class="dates">' + stayTxt(b.stay) + '</div>' : '') + '</div><div class="lsum">' + money(b) + (b.paid ? '<br><span class="tag paid">' + L('चुकाया', 'Paid') + '</span>' : '') + '</div></div>' +
      '<div class="llist">' + linesTxt(b.lines.filter(function (l) { return out(l) > 0; }), out) + '</div>' +
      (part ? '<div class="warn">' + L('बाकी वापस आ चुका है', 'The rest is already back') + '</div>' : '') +
      '<div class="row"><button class="btn ok small" data-l="back" data-id="' + b.id + '">' + L('वापस आ गया', 'It\'s back') + '</button><button class="btn ghost small" data-l="open" data-id="' + b.id + '">' + L('देखें', 'Details') + '</button></div></div>';
  }
  function doneRow(b) {
    return '<button class="crow" data-l="open" data-id="' + b.id + '"><span class="cmain"><b>#' + b.id + '</b> · ' + pcs(b.pieces) + '<span class="dates">' + dm(b.date) + (b.stay ? ' · ' + stayTxt(b.stay) : '') + '</span></span><span class="cwhen"><b style="color:var(--ink);font-size:17px">' + money(b) + '</b><br>' +
      (b.paid ? '<span class="tag paid">' + L('चुकाया', 'Paid') + '</span>' : free(b) ? '<span class="tag">' + L('मुफ़्त', 'Free') + '</span>' : '<span class="tag due">' + L('बाकी', 'Unpaid') + '</span>') + '</span></button>';
  }
  function nowHtml() {
    var o = openOnes(), miss = data.items.filter(function (i) { return i.missing > 0; });
    return '<button class="btn" data-l="send" style="width:100%;margin:12px 0">🧺 ' + B('कपड़े भेजें', 'Send laundry') + '</button>' +
      '<h2>' + L('लॉन्ड्री में', 'At the laundry') + '</h2>' + (o.length ? o.map(bundleCard).join('') : '<div class="card"><span class="meta">' + L('अभी कुछ नहीं गया है।', 'Nothing is out right now.') + '</span></div>') + dueHtml() +
      (miss.length ? '<h2>' + L('नहीं मिल रहा', 'Can\'t find') + '</h2><div class="card">' + miss.map(function (i) { return '<button class="crow" data-l="item" data-id="' + i.id + '"><span class="cmain">' + esc(name(i)) + '</span><b class="late">' + i.missing + '</b></button>'; }).join('') + '</div>' : '');
  }

  function itemsHtml() {
    return '<h2>' + L('हमारा सामान', 'Our linen') + '</h2><div class="card">' + data.items.map(function (i) {
      return '<div class="swipe" data-id="' + i.id + '"><button class="crow" data-l="item" data-id="' + i.id + '"><span class="cmain"><b>' + esc(name(i)) + '</b><span class="dates">🏠 ' + i.home + L(' घर पर', ' home') + (i.laundry ? ' · 🧺 ' + i.laundry + L(' लॉन्ड्री में', ' at laundry') : '') + (i.missing ? ' · <span class="late">❓ ' + i.missing + L(' नहीं मिल रहे', ' can\'t find') + '</span>' : '') + '</span></span><b class="lnum">' + i.own + '</b></button><div class="sacts"><button class="sarch" data-l="swarch" data-id="' + i.id + '">' + L('धुलाई में नहीं जाता', 'Archive') + '</button><button class="srm" data-l="swrm" data-id="' + i.id + '">' + L('हटाएं', 'Remove') + '</button></div></div>';
    }).join('') + (data.items.length ? '<div class="meta" style="margin-top:8px">' + L('← बाईं ओर खिसकाएं: हटाने या अलग रखने के लिए', '← Swipe a row left to archive or remove it') + '</div>' : '') + '<div class="row"><button class="btn small ghost" data-l="item" style="flex:1">＋ ' + L('नया सामान', 'Add an item') + '</button></div></div>' +
      ((data.archived || []).length ? '<h2>' + L('धुलाई में नहीं जाता', 'Archived: doesn\'t go to the laundry') + '</h2><div class="card">' + data.archived.map(function (i) {
        return '<div class="crow"><span class="cmain">' + esc(name(i)) + (i.own ? '<span class="dates">' + pcs(i.own) + (i.missing ? ' · <span class="late">❓ ' + i.missing + L(' नहीं मिल रहे', ' can\'t find') + '</span>' : '') + '</span>' : '') + '</span><button class="btn small ghost lpay" data-l="unarch" data-id="' + i.id + '">' + L('वापस लाएं', 'Bring back') + '</button></div>';
      }).join('') + '</div>' : '') +
      '<h2>' + L('रेट', 'Rates') + '</h2><div class="card">' + data.rates.map(function (r) {
        return '<button class="crow" data-l="rate" data-id="' + r.id + '"><span class="cmain">' + esc(name(r)) + '</span>' + (r.price == null ? '<span class="tag due">' + L('रेट डालें', 'Add rate') + '</span>' : '<b>' + rs(r.price) + '</b>') + '</button>';
      }).join('') + '<div class="row"><button class="btn small ghost" data-l="rate" style="flex:1">＋ ' + L('नया रेट', 'Add a rate') + '</button></div></div>' +
      '<h2>' + L('हमारी लॉन्ड्री', 'Our laundry') + '</h2><div class="card"><button class="crow" data-l="partner"><span class="cmain"><b>' + esc(data.partner.name || L('नाम डालें', 'Add the name')) + '</b><span class="dates">' + (data.partner.phone ? 'WhatsApp: +' + esc(data.partner.phone) : L('WhatsApp नंबर डालें', 'Add the WhatsApp number')) + '</span></span><span class="cwhen">' + L('बदलें', 'Change') + '</span></button></div>';
  }

  function accHtml() {
    var ym = data.today.slice(0, 7), p = new Date(ym + '-01T00:00:00Z'); p.setUTCMonth(p.getUTCMonth() - 1);
    var last = p.toISOString().slice(0, 7), sum = function (m) { return data.pays.filter(function (q) { return istKey(q.at).slice(0, 7) === m; }).reduce(function (n, q) { return n + q.amount; }, 0); };
    var word = { sent: 'भेजा', back: 'वापस', changed: 'बदला', deleted: 'हटाया', 'not found': 'नहीं मिला', bill: 'बिल', 'new item': 'नया सामान', 'item removed': 'सामान हटाया', archived: 'धुलाई में नहीं जाता', 'back in the list': 'सूची में वापस', rate: 'रेट', 'new rate': 'नया रेट', 'rate removed': 'रेट हटाया', 'payment undone': 'भुगतान हटाया', undo: 'गलती सुधारी' };
    var more = [['still out: ', 'बाकी: '], ['worked out from the rates', 'रेट से'], ['from rates', 'रेट से'], ['all at the laundry again', 'सब फिर लॉन्ड्री में'], ['; bill ₹', '; बिल ₹'], ['; bills came to ', '; बिल थे '], ['laundry is now ', 'लॉन्ड्री: '], ['not found ', 'नहीं मिल रहे '], ['lost or torn ', 'फटे/खोए '], ['total ', 'कुल '], ['name was ', 'पहले नाम: '], ['rate changed', 'रेट बदला'], ['nothing', 'कुछ नहीं'], [') for #', '): #'], ['(cash)', '(नकद)'], ['(upi)', '(UPI)']];
    var named = data.items.concat(data.archived || [], data.rates).filter(function (i) { return i.hi; }).sort(function (a, b) { return b.name.length - a.name.length; });
    var logTxt = function (w) {
      if (x.en()) return w;
      var k = w.split(':')[0]; w = word[k] && k !== w ? word[k] + w.slice(k.length) : w.replace(/^paid /, 'चुकाया ');
      more.forEach(function (m) { w = w.split(m[0]).join(m[1]); });
      named.forEach(function (i) { w = w.split(i.name).join(i.hi); });
      return w;
    };
    return '<h2>' + L('चुकाया', 'Paid') + '</h2><div class="card"><div class="two" style="text-align:center"><div><div class="lsum">' + rs(sum(ym)) + '</div><span class="dates">' + L('इस महीने', 'This month') + '</span></div><div><div class="lsum">' + rs(sum(last)) + '</div><span class="dates">' + L('पिछले महीने', 'Last month') + '</span></div></div></div>' +
      '<h2>' + L('सारी धुलाई', 'All laundry') + '</h2><div class="card">' + (data.bundles.length ? data.bundles.map(doneRow).join('') : '<span class="meta">' + L('अभी कुछ नहीं', 'Nothing yet') + '</span>') + '</div>' +
      '<details class="card"><summary><b>' + L('किसने क्या किया', 'Who did what') + '</b> ▾</summary><table class="bill">' + data.log.map(function (g) {
        return '<tr><td><span class="t">' + dm(istKey(g.at)) + ', ' + x.clock(g.at) + ' · ' + esc(x.nm(g.who)) + '</span><br>' + (g.bundle ? '#' + g.bundle + ' ' : '') + esc(logTxt(g.what)) + '</td><td></td></tr>';
      }).join('') + '</table></details>';
  }

  // ---------- sheets ----------
  function open(html) { panel.innerHTML = html; sheet.hidden = false; panel.scrollTop = 0; }
  function close() { f = null; shut(); sheet.hidden = true; panel.innerHTML = ''; }
  function foot(act, label, cls) { return '<div class="lfoot"><button class="btn ghost" data-l="close">' + L('बंद', 'Close') + '</button><button class="btn ' + (cls || '') + '" id="l-go" data-l="' + act + '">' + label + '</button></div>'; }
  function stepper(k, n) { return '<div class="step"><button data-l="dec" data-k="' + k + '" aria-label="−">−</button><span id="q-' + k + '">' + n + '</span><button data-l="inc" data-k="' + k + '" aria-label="+">+</button></div>'; }
  // Second tap needed for anything that removes or undoes
  function armed(b, text) { if (b.getAttribute('data-sure')) return Date.now() - b.getAttribute('data-sure') > 600; disarm(); b.setAttribute('data-was', b.innerHTML); b.setAttribute('data-sure', Date.now()); b.textContent = text || L('पक्का? दोबारा दबाएं', 'Sure? Tap again'); return false; }
  function disarm() { [panel, root].forEach(function (z) { Array.prototype.forEach.call(z.querySelectorAll('[data-sure]'), function (b) { b.innerHTML = b.getAttribute('data-was'); b.removeAttribute('data-sure'); }); }); }

  // ---------- swipe a linen row to the left ----------
  function slide(el, px) { el.querySelector('.sacts').style.transform = px ? 'translateX(' + (SW + px) + 'px)' : ''; }
  function shut() { if (!sw) return; var el = sw; sw = null; el.classList.remove('on'); slide(el, 0); disarm(); }
  function swStart(e) {
    var el = e.target.closest('.swipe');
    if (sw && sw !== el) shut();
    if (!el || busy || drag || e.button || !e.target.closest('.crow')) return;
    drag = { el: el, id: e.pointerId, x: e.clientX, y: e.clientY, from: sw === el ? -SW : 0, at: 0, on: false };
  }
  function swMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (e.pointerType === 'mouse' && !e.buttons) return swEnd(e);      // the mouse was let go somewhere else
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }      // scrolling, not swiping
      if (Math.abs(dx) < 10) return;
      drag.on = true; drag.el.classList.add('drag');
      try { drag.el.querySelector('.crow').setPointerCapture(e.pointerId); } catch (er) {}
    }
    drag.at = Math.max(-SW, Math.min(0, drag.from + dx)); slide(drag.el, drag.at);
  }
  function swEnd(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var d = drag; drag = null; if (!d.on) return;
    dragged = Date.now(); d.el.classList.remove('drag');
    var go = e.type !== 'pointercancel' && (d.from ? d.at < -SW * .75 : d.at < -SW * .25);
    if (go) { sw = d.el; sw.classList.add('on'); slide(sw, -SW); } else { sw = d.el; shut(); }
  }

  // Send (new) or edit. q = counts by item id
  function openSend(b) {
    var q = {}, max = {};
    data.items.forEach(function (i) { var had = b && by(i.id, b.lines); q[i.id] = had ? had.sent : 0; max[i.id] = i.home + (had ? had.sent : 0); });
    var opts = data.stays.slice();
    if (b && b.stay && !opts.some(function (s) { return s.uid === b.stay.uid; })) opts.unshift(b.stay);
    // The stay most likely being washed: the one that checked out last, else the guest here now
    var gone = opts.filter(function (s) { return s.end <= data.today; })[0], pick = b ? (b.stay ? b.stay.uid : '') : (gone || opts[0] || {}).uid || '';
    var last = data.bundles[0];
    f = { kind: 'send', id: b && b.id, rev: b && b.rev, q: q, max: max, last: !b && last ? last : null };
    open('<h3>' + (b ? '#' + b.id + ' ' + L('बदलें', 'Change') : B('क्या-क्या जा रहा है? ', 'What is going?')) + '</h3>' +
      (f.last ? '<button class="btn small ghost" data-l="same" style="width:100%">↻ ' + L('पिछली बार जैसा', 'Same as last time') + '</button>' : '') +
      data.items.map(function (i) {
        return '<div class="ed"><div class="n">' + esc(name(i)) + '<span class="dates lhome">🏠 <span id="h-' + i.id + '">' + max[i.id] + '</span></span></div>' + stepper(i.id, q[i.id]) + '</div>';
      }).join('') +
      '<label class="f" for="l-stay">' + L('किस स्टे का?', 'From which stay?') + '</label><select class="inp" id="l-stay">' + opts.map(function (s) { return '<option value="' + esc(s.uid) + '"' + (s.uid === pick ? ' selected' : '') + '>' + stayTxt(s) + '</option>'; }).join('') + '<option value=""' + (pick ? '' : ' selected') + '>' + L('किसी स्टे का नहीं', 'Not from a stay') + '</option></select>' +
      '<label class="f" for="l-date">' + L('तारीख', 'Date') + '</label><input class="inp" type="date" id="l-date" max="' + data.today + '" value="' + (b ? b.date : data.today) + '">' +
      '<label class="f" for="l-note">' + L('नोट (ज़रूरी नहीं)', 'Note (optional)') + '</label><input class="inp" id="l-note" maxlength="300" value="' + esc(b && b.note || '') + '" placeholder="' + L('जैसे: हल्दी का दाग', 'e.g. turmeric stain') + '">' +
      '<div class="total"><span id="l-pcs"></span><span id="l-amt"></span></div>' + foot('dosend', b ? L('सेव करें', 'Save') : L('भेज दिया', 'Sent')));
    sum();
  }
  function price(i) { var had = f.id && bundle(f.id) && by(i.id, bundle(f.id).lines), r = by(i.rate, data.rates); return had && had.price != null ? had.price : r ? r.price : null; }
  function sum() {
    if (f.kind !== 'send') return;
    var n = 0, amt = 0, unk = 0;
    data.items.forEach(function (i) { var q = f.q[i.id] || 0, p = price(i); n += q; if (p == null) unk += q; else amt += p * q; });
    $('#l-pcs', panel).textContent = pcs(n);
    $('#l-go', panel).textContent = (f.id ? L('सेव करें', 'Save') : L('भेज दिया', 'Sent')) + (n ? ' · ' + pcs(n) : '');
    $('#l-amt', panel).innerHTML = rs(amt) + (unk ? '<span class="en" style="display:block;font-size:13px;font-weight:500">+ ' + unk + L(' का रेट नहीं', ' with no rate') + '</span>' : '');
  }
  function doSend() {
    // Someone archived or removed an item while this was being filled: say so, never drop it silently
    var off = Object.keys(f.q).filter(function (k) { return f.q[k] > 0 && !by(+k, data.items); });
    if (off.length) {
      off.forEach(function (k) { f.q[k] = 0; var h = $('#h-' + k, panel); if (h) h.closest('.ed').remove(); });
      sum(); return say(L('एक सामान अब सूची में नहीं है। गिनती देखकर फिर दबाएं।', 'An item is no longer in the list. Check the count, then tap again.'));
    }
    var lines = data.items.filter(function (i) { return f.q[i.id] > 0; }).map(function (i) { return { id: i.id, qty: f.q[i.id] }; });
    if (!lines.length) return say(L('कम से कम एक चीज़ चुनें', 'Pick at least one item'));
    var body = { lines: lines, stayUid: $('#l-stay', panel).value, date: $('#l-date', panel).value, note: $('#l-note', panel).value };
    if (f.id) { var id = f.id; body.rev = f.rev; return post('/bundle/' + id + '/edit', body, function () { done(L('बदल गया', 'Changed'), slipSent(bundle(id)), id); }); }
    post('/bundle', body, function (j) { done(L('लिख लिया', 'Saved'), slipSent(bundle(j.bundle)), j.bundle); });
  }
  // After each step: the slip for the laundry, ready to send
  function done(title, slip, id) {
    f = { kind: 'done' };
    open('<h3>✅ ' + title + (id ? ' · #' + id : '') + '</h3><p class="meta">' + L('अब यह पर्ची ', 'Now send this slip to ') + '<b>' + esc(data.partner.name || L('लॉन्ड्री', 'the laundry')) + '</b>' + L(' को भेजें:', ':') + '</p><div class="lslip">' + esc(slip).replace(/\*([^*\n]+)\*/g, '<b>$1</b>') + '</div>' +
      (data.partner.phone ? '' : '<div class="warn">' + L('नंबर सेव नहीं है — WhatsApp पूछेगा किसे भेजना है।', 'No number saved, so WhatsApp will ask who to send it to.') + '</div>') +
      '<div class="lfoot"><button class="btn ghost" data-l="close">' + L('बंद', 'Close') + '</button>' + waBtn(slip, true) + '</div>');
  }

  // UPI / cash / not yet. f.method starts empty, so nobody marks a bill paid (or unpaid) without choosing.
  function methods(later) {
    return '<label class="f">' + L('पैसे दे दिए?', 'Paid?') + '</label><div class="seg">' + [['upi', 'UPI'], ['cash', L('नकद', 'Cash')]].concat(later ? [['later', L('अभी नहीं', 'Not yet')]] : []).map(function (m) { return '<button data-l="method" data-v="' + m[0] + '" aria-pressed="false">' + m[1] + '</button>'; }).join('') + '</div>';
  }
  function amountBox(b) {      // starts at our own count; the laundry's figure can be typed over it
    return '<label class="f" for="l-bill">' + L('लॉन्ड्री का बिल ₹', 'The laundry\'s bill ₹') + '</label><input class="inp" id="l-bill" inputmode="numeric" value="' + (b.unknown ? '' : b.amount) + '" placeholder="' + L('कितना बताया?', 'How much did they say?') + '"><div class="meta" id="l-diff"></div>';
  }
  function billDiff() {
    var b = bundle(f.id), d = $('#l-diff', panel); if (!d) return;
    var v = num('l-bill'), known = b.lines.every(function (l) { return l.price != null; }), df = v == null || isNaN(v) || !known ? 0 : v - b.expected;
    // One bill covers everything that went, also when only some of it is back
    var some = f.kind === 'back' && (b.out < b.pieces || b.lines.some(function (l) { return f.max[l.id] > f.q[l.id]; }));
    d.innerHTML = (some ? '<div>' + L('यह पूरे ' + b.pieces + ' पीस का बिल है', 'This is the bill for all ' + b.pieces + ' pieces') + '</div>' : '') + (df ? '<span class="' + (df > 0 ? 'late' : '') + '">' + L('हमारे हिसाब ' + rs(b.expected) + ' से ' + rs(Math.abs(df)) + (df > 0 ? ' ज़्यादा' : ' कम'), rs(Math.abs(df)) + (df > 0 ? ' more' : ' less') + ' than our count of ' + rs(b.expected)) + '</span>' : '');
  }

  // It's back: count, bill and payment in one go. Counts start at everything that is still out
  function openBack(b) {
    var q = {}, max = {};
    b.lines.forEach(function (l) { if (out(l) > 0) q[l.id] = max[l.id] = out(l); });
    f = { kind: 'back', id: b.id, rev: b.rev, q: q, max: max, method: null, start: b.unknown ? null : b.amount };
    open('<h3>#' + b.id + ' · ' + B('गिनकर देखें ', 'Count what came back') + '</h3>' + b.lines.filter(function (l) { return out(l) > 0; }).map(function (l) {
      return '<div class="ed"><div class="n">' + esc(name(l)) + '<span class="dates lhome">' + L('गए थे ', 'went ') + out(l) + '</span></div>' + stepper(l.id, out(l)) + '</div>';
    }).join('') + '<div class="warn" id="l-short" hidden></div>' + (b.paid ? '' : amountBox(b) + methods(true)) + foot('doback', L('सेव करें', 'Save'), 'ok'));
    backSum();
  }
  function backSum() {
    var b = bundle(f.id), s = $('#l-short', panel), left = b.lines.filter(function (l) { return f.max[l.id] > f.q[l.id]; });
    s.hidden = !left.length;
    s.innerHTML = L('अभी बाकी: ', 'Still to come: ') + linesTxt(left, function (l) { return f.max[l.id] - f.q[l.id]; });
    billDiff();
  }
  function doBack() {
    var b = bundle(f.id), body = { rev: f.rev, lines: Object.keys(f.q).map(function (k) { return { id: +k, qty: f.q[k] }; }) };
    if (!body.lines.some(function (l) { return l.qty; })) return say(L('कुछ वापस नहीं चुना', 'Nothing is marked back'));
    if ($('#l-bill', panel)) {
      var v = num('l-bill'), pays = f.method === 'upi' || f.method === 'cash';
      if (v !== null && isNaN(v)) return say(L('बिल में सिर्फ़ नंबर', 'Numbers only in the bill'));
      if (v !== 0 && !f.method) return say(L('पैसे दिए? UPI, नकद या “अभी नहीं” चुनें', 'Paid? Pick UPI, cash or "Not yet"'));
      if (pays && v === null) return say(L('कितने पैसे दिए?', 'How much was paid?'));
      if (v !== f.start) body.bill = v; else if (v !== null) body.expected = v;      // left as it was: the server checks it is still so
      if (pays && v) body.pay = { method: f.method, amount: v };
    }
    post('/bundle/' + b.id + '/back', body, function () { var n = bundle(b.id); done(n.out ? L('लिख लिया', 'Saved') : L('सब वापस आ गया', 'All back'), slipBack(n), n.id); });
  }

  function openBundle(b) {
    f = { kind: 'bundle', id: b.id, rev: b.rev };
    var pay = b.paid && by(b.paid, data.pays), touched = b.lines.some(function (l) { return l.back || l.lost; }), due = !b.paid && !free(b);
    var act = function (a, t, c) { return '<button class="btn small ' + (c || 'ghost') + ' lact" data-l="' + a + '" data-id="' + b.id + '">' + t + '</button>'; };
    var fix = (!b.paid && !touched ? act('edit', L('गिनती बदलें', 'Change the counts')) : '') + (free(b) ? act('pay', L('बिल बदलें', 'Change the bill')) : '') + (b.paid ? act('unpay', L('पैसे नहीं दिए थे — भुगतान हटाएं', 'Not paid after all: undo the payment')) : '') +
      (touched ? act('unback', L('वापसी की गिनती गलत है — फिर से गिनें', 'Wrong count of what came back: count again')) : '') + (!b.paid && !touched ? act('remove', L('यह धुलाई हटाएं', 'Delete this laundry')) : '');
    open('<h3>' + L('धुलाई', 'Laundry') + ' #' + b.id + '</h3><div class="dates">' + dm(b.date) + ' · ' + esc(x.nm(b.by)) + (b.partner ? ' · ' + esc(b.partner) : '') + (b.stay ? '<br>' + stayTxt(b.stay) : '') + '</div>' +
      '<table class="bill">' + b.lines.map(function (l) {
        return '<tr><td>' + esc(name(l)) + ' × ' + l.sent + '<div class="t">' + (l.back ? '✓ ' + l.back + L(' वापस', ' back') : '') + (out(l) ? (l.back ? ' · ' : '') + '🧺 ' + out(l) + L(' लॉन्ड्री में', ' at laundry') : '') + (l.lost ? (l.back ? ' · ' : '') + '<span class="late">❓ ' + l.lost + L(' नहीं मिले', ' not found') + '</span>' : '') + '</div></td><td>' + (l.price == null ? L('रेट नहीं', 'no rate') : rs(l.price * l.sent)) + '</td></tr>';
      }).join('') + '</table><div class="total"><span>' + (b.bill == null ? L('हिसाब', 'Our count') : L('बिल', 'Bill')) + '</span><span>' + money(b) + '</span></div>' +
      (b.bill != null && b.bill !== b.expected ? '<div class="meta">' + L('रेट से ', 'By the rates: ') + rs(b.expected) + '</div>' : '') +
      (b.note ? '<div class="note">' + esc(b.note) + '</div>' : '') +
      '<div class="' + (b.paid ? 'cap me' : 'cap') + '">' + (b.paid ? '✓ ' + L('चुका दिया', 'Paid') + (pay ? ' · ' + dm(istKey(pay.at)) + ' · ' + (pay.method === 'upi' ? 'UPI' : L('नकद', 'Cash')) + ' · ' + esc(x.nm(pay.who)) + (pay.bundles.length > 1 ? ' · ' + rs(pay.amount) + L(' में ', ' for ') + pay.bundles.length + L(' बिल', ' bills') : '') : '') : free(b) ? L('कुछ देना नहीं', 'Nothing to pay') : L('पैसे देना बाकी', 'Not paid yet')) + '</div>' +
      '<div class="lacts">' + (b.out ? act('back', L('वापस आ गया', 'It\'s back'), 'ok') : '') + (due ? act('pay', L('पैसे दिए', 'Record the payment'), b.out ? '' : 'ok') : '') +
      (b.out && (touched || age(b.date) >= LATE_DAYS) ? act('missing', L('बाकी नहीं मिल रहा', 'The rest can\'t be found')) : '') + waBtn(touched ? slipBack(b) : slipSent(b)) + '</div>' +
      '<details class="lfix"><summary>' + L('कुछ गलत लिखा गया? ▾', 'Something wrong? ▾') + '</summary><div class="lacts">' + fix + '</div></details>' +
      '<div class="lfoot"><button class="btn ghost" data-l="close" style="flex:1">' + L('बंद', 'Close') + '</button></div>');
  }

  // Paid later, or before it came back
  function openPay(b) {
    f = { kind: 'pay', id: b.id, rev: b.rev, billed: b.amount, method: null };
    open('<h3>' + L('पैसे दिए', 'Record the payment') + ' · #' + b.id + '</h3><div class="llist">' + linesTxt(b.lines, function (l) { return l.sent; }) + '</div>' + amountBox(b) + methods() + foot('dopay', L('सेव करें', 'Save'), 'ok'));
    billDiff();
  }
  function doPay() {
    var v = num('l-bill'), id = f.id;
    if (v !== null && isNaN(v)) return say(L('सिर्फ़ नंबर', 'Numbers only'));
    if (v === null) return say(L('कितने पैसे दिए?', 'How much was paid?'));
    if (v === 0) return post('/bundle/' + id + '/bill', { rev: f.rev, bill: 0 }, ok());      // the laundry took nothing
    if (!f.method) return say(L('UPI या नकद चुनें', 'Pick UPI or cash'));
    post('/pay', { ids: [id], billed: f.billed, amount: v, method: f.method }, function (j) { done(L('चुका दिया', 'Paid'), slipPaid(by(j.pay, data.pays)), id); });
  }

  // Linen, rates, the laundry
  function names(o) {
    return '<label class="f" for="l-hi">' + L('नाम', 'Name in Hindi (optional)') + '</label><input class="inp" id="l-hi" maxlength="60" value="' + esc(o && o.hi || '') + '">' + '<label class="f" for="l-en">' + L('English नाम (ज़रूरी नहीं)', 'Name in English') + '</label><input class="inp" id="l-en" maxlength="60" value="' + esc(o && o.name !== o.hi ? o.name : '') + '">';
  }
  function gotNames() { var hi = $('#l-hi', panel).value.trim(), en = $('#l-en', panel).value.trim(); return { name: en || hi, hi: hi || null }; }
  function openItem(i) {
    f = { kind: 'item', id: i && i.id, rev: i && i.rev, atL: i ? i.laundry : 0, gone: i ? i.gone : 0, q: { own: i ? i.own : 0, missing: i ? i.missing : 0 }, max: { own: 9999, missing: 0 } };
    var row = function (k, t, s) { return '<div class="ed"><div class="n">' + t + '<span class="dates lhome">' + s + '</span></div>' + stepper(k, f.q[k]) + '</div>'; };
    var counts = row('own', L('कुल कितने हैं', 'How many we have'), i ? L('नए आए +, फट गए −', 'New ones +, torn −') : '') +
      (i ? row('missing', L('नहीं मिल रहे', 'Can\'t find'), L('मिल गया तो यहां −। कभी नहीं मिलेगा तो यहां − और ऊपर भी −', 'Found: − here. Lost for good: − here and − above')) + '<div class="cap" id="l-where"></div>' : '');
    var rest = names(i) + '<label class="f" for="l-rate">' + L('कौन सा रेट?', 'Which rate?') + '</label><select class="inp" id="l-rate"><option value="">' + L('रेट पता नहीं', 'No rate yet') + '</option><option value="new">＋ ' + L('नया रेट डालें', 'Type a new rate') + '</option>' + data.rates.map(function (r) { return '<option value="' + r.id + '"' + (i && i.rate === r.id ? ' selected' : '') + '>' + esc(name(r)) + ' · ' + (r.price == null ? '₹ ?' : rs(r.price)) + '</option>'; }).join('') + '</select><input class="inp" id="l-new" inputmode="numeric" placeholder="' + L('एक पीस का ₹', '₹ per piece') + '" style="margin-top:8px;display:none">';
    open('<h3>' + (i ? esc(name(i)) : L('नया सामान', 'New item')) + '</h3>' + (i ? counts + '<details class="lfix"><summary>' + L('नाम या रेट बदलें ▾', 'Change the name or rate ▾') + '</summary>' + rest + '<div class="lacts"><button class="btn small ghost lact" data-l="arch">' + L('धुलाई में नहीं जाता (अलग रखें)', 'Doesn\'t go to the laundry (archive)') + '</button><button class="btn small ghost lact" data-l="rmitem">' + L('सूची से हटाएं', 'Remove from the list') + '</button></div></details>' : rest + counts) + foot('doitem', L('सेव करें', 'Save')));
    itemSum();
  }
  function itemSum() {
    f.max.missing = Math.max(0, f.q.own - f.atL);
    if (f.q.missing > f.max.missing) { f.q.missing = f.max.missing; var s = $('#q-missing', panel); if (s) s.textContent = f.q.missing; }
    var w = $('#l-where', panel); if (!w) return;
    w.textContent = '🏠 ' + (f.q.own - f.atL - f.q.missing) + L(' घर पर', ' home') + ' · 🧺 ' + f.atL + L(' लॉन्ड्री में', ' at laundry') + (f.q.missing ? ' · ❓ ' + f.q.missing : '');
  }
  function openRate(r) {
    f = { kind: 'rate', id: r && r.id, rev: r && r.rev };
    var used = r ? data.items.concat(data.archived || []).filter(function (i) { return i.rate === r.id; }).map(function (i) { return esc(name(i)); }) : [];
    open('<h3>' + (r ? esc(name(r)) : L('नया रेट', 'New rate')) + '</h3><label class="f" for="l-price">' + L('एक पीस का ₹', '₹ per piece') + '</label><input class="inp" id="l-price" inputmode="numeric" value="' + (r && r.price != null ? r.price : '') + '" placeholder="' + L('पता नहीं तो खाली', 'Leave empty if not known') + '">' +
      (used.length ? '<div class="meta">' + L('इन पर लगता है: ', 'Used for: ') + used.join(', ') + '</div>' : '') + names(r) + '<div class="meta">' + L('पुराने बिल नहीं बदलेंगे।', 'Bills already made keep their old rate.') + '</div>' +
      (r && !used.length ? '<div class="lacts"><button class="btn small ghost lact" data-l="rmrate">' + L('हटाएं', 'Remove') + '</button></div>' : '') + foot('dorate', L('सेव करें', 'Save')));
  }
  function openPartner() {
    f = { kind: 'partner', rev: data.partner.rev || 0 };
    open('<h3>' + L('हमारी लॉन्ड्री', 'Our laundry') + '</h3><label class="f" for="l-pn">' + L('नाम', 'Name') + '</label><input class="inp" id="l-pn" maxlength="60" value="' + esc(data.partner.name) + '"><label class="f" for="l-pp">WhatsApp ' + L('नंबर', 'number') + '</label><input class="inp" id="l-pp" type="tel" inputmode="tel" value="' + esc(data.partner.phone ? '+' + data.partner.phone : '') + '" placeholder="98…">' + foot('dopartner', L('सेव करें', 'Save')));
  }

  // ---------- taps ----------
  function ok(msg) { return function () { close(); say(msg || L('सेव हो गया', 'Saved')); }; }
  function tap(e) {
    if (Date.now() - dragged < 350 && e.target.closest('.swipe .crow')) return;      // the end of a swipe is not a tap
    var b = e.target.closest('[data-l]'); if (!b || busy) return;
    var a = b.getAttribute('data-l'), id = b.getAttribute('data-id'), k = b.getAttribute('data-k'), u;
    if (!b.hasAttribute('data-sure')) disarm();
    if (a === 'retry') { err = false; paint(); return load(); }
    if (a === 'again' && pend) return post(pend.path, pend.body, pend.then);
    if (a === 'close') { close(); if (pend) load(); return; }
    if (!data) return;
    if (pend && !f && a !== 'view') return openPend();      // settle the unanswered one before starting anything else
    if (a === 'view') { view = b.getAttribute('data-v'); paint(); return window.scrollTo(0, 0); }
    if (a === 'send') return openSend();
    if (a === 'partner') return openPartner();
    if (a === 'item' && sw) return shut();                  // a swiped-open row: a tap only closes it
    if (/^(swarch|swrm|unarch)$/.test(a)) {
      u = item(id); if (!u) return;
      if (a !== 'unarch' && u.laundry) { shut(); return say(L(u.laundry + ' अभी लॉन्ड्री में हैं', u.laundry + ' still at the laundry')); }
      if (a === 'swrm') { if (armed(b)) post('/item', { id: u.id, rev: u.rev, remove: true }, ok(L('हटाया', 'Removed'))); return; }
      return archive(u, a === 'swarch');
    }
    if (a === 'item') return openItem(id && by(id, data.items));
    if (a === 'rate') return openRate(id && by(id, data.rates));
    if (/^(open|back|edit|pay)$/.test(a)) { u = bundle(id); if (!u) return; return a === 'open' ? openBundle(u) : a === 'back' ? openBack(u) : a === 'edit' ? openSend(u) : openPay(u); }
    if (!f) return;
    if (a === 'inc' || a === 'dec') {
      if (a === 'inc' && f.q[k] >= f.max[k]) return say(f.kind === 'back' ? L('इतने ही गए थे', 'That is all that went') : L('इतने ही हैं', 'That is all there is'));
      if (a === 'dec' && k === 'own' && f.q.own <= f.atL) return say(L(f.atL + ' लॉन्ड्री में हैं', f.atL + ' are at the laundry'));
      f.q[k] = Math.max(0, f.q[k] + (a === 'inc' ? 1 : -1)); $('#q-' + k, panel).textContent = f.q[k];
      return f.kind === 'send' ? sum() : f.kind === 'back' ? backSum() : itemSum();
    }
    if (a === 'same') {
      Object.keys(f.q).forEach(function (i) { var l = by(i, f.last.lines); f.q[i] = l ? Math.min(l.sent, f.max[i]) : 0; $('#q-' + i, panel).textContent = f.q[i]; });
      return sum();
    }
    if (a === 'method') { f.method = b.getAttribute('data-v'); Array.prototype.forEach.call(panel.querySelectorAll('[data-l=method]'), function (z) { z.setAttribute('aria-pressed', z === b); }); return; }
    if (a === 'dosend') return doSend();
    if (a === 'doback') return doBack();
    if (a === 'dopay') return doPay();
    if (a === 'doitem') { var it = gotNames(); if (!it.name) return say(L('नाम डालें', 'Give it a name')); var np = $('#l-rate', panel).value === 'new' ? num('l-new') : null; if (np !== null && isNaN(np)) return say(L('रेट में सिर्फ़ नंबर', 'Numbers only in the rate')); return post('/item', { id: f.id, rev: f.rev, name: it.name, hi: it.hi, newPrice: np, rate: +$('#l-rate', panel).value || null, own: f.q.own, missing: f.q.missing, gone: f.gone }, ok()); }
    if (a === 'dorate') { var ra = gotNames(), pr = num('l-price'); if (!ra.name) return say(L('नाम डालें', 'Give it a name')); if (pr !== null && isNaN(pr)) return say(L('रेट में सिर्फ़ नंबर', 'Numbers only in the rate')); return post('/rate', { id: f.id, rev: f.rev, name: ra.name, hi: ra.hi, price: pr }, ok()); }
    if (a === 'dopartner') return post('/partner', { rev: f.rev, name: $('#l-pn', panel).value, phone: $('#l-pp', panel).value }, ok());
    if (a === 'missing') { u = bundle(f.id); if (armed(b, L('पक्का? ' + u.out + ' “नहीं मिल रहे” में जाएंगे', 'Sure? ' + u.out + ' will be listed as can\'t find'))) post('/bundle/' + f.id + '/missing', { rev: f.rev }, function () { done(L('लिख लिया', 'Saved'), slipBack(bundle(u.id)), u.id); }); return; }
    if (a === 'unback' && armed(b)) return post('/bundle/' + f.id + '/unback', { rev: f.rev }, ok(L('ठीक कर दिया', 'Undone')));
    if (a === 'remove' && armed(b)) return post('/bundle/' + f.id + '/remove', { rev: f.rev }, ok(L('हटाया', 'Deleted')));
    if (a === 'unpay') { u = by(bundle(f.id).paid, data.pays); if (!armed(b, u && u.bundles.length > 1 ? L('पक्का? ' + u.bundles.length + ' बिल बाकी हो जाएंगे: ', 'Sure? ' + u.bundles.length + ' bills become unpaid: ') + u.bundles.map(function (n) { return '#' + n; }).join(', ') : '')) return; return post('/pay', { undo: bundle(f.id).paid }, ok(L('भुगतान हटाया', 'Payment undone'))); }
    if (a === 'arch') return archive({ id: f.id, rev: f.rev }, true);
    if (a === 'rmitem' && armed(b)) return post('/item', { id: f.id, rev: f.rev, remove: true }, ok(L('हटाया', 'Removed')));
    if (a === 'rmrate' && armed(b)) return post('/rate', { id: f.id, rev: f.rev, remove: true }, ok(L('हटाया', 'Removed')));
  }
  function archive(i, on) { post('/item', { id: i.id, rev: i.rev, archive: on }, ok(on ? L('अलग रख दिया', 'Archived') : L('सूची में वापस', 'Back in the list'))); }
  root.addEventListener('click', tap);
  document.addEventListener('visibilitychange', function () { if (document.hidden) { if (drag) { drag.el.classList.remove('drag'); slide(drag.el, 0); drag = null; } shut(); } });
  root.addEventListener('pointerdown', swStart); root.addEventListener('pointermove', swMove);
  root.addEventListener('pointerup', swEnd); root.addEventListener('pointercancel', swEnd);
  sheet.addEventListener('click', function (e) { if (e.target === sheet && !busy && f && !/^(send|back|item|pay|pend)$/.test(f.kind)) return close(); tap(e); });
  panel.addEventListener('input', function (e) {
    if (!f) return;
    if (e.target.id === 'l-rate') $('#l-new', panel).style.display = e.target.value === 'new' ? '' : 'none';
    if (e.target.id === 'l-bill') billDiff();
  });

  return {
    enter: function () { paint(); load(); if (f) sheet.hidden = false; },
    leave: function () { sheet.hidden = true; },
    // Never pull new numbers in under an open sheet
    refresh: function () { if (!f) load(); },
    repaint: function () { close(); paint(); },
    signOut: function () { epoch++; busy = false; pend = null; data = null; err = false; view = 'now'; close(); root.innerHTML = ''; },
  };
};
