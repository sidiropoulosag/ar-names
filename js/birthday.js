// v53: «Γενέθλια» (server 0.12.0, feature 'birthdays'). Everything here is OPT-IN:
//  • in Settings → Γενέθλια a member can enter day + month (never a year) and choose to share it; empty + off by default; delete anytime
//  • a one-time gentle question (like the nearby one), skippable
//  • when you recognise a member whose birthday is today and who chose to share it, a small card appears at the BOTTOM
//    of the screen with a little confetti (never above the head); at most once per person per day
//  • once a day on open, a subtle card lists who has a birthday today (only members who opted in)
// The server never sends anyone's birth date to other people: only «birthday today» flags and names.
const ASK_KEY = 'ar-bday-asked';     // the one-time question was answered (save or «not now»)
const SEEN_KEY = 'ar-bday-seen';     // { d:'YYYY-MM-DD', ids:[...], list:true } — what was already celebrated today (this device)
const BLOCKING = ['setup', 'consentSheet', 'gate', 'langPick', 'people', 'helpSheet', 'enroll', 'privSheet', 'delSheet', 'tutSheet', 'tokSheet', 'nearAsk', 'genAsk'];
const SHOW_MS = 6500;
const CONFETTI = ['#ffd166', '#ef476f', '#06d6a0', '#4cc9f0', '#f78c6b', '#c77dff'];

const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const loadSeen = () => {
  try { const o = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); if (o && o.d === today()) return { d: o.d, ids: Array.isArray(o.ids) ? o.ids : [], list: !!o.list }; } catch (_) {}
  return { d: today(), ids: [], list: false };
};
const saveSeen = (o) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(o)); } catch (_) {} };

