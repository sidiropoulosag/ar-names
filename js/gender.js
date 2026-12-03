// v54: optional gender on the profile (server 0.12.1). Used only so texts can say «ο Νίκος» / «η Μαρία»
// (and he/she/they, il/elle, er/sie). Never shown to other members as a label. Empty by default.
// Asked during first-run enrolment; existing members are asked once, gently (skippable);
// it can be changed anytime in Settings → Το προφίλ μου.
const ASK_KEY = 'ar-gender-asked';
const BLOCKING = ['setup', 'consentSheet', 'gate', 'langPick', 'people', 'helpSheet', 'enroll', 'privSheet', 'delSheet', 'tutSheet', 'tokSheet', 'nearAsk', 'bdayAsk'];
const VALS = ['m', 'f', 'x'];
const norm = (g) => (VALS.includes(g) ? g : '');

export function initGender({ $, api, cfg, serverOn, tr, toast, syncShot, loadHealth, earlierPending }) {
  let own = '', loaded = false, askP = null, askRetry = 0, saving = false;

  const isAsked = () => { try { return localStorage.getItem(ASK_KEY) === '1'; } catch (_) { return false; } };
  const markAsked = () => { try { localStorage.setItem(ASK_KEY, '1'); } catch (_) {} };
  const available = () => !!(serverOn() && cfg.url && cfg.token);
  const overlayOpen = (id) => {
    const e = $(id); if (!e) return false;
    if (id === 'langPick') return document.documentElement.classList.contains('need-lang');
    return !e.classList.contains('hidden');
  };
  const otherBlocking = () => BLOCKING.some(overlayOpen);

  function paint(root, value) {
    if (!root) return;
    for (const b of root.querySelectorAll('[data-g]')) {
      const on = b.dataset.g === value;
      b.classList.toggle('sel', on);
      b.setAttribute('aria-checked', String(on));
    }
  }
  function msg(t, bad) { const m = $('genMsg'); if (m) { m.textContent = t || ''; m.classList.toggle('err', !!bad); } }

  function renderPage() { paint($('genPick'), own); }

  async function load() {
    if (!available()) return;
    try {
      const me = await api.me();
      own = norm(me && me.gender);
      loaded = true;
      if (own) markAsked();
    } catch (_) {}
    renderPage();
    paint($('enGender'), own);
  }

  async function save(g, { fromAsk, fromEnroll } = {}) {
    g = norm(g);
    if (!g) { msg(tr('gen.need'), true); return false; }
    if (!available() && !fromEnroll) { msg(tr('gen.needServer'), true); return false; }
    if (fromEnroll && !available()) { own = g; paint($('enGender'), own); return true; }  // kept until createPerson
    if (saving) return false;
    saving = true;
    const out = fromAsk ? $('genAskMsg') : $('genMsg');
    if (out) { out.classList.remove('err'); out.textContent = tr('gen.saving'); }
    try {
      const r = await api.patchMe(cfg.personId, { gender: g });
      own = norm(r && r.gender) || g;
      loaded = true; markAsked();
      if (out) out.textContent = '';
      if (!fromAsk && !fromEnroll) msg(tr('gen.saved'));
      renderPage(); paint($('enGender'), own);
      return true;
    } catch (_) {
      if (out) { out.classList.add('err'); out.textContent = tr('gen.saveFail'); }
      return false;
    } finally { saving = false; }
  }

  function bindPick(root, opts) {
    if (!root || root._genBound) return;
    root._genBound = true;
    root.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-g]'); if (!b) return;
      ev.preventDefault();
      const g = b.dataset.g;
      paint(root, g);
      if (opts && opts.onPick) await opts.onPick(g);
    });
  }
  bindPick($('genPick'), { onPick: (g) => save(g) });
  bindPick($('enGender'), { onPick: (g) => { own = norm(g); paint($('enGender'), own); } });

  function hideAsk() { const sh = $('genAsk'); if (sh) sh.classList.add('hidden'); if (typeof syncShot === 'function') try { syncShot(); } catch (_) {} }
  function showAsk() {
    if (askP) return askP;
    const sh = $('genAsk'), skip = $('genAskNo');
    if (!sh || !skip) return Promise.resolve(false);
    const msgEl = $('genAskMsg'); if (msgEl) { msgEl.textContent = ''; msgEl.classList.remove('err'); }
    paint($('genAskPick'), '');
    skip.disabled = false;
    sh.classList.remove('hidden');
    if (typeof syncShot === 'function') try { syncShot(); } catch (_) {}
    askP = new Promise((resolve) => {
      const done = (v) => {
        hideAsk();
        skip.onclick = null;
        if ($('genAskPick')) $('genAskPick')._askHandler = null;
        askP = null; resolve(v);
      };
      skip.onclick = () => { markAsked(); done(false); };
      bindPick($('genAskPick'), { onPick: async (g) => {
        const ok = await save(g, { fromAsk: true });
        if (ok) { toast(tr('gen.askToast')); done(true); }
      } });
    });
    return askP;
  }

  async function maybeAsk() {
    if (isAsked() || askP) return false;
    if (!available()) {
      if (cfg.url && cfg.token && typeof loadHealth === 'function') { try { await loadHealth(); } catch (_) {} }
      if (!available()) return false;
    }
    if (typeof earlierPending === 'function' && earlierPending()) return false;
    if (!loaded) await load();
    if (own) { markAsked(); return false; }
    if (otherBlocking()) {
      if (!askRetry) askRetry = setTimeout(() => { askRetry = 0; maybeAsk(); }, 900);
      return false;
    }
    if (askRetry) { clearTimeout(askRetry); askRetry = 0; }
    return showAsk();
  }

  window.addEventListener('langchange', () => { renderPage(); });

  return {
    sync() {
      if (available()) { if (!loaded) load(); else renderPage(); }
    },
    load, renderPage, maybeAsk, markAsked, save, paint,
    enrollValue() { const b = $('enGender') && $('enGender').querySelector('[data-g].sel'); return norm(b && b.dataset.g) || norm(own); },
    get asked() { return isAsked(); }, get own() { return own; }, set own(v) { own = norm(v); },
    get asking() { return !!askP; }, get loaded() { return loaded; },
  };
}
