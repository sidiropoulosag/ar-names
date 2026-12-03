// v50: «Κοντινά μέλη» (server 0.11.0, feature 'nearby').
// A small badge «📍 3 κοντά» = how many OTHER members who also switched this on are within ~200 m. Only a number
// ever comes back from the server: no names, no map, no distance, no coordinates.
// OFF by default. Location permission is asked only when the member turns it on. The position is sent only while
// the app is open and visible (now, then about every minute); the server keeps it coarse, in memory only, for at
// most 10 minutes. Turning it off deletes it at once (if the phone is offline, the delete is retried).
const KEY = 'ar-nearby';          // localStorage: { pid, on } — tied to the profile, so a new profile starts OFF
const ASK_KEY = 'ar-nearby-asked';  // v51: the first-run / one-time question was answered (yes, no, or permission denied)
const BLOCKING = ['setup', 'consentSheet', 'gate', 'langPick', 'people', 'helpSheet', 'enroll', 'privSheet', 'delSheet', 'tutSheet', 'tokSheet', 'bdayAsk', 'genAsk'];
const EVERY_MS = 60000;           // heartbeat while visible
const MIN_GAP_MS = 20000;         // when the app becomes visible again: send at once, but not more often than this
const STALE_MS = 150000;          // a count older than this is hidden (we are offline / have no fix)
const POS_OPTS = { enableHighAccuracy: false, maximumAge: 30000, timeout: 15000 };

const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { return {}; } };
const save = (o) => { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (_) {} };