export function initBirthday({ $, api, cfg, hasCap, flagOn, serverOn, tr, toast, locale, syncShot, loadHealth, nearbyPending }) {
  let own = { set: false, day: null, month: null, share: false };
  let loaded = false, askP = null, askRetry = 0, hideT = 0, listRetry = 0;
  const queue = [];
  const startedNearbyOpen = () => !nearbyPending || !nearbyPending();   // the nearby question is not waiting for an answer
  const isAsked = () => { try { return localStorage.getItem(ASK_KEY) === '1'; } catch (_) { return false; } };
  const markAsked = () => { try { localStorage.setItem(ASK_KEY, '1'); } catch (_) {} };
  const available = () => !!(serverOn() && cfg.url && cfg.token && hasCap('birthdays') && flagOn('birthdays'));
  const overlayOpen = (id) => {
    const e = $(id); if (!e) return false;
    if (id === 'langPick') return document.documentElement.classList.contains('need-lang');
    return !e.classList.contains('hidden');
  };
  const otherBlocking = () => BLOCKING.some(overlayOpen);

  // ---- date pickers (month names in the app language) ----
  function fillPickers(dayEl, monEl) {
    if (!dayEl || !monEl) return;
    if (!dayEl.options.length) {
      dayEl.add(new Option(tr('bday.day'), ''));
      for (let i = 1; i <= 31; i++) dayEl.add(new Option(String(i), String(i)));
    }
    const keep = monEl.value;
    monEl.innerHTML = '';
    monEl.add(new Option(tr('bday.month'), ''));
    for (let m = 0; m < 12; m++) {
      let name = String(m + 1);
      try { name = new Date(2000, m, 1).toLocaleDateString(locale(), { month: 'long' }); } catch (_) {}
      monEl.add(new Option(name, String(m + 1)));
    }
    monEl.value = keep;
    dayEl.options[0].textContent = tr('bday.day');
  }
  const validDate = (d, m) => d >= 1 && d <= 31 && m >= 1 && m <= 12 && d <= new Date(2000, m, 0).getDate();

  // ---- settings page ----
  function msg(t, bad) { const m = $('bdayMsg'); if (m) { m.textContent = t || ''; m.classList.toggle('err', !!bad); } }
  function renderPage() {
    fillPickers($('bdayDay'), $('bdayMon'));
    const d = $('bdayDay'), m = $('bdayMon'), sh = $('bdayShare');
    if (document.activeElement !== d && document.activeElement !== m) { d.value = own.set ? String(own.day) : ''; m.value = own.set ? String(own.month) : ''; }
    if (document.activeElement !== sh) sh.checked = own.set && own.share;
    const st = $('bdayStatus');
    if (st) st.textContent = !own.set ? tr('bday.statusNone') : (own.share ? tr('bday.statusShared') : tr('bday.statusPrivate'));
    const del = $('bdayDel'); if (del) del.classList.toggle('hidden', !own.set);
  }
  async function load() {
    if (!available()) return;
    try { const r = await api.birthdayGet(); own = { set: !!r.set, day: r.day, month: r.month, share: !!r.share }; loaded = true; } catch (_) {}
    renderPage();
  }
  async function save(fromAsk) {
    const d = +($(fromAsk ? 'bdayAskDay' : 'bdayDay').value), m = +($(fromAsk ? 'bdayAskMon' : 'bdayMon').value);
    const share = fromAsk ? true : $('bdayShare').checked;
    const out = fromAsk ? $('bdayAskMsg') : $('bdayMsg');
    if (!validDate(d, m)) { out.textContent = tr('bday.needDate'); out.classList.add('err'); return false; }
    out.classList.remove('err'); out.textContent = tr('bday.saving');
    try {
      const r = await api.birthdaySet(d, m, share);
      own = { set: !!r.set, day: r.day, month: r.month, share: !!r.share }; loaded = true;
      out.textContent = '';
      if (!fromAsk) msg(share ? tr('bday.savedShared') : tr('bday.savedPrivate'));
      renderPage();
      return true;
    } catch (e) {
      out.classList.add('err');
      out.textContent = e && e.code === 'feature_off' ? tr('bday.off') : tr('bday.saveFail');
      return false;
    }
  }
  async function remove() {
    msg(tr('bday.saving'));
    try { const r = await api.birthdayDelete(); own = { set: !!r.set, day: r.day, month: r.month, share: !!r.share }; msg(tr('bday.deleted')); renderPage(); }
    catch (_) { msg(tr('bday.saveFail'), true); }
  }
  $('bdaySave') && ($('bdaySave').onclick = () => save(false));
  $('bdayDel') && ($('bdayDel').onclick = remove);
  $('bdayShare') && $('bdayShare').addEventListener('change', () => {
    if ($('bdayShare').checked && !validDate(+$('bdayDay').value, +$('bdayMon').value)) { msg(tr('bday.needDate'), true); $('bdayShare').checked = false; }
    else if (own.set) save(false);          // changing only the switch saves at once
  });

  // ---- the one-time question ----
  function hideAsk() { const sh = $('bdayAsk'); if (sh) sh.classList.add('hidden'); if (typeof syncShot === 'function') try { syncShot(); } catch (_) {} }
  function showAsk() {
    if (askP) return askP;
    const sh = $('bdayAsk'), yes = $('bdayAskYes'), no = $('bdayAskNo');
    if (!sh || !yes || !no) return Promise.resolve(false);
    fillPickers($('bdayAskDay'), $('bdayAskMon'));
    $('bdayAskMsg').textContent = ''; $('bdayAskMsg').classList.remove('err');
    yes.disabled = no.disabled = false;
    sh.classList.remove('hidden');
    if (typeof syncShot === 'function') try { syncShot(); } catch (_) {}
    askP = new Promise((resolve) => {
      const done = (v) => { hideAsk(); yes.onclick = no.onclick = null; askP = null; resolve(v); };
      no.onclick = () => { markAsked(); done(false); };
      yes.onclick = async () => {
        yes.disabled = no.disabled = true;
        const ok = await save(true);
        yes.disabled = no.disabled = false;
        if (ok) { markAsked(); toast(tr('bday.askToast')); done(true); }
      };
    });
    return askP;
  }
  async function maybeAsk() {
    if (isAsked() || askP) return false;
    if (!available()) {
      if (cfg.url && cfg.token && typeof loadHealth === 'function' && !hasCap('birthdays') && flagOn('birthdays')) { try { await loadHealth(); } catch (_) {} }
      if (!available()) return false;
    }
    if (!startedNearbyOpen()) return false;                       // one question at a time: the nearby one comes first
    if (!loaded) await load();
    if (own.set) { markAsked(); return false; }                   // already answered in Settings
    if (otherBlocking()) {
      if (!askRetry) askRetry = setTimeout(() => { askRetry = 0; maybeAsk(); }, 900);
      return false;
    }
    if (askRetry) { clearTimeout(askRetry); askRetry = 0; }
    return showAsk();
  }

  // ---- the card at the bottom ----
  function confetti(box) {
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.innerHTML = '';
    if (reduced) return;
    for (let i = 0; i < 26; i++) {
      const s = document.createElement('i');
      s.style.left = Math.round(2 + Math.random() * 96) + '%';
      s.style.background = CONFETTI[i % CONFETTI.length];
      s.style.animationDelay = (Math.random() * 1.4).toFixed(2) + 's';
      s.style.animationDuration = (2.4 + Math.random() * 1.8).toFixed(2) + 's';
      s.style.setProperty('--dx', Math.round((Math.random() - 0.5) * 90) + 'px');
      s.style.setProperty('--rot', Math.round(180 + Math.random() * 540) + 'deg');
      s.style.width = (6 + Math.random() * 5).toFixed(0) + 'px'; s.style.height = (9 + Math.random() * 7).toFixed(0) + 'px';
      box.appendChild(s);
    }
  }
  function visible() { const el = $('bdayCard'); return !!el && !el.classList.contains('hidden'); }
  function show(item) {
    const el = $('bdayCard'); if (!el || !item) return;
    clearTimeout(hideT);
    el.classList.remove('out', 'hidden');
    $('bdayCardTxt').textContent = item.text;
    confetti($('bdayConf'));
    hideT = setTimeout(close, SHOW_MS);
  }
  function close() {
    const el = $('bdayCard'); if (!el) return;
    clearTimeout(hideT);
    const next = () => { el.classList.add('hidden'); el.classList.remove('out'); const n = queue.shift(); if (n) setTimeout(() => show(n), 250); };
    if (el.classList.contains('hidden')) { const n = queue.shift(); if (n) show(n); return; }
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return next();
    el.classList.add('out'); hideT = setTimeout(next, 350);
  }
  $('bdayCard') && ($('bdayCard').onclick = close);
  function enqueue(item) { if (visible()) queue.push(item); else show(item); }

  // A recognised member (called from the camera loop): once per person per day, only when the server flagged it.
  function noteFace(pid, name, isSelf, g) {
    if (!pid || !flagOn('birthdays') || !hasCap('birthdays')) return false;
    const seen = loadSeen(), id = isSelf ? 'me' : String(pid);
    if (seen.ids.includes(id)) return false;
    seen.ids.push(id); saveSeen(seen);
    enqueue({ text: isSelf ? tr('bday.self', { n: name || cfg.name || '' }) : tr('bday.card', { n: name || '?', g: g || '' }) });
    return true;
  }

  // Once a day on open: a gentle list of members who have their birthday today (opted-in only).
  async function maybeOpenCard() {
    if (!available()) return false;
    const seen = loadSeen();
    if (seen.list) return false;
    if (otherBlocking() || askP) { if (!listRetry) listRetry = setTimeout(() => { listRetry = 0; maybeOpenCard(); }, 2500); return false; }
    let r;
    try { r = await api.birthdaysToday(); } catch (_) { return false; }
    const s2 = loadSeen(); s2.list = true; saveSeen(s2);
    if (!r || !r.enabled) return false;
    const rows = (r.people || []).filter((p) => p && p.name);
    if (r.mine) { enqueue({ text: tr('bday.self', { n: cfg.name || '' }) }); const s3 = loadSeen(); if (!s3.ids.includes('me')) { s3.ids.push('me'); saveSeen(s3); } }
    if (rows.length) {
      const shown = rows.slice(0, 3).map((p) => tr('bday.who', { n: p.name, g: p.gender || '' })).join(', ') + (rows.length > 3 ? ' ' + tr('bday.more', { k: rows.length - 3 }) : '');
      enqueue({ text: tr('bday.list', { n: shown }) });
    }
    return !!(r.mine || rows.length);
  }

  window.addEventListener('langchange', () => { renderPage(); fillPickers($('bdayAskDay'), $('bdayAskMon')); });

  return {
    sync() {
      const rows = document.querySelectorAll('[data-go="bday"]');
      for (const r of rows) r.classList.toggle('hidden', !available());
      if (available()) { if (!loaded) load(); else renderPage(); }
      else if (!flagOn('birthdays')) { clearTimeout(hideT); const el = $('bdayCard'); if (el) el.classList.add('hidden'); queue.length = 0; hideAsk(); }
    },
    load, renderPage, maybeAsk, maybeOpenCard, noteFace, show, close, available,
    get asked() { return isAsked(); }, get own() { return own; }, get asking() { return !!askP; }, get visible() { return visible(); },
  };
}