export function initNearby({ $, api, cfg, hasCap, serverOn, tr, toast, onBadgeTap, syncShot, loadHealth }) {
  let st = load();                  // { pid, on, del }
  let askP = null;                    // v51: the one-time question is open
  const isAsked = () => { try { return localStorage.getItem(ASK_KEY) === '1'; } catch (_) { return false; } };
  const markAsked = () => { try { localStorage.setItem(ASK_KEY, '1'); } catch (_) {} };
  const overlayOpen = (id) => {
    const e = $(id); if (!e) return false;
    if (id === 'langPick') return document.documentElement.classList.contains('need-lang');  // this sheet uses display:none, not .hidden
    return !e.classList.contains('hidden');
  };
  const otherBlocking = () => BLOCKING.some(overlayOpen);

  let count = 0, countAt = 0, lastSend = 0, busy = false, lastErr = '';
  const mine = () => st.pid != null && st.pid === cfg.personId;
  const available = () => serverOn() && hasCap('nearby') && cfg.personId != null;
  const active = () => available() && !!st.on && mine();

  function msg(t) { const m = $('nearMsg'); if (m) m.textContent = t || ''; }
  function render() {
    const fresh = active() && count > 0 && Date.now() - countAt < STALE_MS;
    const b = $('nearBadge');
    if (b) {
      b.classList.toggle('hidden', !fresh);
      if (fresh) {
        const n = count >= 99 ? '99+' : String(count);
        $('nearTxt').textContent = tr('near.badge', { n });
        b.setAttribute('aria-label', tr('near.badgeAria', { n }));
      }
    }
    const box = $('nearOn'); if (box) box.checked = active();
    const s = $('nearStatus');
    if (s) {
      if (!active()) s.textContent = '';
      else if (lastErr) s.textContent = lastErr;
      else if (!countAt) s.textContent = tr('near.looking');
      else s.textContent = count > 0 ? tr('near.now', { n: count >= 99 ? '99+' : count }) : tr('near.none');
    }
  }

  const getPos = () => new Promise((res, rej) => {
    if (!('geolocation' in navigator)) return rej({ code: -1 });
    navigator.geolocation.getCurrentPosition(res, rej, POS_OPTS);
  });

  async function sendDelete() {
    if (!st.del) return;
    try { await api.nearbyOff(); st = { ...st, del: false }; save(st); } catch (e) { /* retried at the next tick */ }
  }
  async function tick(force) {
    if (st.del && available()) sendDelete();
    if (!active() || document.hidden || busy) return;
    if (!force && Date.now() - lastSend < MIN_GAP_MS) return;
    busy = true;
    try {
      const p = await getPos();
      lastSend = Date.now();
      const r = await api.nearbyOn(p.coords.latitude, p.coords.longitude, p.coords.accuracy);
      if (!active()) { try { await api.nearbyOff(); } catch (_) {} return; }   // switched off while the request was running
      count = (r && r.count) || 0; countAt = Date.now(); lastErr = '';
    } catch (e) {
      if (e && e.code === 1) {                   // geolocation error 1 = permission denied (ApiError codes are strings)
        await setOn(false, tr('near.denied'));   // the permission was taken back in the phone settings
      } else if (e && typeof e.code === 'string') {
        lastErr = '';                            // server / network hiccup: the next minute tries again
      } else lastErr = tr('near.noFix');
    } finally { busy = false; render(); }
  }

  async function setOn(v, why) {
    if (v) {
      msg(''); lastErr = '';
      if (!available()) { msg(tr('near.needServer')); render(); return false; }
      if (!('geolocation' in navigator)) { msg(tr('near.unsupported')); render(); return false; }
      const box = $('nearOn'); if (box) box.disabled = true;
      try { await getPos(); }   // the browser asks for permission here, and only here
      catch (e) {
        if (box) box.disabled = false;
        msg(e && e.code === 1 ? tr('near.denied') : tr('near.noFix')); render(); return false;
      }
      if (box) box.disabled = false;
      st = { pid: cfg.personId, on: true, del: false }; save(st);
      count = 0; countAt = 0; lastSend = 0;
      render(); tick(true);
      return true;
    }
    st = { pid: st.pid, on: false, del: true }; save(st);
    count = 0; countAt = 0; lastErr = '';
    msg(why || ''); render();
    if (available()) await sendDelete();
    return false;
  }

  // wiring ------------------------------------------------------------------------------------------------
  const box = $('nearOn');
  if (box) box.addEventListener('change', async () => { box.checked = await setOn(box.checked); if (!box.checked && !$('nearMsg').textContent) msg(tr('near.offDone')); });
  const badge = $('nearBadge');
  if (badge) badge.addEventListener('click', () => { if (onBadgeTap) onBadgeTap(); });
  setInterval(() => tick(false), EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(false); });
  window.addEventListener('langchange', render);

  // v51: a simple one-time question — first-run after setup, or once for existing members who never answered
  function hideAsk() {
    const sh = $('nearAsk'); if (sh) sh.classList.add('hidden');
    if (typeof syncShot === 'function') try { syncShot(); } catch (_) {}
  }
  function showAsk() {
    if (askP) return askP;
    const sh = $('nearAsk'), yes = $('nearAskYes'), no = $('nearAskNo'), ok = $('nearAskOk'), msg = $('nearAskMsg'), btns = $('nearAskBtns');
    if (!sh || !yes || !no) return Promise.resolve(false);
    msg.textContent = '';
    ok.classList.add('hidden'); btns.classList.remove('hidden');
    yes.disabled = no.disabled = false;
    sh.classList.remove('hidden');
    if (typeof syncShot === 'function') try { syncShot(); } catch (_) {}
    setTimeout(() => { try { yes.focus({ preventScroll: true }); } catch (_) {} }, 50);
    askP = new Promise((resolve) => {
      const done = (on) => {
        hideAsk();
        yes.onclick = no.onclick = ok.onclick = null;
        askP = null;
        resolve(on);
      };
      const finishOff = (text) => {
        markAsked();
        msg.textContent = text || '';
        btns.classList.add('hidden'); ok.classList.remove('hidden');
        ok.onclick = () => done(false);
      };
      no.onclick = () => { markAsked(); done(false); };
      yes.onclick = async () => {
        yes.disabled = no.disabled = true;
        msg.textContent = tr('near.askWait');
        let on = false;
        try { on = await setOn(true); } catch (_) { on = false; }
        if (on) { markAsked(); toast(tr('near.askOnToast')); done(true); }
        else {
          const prev = ($('nearMsg') && $('nearMsg').textContent) || '';
          finishOff(prev === tr('near.denied') ? tr('near.askDenied') : tr('near.askNoFix'));
        }
      };
    });
    return askP;
  }

  let askRetry = 0;
  async function maybeAsk() {
    if (isAsked() || askP) return false;
    if (st.on && mine()) { markAsked(); return false; }   // already sharing — never nag
    if (!available()) {
      if (cfg.url && cfg.token && typeof loadHealth === 'function' && !hasCap('nearby')) {
        try { await loadHealth(); } catch (_) {}
      }
      if (!available()) return false;
    }
    if (isAsked() || (st.on && mine())) return false;
    if (otherBlocking()) {
      if (!askRetry) askRetry = setTimeout(() => { askRetry = 0; maybeAsk(); }, 800);
      return false;
    }
    if (askRetry) { clearTimeout(askRetry); askRetry = 0; }
    return showAsk();
  }

  const yes0 = $('nearAskYes'), no0 = $('nearAskNo'), ok0 = $('nearAskOk');
  // clicks are bound each time the sheet opens (showAsk); nothing to wire here

  return {
    // called when the server/profile info changes (syncServerUi): show or hide the page, restart sharing after a reload
    sync() {
      const ok = available();
      for (const el of document.querySelectorAll('#people .near-only')) el.classList.toggle('hidden', !hasCap('nearby'));
      if (!mine() && st.on) { st = { pid: st.pid, on: false, del: false }; save(st); }   // another profile: starts OFF
      render();
      if (ok) { if (st.del) sendDelete(); if (active() && !countAt) tick(true); }
    },
    render, tick, setOn, maybeAsk, markAsked,
    get on() { return active(); }, get count() { return count; }, get pending() { return !!st.del; }, get asked() { return isAsked(); }, get asking() { return !!askP; },
  };
}
