import { Detector } from './detector.js';
import { Embedder } from './embedder.js';
import { Labels3D } from './labels3d.js';
import { Gallery, Tracker, identQuality, THR_FLOOR, clearIdentity, IDENT_MIN_PX, UNK, unrecMs } from './tracker.js';
import * as db from './db.js';
import * as server from './server.js';
import { ChimeRounds, unlockAudio, resumeAudio, audioState, chimeStats, playShutter, playPing, playChime } from './chime.js';
import { LookPreview, lookStats } from './lookpreview.js';
import { PING_EMOJI, GREET_EMOJI, PING_TEXT_MAX, CardQueue, sendTitle } from './pings.js';
import { achievements } from './achievements.js';
import { FILTERS, filterInfo, seasonNow, filterLabel } from './filters.js';
import { OBJECTS, objectInfo, DEFAULT_OBJECT, assetUrl } from './objects3d.js';
import { ortInfo, ORT_1T_KEY, IOS } from './ort.js';
import { t as tr, setLang, getLang, savedLang, guessLang, applyI18n, locale, dict as I18N, LANGS } from './i18n.js';
import { initV34 } from './v34.js';
import { initAccount } from './account.js';
import { initOnboard } from './onboard.js';
import { createGate } from './gate.js';
import { initNearby } from './nearby.js';
import { flagOn, noteFlags, applyFlags } from './features.js';   // v53: feature switches (server 0.12.0)
import { initBirthday } from './birthday.js';
import { initGender } from './gender.js';
import { orient } from './orient.js';   // v56: how the phone is held (sensors), works with auto-rotate off
let v34 = null;
let gender = null;     // v54: grammar-only gender (js/gender.js)
let birthday = null;   // v53: «Γενέθλια» (js/birthday.js)
let nearby = null;   // v50: «Κοντινά μέλη» (js/nearby.js)
let onboard = null;   // v38 guided first-time setup (js/onboard.js)
let account = null;   // v37 «Λογαριασμός» (js/account.js)
let gate = null;      // v44 sign-in screen at the very start (js/gate.js)
let dispMulti = false, dispDirty = false;   // «Τι δείχνω»: 2 choices allowed (0.4.0) / unsaved edits

const $ = (id) => document.getElementById(id);
const video = $('video'), overlay = $('overlay'), guide = $('guide');
const gctx = guide.getContext('2d');
const settings = db.loadSettings();
const detector = new Detector(), embedder = new Embedder();
const labels = new Labels3D(overlay);
const FONT_URL = new URL('../fonts/dejavu_sans_bold_greek.typeface.json', import.meta.url).href;
const frameCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(2, 2) : document.createElement('canvas');
const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });
const gallery = new Gallery();
const tracker = new Tracker(gallery, settings);
const stats = { fps: 0, det: 0, emb: 0, embN: 0, faces: 0, frames: 0, lastT: 0, detSamples: [], embSamples: [], renderSamples: [] };
const chimes = new ChimeRounds();
let facing = 'environment', stream = null, mode = 'scan', ready = false;
const cfg = server.loadCfg();
const api = new server.Api(cfg);
window.__ar = { ortInfo, IOS, cfg, api, get srv() { return srv; }, srvOrder: (...a) => srvOrder(...a), renderWhy: (...a) => renderWhy(...a), get srvLimits() { return { batch: srvBatch(), max: SRV_MAX_FACES, interval: srvInterval() }; }, get caps() { return caps; }, get adv() { return adv; }, tracker, detector, embedder, labels, stats, settings, gallery, chimes, chime: chimeStats, get mode() { return mode; }, get fam() { return fam; }, get ready() { return ready; }, db, openEnroll: (...a) => openEnroll(...a) };

// v27: every text comes from i18n.js. tr(key, params) = text now; lt(key, params) = "lazy" text: setText / setStatus /
// setMsg remember it and rewrite it when the language changes (Settings), so nothing stays in the old language.
const lt = (k, p) => () => tr(k, p);
const dynText = new Map();   // element -> () => string
function setText(el, v) {
  if (typeof v === 'function') { dynText.set(el, v); el.textContent = v(); }
  else { dynText.delete(el); el.textContent = v; }
}
function setStatus(t) { setText($('status'), t); }

// ---------- v23: saved messages history (on this device only) ----------
// Every message saved with «Αποθήκευση» is remembered (deduped, most recent first, max 30). Under each message
// field: «🕘 Αποθηκευμένα (n)» opens the list; tap a message to put it in the field, «🗑️» removes it.
const MSG_HIST_KEY = 'ar-names-msg-history', MSG_HIST_MAX = 30;
function msgHistLoad() {
  try { const a = JSON.parse(localStorage.getItem(MSG_HIST_KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.trim()) : []; }
  catch (_) { return []; }
}
function msgHistSave(a) { try { localStorage.setItem(MSG_HIST_KEY, JSON.stringify(a.slice(0, MSG_HIST_MAX))); } catch (_) {} }
const msgKey = (t) => t.trim().replace(/\s+/g, ' ').toLocaleLowerCase('el');
function msgHistAdd(...texts) {   // later arguments end up first
  let a = msgHistLoad();
  for (const raw of texts) {
    const t = (raw || '').trim(); if (!t) continue;
    a = [t, ...a.filter((x) => msgKey(x) !== msgKey(t))];
  }
  msgHistSave(a); renderMsgHist();
}
function msgHistDel(t) { msgHistSave(msgHistLoad().filter((x) => x !== t)); renderMsgHist(); }
const msgHistOpen = new Set();
function renderMsgHist() {
  const list = msgHistLoad();
  for (const box of document.querySelectorAll('.msg-hist')) {
    const field = $(box.dataset.for), open = msgHistOpen.has(box.dataset.for) && list.length > 0;
    box.classList.toggle('hidden', !list.length);
    box.replaceChildren();
    if (!list.length) continue;
    const tg = document.createElement('button'); tg.type = 'button'; tg.className = 'mh-toggle';
    tg.textContent = tr('mh.toggle', { n: list.length, arrow: open ? '▴' : '▾' });
    tg.setAttribute('aria-expanded', String(open));
    tg.onclick = () => { open ? msgHistOpen.delete(box.dataset.for) : msgHistOpen.add(box.dataset.for); renderMsgHist(); };
    box.appendChild(tg);
    if (!open) continue;
    const ul = document.createElement('ul'); ul.className = 'mh-list';
    for (const t of list) {
      const li = document.createElement('li');
      const pick = document.createElement('button'); pick.type = 'button'; pick.className = 'mh-pick'; pick.textContent = t; pick.title = tr('mh.use');
      pick.onclick = () => {
        field.value = t; dispDirty = true;
        field.dispatchEvent(new Event('input', { bubbles: true }));   // same as typing: ticks the item, updates the preview
        msgHistOpen.delete(box.dataset.for); renderMsgHist();
      };
      const del = document.createElement('button'); del.type = 'button'; del.className = 'mh-del'; del.textContent = '🗑️';
      del.setAttribute('aria-label', tr('mh.delAria')); del.title = tr('mh.del');
      del.onclick = () => msgHistDel(t);
      li.append(pick, del); ul.appendChild(li);
    }
    box.appendChild(ul);
  }
}
window.__ar.msgHist = { load: msgHistLoad, add: msgHistAdd, del: msgHistDel, render: renderMsgHist };

// ---------- advanced mode (hidden): tap «Ρυθμίσεις» 7 times ----------
// Normal users never see the server address, the token or the names of people who are not online.
let adv = localStorage.getItem('ar-names-adv') === '1';
// v32: privacy / consent / report-block / delete sheets (camera + pings + update reload pause while one is open)
const V32_SHEETS = ['modSheet', 'privSheet', 'consentSheet', 'delSheet', 'helpSheet', 'tutSheet', 'askSheet', 'emViewSheet', 'waitSheet', 'metSheet', 'memImgSheet', 'nearAsk', 'bdayAsk', 'genAsk'];
const CONSENT_KEY = 'ar-names-consent', CONSENT_ASKED_KEY = 'ar-names-consent-asked', INVITE_KEY = 'ar-names-invite', DEVICE_KEY = 'ar-names-device';
function applyAdv() { document.body.classList.toggle('adv', adv); }
applyAdv();
{
  let taps = 0, first = 0;
  $('setTitle').addEventListener('click', () => {
    const now = Date.now();
    if (now - first > 4000) { taps = 0; first = now; }
    if (++taps < 7) return;
    taps = 0; adv = !adv; adv ? localStorage.setItem('ar-names-adv', '1') : localStorage.removeItem('ar-names-adv');
    applyAdv();
    const n = $('advNote'); n.textContent = tr(adv ? 'set.advOn' : 'set.advOff');
    n.classList.remove('hidden'); setTimeout(() => n.classList.add('hidden'), 3000);
    renderPeople(); if (cfg.url) refreshServer(); else syncServerUi();
  });
}
// Server error in words a normal user understands (no "token", no addresses).
function errMsg(e) {
  if (!adv && e && (e.code === 'bad_token' || e.code === 'auth_required')) return tr('srv.errProfile');
  if (!adv && e && (e.code === 'offline' || e.code === 'timeout')) return tr('srv.errOffline');
  return server.errEl(e);
}

// ---------- server capabilities (from /health) ----------
// 0.3.0+: features ['display','presence']; older servers have no 'features' -> message only, no online list.
let caps = null; // null = unknown, else { version, features:Set }
let srvHealth = null;   // v32: last /health answer (enroll_mode, consent_version)
function noteHealth(h) {
  caps = { version: h.version || '', features: new Set(h.features || []) }; srvHealth = h;
  const flagsChanged = noteFlags(h);   // v53: which optional features the administrator switched off
  try { syncMenu(); if (account) account.render(); } catch (_) {}   // v37: the «Λογαριασμός» row / buttons
  if (nearby) { try { nearby.sync(); } catch (_) {} }   // v50: the server's features are known now -> resume sharing if it was on
  if (birthday) { try { birthday.sync(); } catch (_) {} }
  if (gender) { try { gender.sync(); } catch (_) {} }
  if (flagsChanged) { try { onFlagsChanged(); } catch (_) {} }
  return h;
}
const hasCap = (f) => !!(caps && caps.features.has(f));
// v53: the switches are read at start (/health), every 5 minutes while the app is open, and when it comes back to the screen.
// A switched-off feature disappears from the menus and its network calls stop (nearby sends, pings, birthdays...).
let flagsAt = 0;
async function pollFlags(force) {
  if (!cfg.url || !serverOn() || document.hidden) return;
  if (!force && Date.now() - flagsAt < 4 * 60 * 1000) return;
  flagsAt = Date.now();
  try { noteHealth(await api.health(5000)); } catch (_) { /* offline: the last known switches stay */ }
}
setInterval(() => pollFlags(false), 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollFlags(false); });
function onFlagsChanged() {
  applyFlags();
  try { if (!flagOn('screenshot')) syncShot(); } catch (_) {}
  try { syncMenu(); renderFiltPick(); if (!$('helpSheet').classList.contains('hidden')) buildHelp($('helpSearch').value); } catch (_) {}
  try { for (const t of tracker.tracks) if (t.srv) { t.objectId = flagOn('objects3d') ? t.objectId : ''; if (!flagOn('filters')) t.filterId = ''; if (!flagOn('text_styles')) t.style = 'bold'; } } catch (_) {}
}
applyFlags();
// presence heartbeat: tells the server "I'm here" so others see me as online (recognition calls count too)
setInterval(() => {
  if (!document.hidden && cfg.url && cfg.token && hasCap('presence')) api.presence().catch(() => {});
}, 60000);

// ---------- boot ----------
// v23: if the camera permission is already granted (2nd start onwards), the camera opens by itself — no tap on
// «Άνοιγμα κάμερας». Permissions API where it knows 'camera' (Chrome/Android, Safari 16+); elsewhere we remember in
// localStorage that the camera started successfully once and try. Any failure -> the normal button.
const CAM_OK_KEY = 'ar-names-cam-ok';
async function cameraAlreadyAllowed() {
  try {
    if (navigator.permissions && navigator.permissions.query) {
      const st = (await navigator.permissions.query({ name: 'camera' })).state;
      window.__ar.camPerm = st;
      if (st === 'granted') return true;
      if (st === 'denied') { localStorage.removeItem(CAM_OK_KEY); return false; }
      // v26 iOS Safari: often answers 'prompt' even after the camera was allowed (the grant is per visit unless the
      // site setting says «Allow»). The camera worked here before -> open it by itself; iOS asks again if it must.
      return IOS && localStorage.getItem(CAM_OK_KEY) === '1';
    }
  } catch (_) { /* 'camera' not a known permission name here -> fallback */ }
  window.__ar.camPerm = 'unknown';
  return localStorage.getItem(CAM_OK_KEY) === '1';
}
const camAllowedP = (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) ? cameraAlreadyAllowed() : Promise.resolve(false);
function showStartButton(err) {
  $('start').classList.remove('hidden');
  $('btnStart').disabled = false; setText($('btnStart'), lt(firstRun.on ? 'start.first' : 'start.open'));
  if (err) setText($('loadErr'), err);
}
// the chime's AudioContext still needs a user gesture: unlock it on the first touch/click after an auto-start
function unlockAudioOnFirstTouch() {
  const evs = ['pointerdown', 'touchstart', 'click', 'keydown'];
  const h = () => { unlockAudio(); evs.forEach((e) => document.removeEventListener(e, h, true)); };
  evs.forEach((e) => document.addEventListener(e, h, { capture: true, passive: true }));
}
// v26 iOS: the AudioContext becomes 'suspended' / 'interrupted' after a call, Siri or the app going to the background;
// any later touch resumes it (only if it was unlocked once by a user gesture)
for (const ev of ['touchend', 'pointerdown']) document.addEventListener(ev, resumeAudio, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) resumeAudio(); });
window.__ar.audioState = audioState;

// v26: ask the browser to keep IndexedDB/localStorage (iOS Safari may otherwise clear site data after weeks unused)
try { navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {}); } catch (_) {}
// v26 perf: iOS without WASM threads (or a slow phone) -> smaller detector input, fewer faces per server batch,
// a local embedding every 2nd frame. Also switched on automatically when detection is measured slow.
const perf = { slow: false, auto: false, frame: 0 };
window.__ar.perf = perf;
async function boot() {
  try {
    setStatus(lt('status.loadingModels'));
    camAllowedP.then((ok) => { if (ok && !ready) setText($('btnStart'), lt('start.loadingAuto')); });
    const t0 = performance.now();
    const inits = Promise.all([detector.init(settings.maxFaces), embedder.init(), labels.init(FONT_URL)]);
    // v26: a multi-threaded WASM start that fails (or hangs, see ort.js) -> reload once and retry; if it fails again,
    // remember «1 thread» on this device (7 days) and reload once more
    const FB = 'ar-names-ort-fallback';
    try { await inits; try { sessionStorage.removeItem(FB); } catch (_) {} }
    catch (e) {
      let fb = null; try { fb = sessionStorage.getItem(FB); } catch (_) {}
      if (ortInfo.threads > 1 && fb !== '2') {
        console.warn('threaded WASM start failed (' + (fb ? 'again -> 1 thread' : 'retry') + ')', e);
        try { sessionStorage.setItem(FB, fb ? '2' : '1'); if (fb) localStorage.setItem(ORT_1T_KEY, String(Date.now())); } catch (_) {}
        location.reload(); return;
      }
      throw e;
    }
    perf.slow = ortInfo.threads <= 1;
    stats.loadMs = Math.round(performance.now() - t0);
    stats.delegate = detector.delegate;
    await reloadPeople();
    refreshFamily();
    setStatus(lt('status.ready'));
    // v30: first run -> the welcome decides: «📸 Φωτογράφισέ με τώρα» = camera + enrolment, «Μόνο να δω πρώτα» = camera
    // v44: nothing opens before the sign-in screen is done (no screen = already signed in, or the server has no sign-in)
    const g = gate ? await gate.done : {};
    window.__ar.gateResult = g;
    // a new account -> the photo setup + guide; an account with a profile (restored / linked) -> straight to the camera
    if (g.newAccount || (!g.signedIn && await welcomeP === 'first')) { setFirstRunCard(true); showStartButton(); return; }   // v38: «📸 Ξεκινάμε» = camera + the guided photo setup
    await consentUpdateMaybe();   // v32: once, for people who enrolled before the consent question (never over the camera)
    await runAsks();   // v51: existing members who never answered the nearby question; v53: then (next time) the birthday one
    setTimeout(() => { if (birthday) birthday.maybeOpenCard(); }, 3500);   // v53: once a day, a gentle «birthdays today» card
    const auto = new URLSearchParams(location.search).has('autostart') || await camAllowedP || !!(g.signedIn && g.now);   // after a sign-in just now: try the camera at once (the button shows if the browser wants a tap)
    if (auto && !camStarting && !ready) {
      window.__ar.autoStarted = true;
      $('btnStart').disabled = true; setText($('btnStart'), lt('start.opening'));
      unlockAudioOnFirstTouch();
      start({ auto: true });
    } else if (!camStarting && !ready) showStartButton();
  } catch (e) {
    console.error(e);
    { const m = String(e && e.message || e); setText($('loadErr'), () => tr('start.loadErr', { e: m })); }
  }
}

let camStarting = false;
async function start(opts = {}) {
  if (camStarting || ready) return;   // never start twice (auto-start + tap)
  camStarting = true;
  $('btnStart').disabled = true;
  if (!opts.auto) $('start').classList.add('hidden');
  try {
    await openCamera(facing);
  } catch (e) {
    console.warn('camera start failed', e);
    camStarting = false;
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) localStorage.removeItem(CAM_OK_KEY);
    { const m = String(e && (e.message || e.name) || e); showStartButton(opts.auto ? '' : () => tr('start.camErr', { e: m })); }
    window.__ar.camError = String(e && (e.name || e.message) || e);
    return;
  }
  localStorage.setItem(CAM_OK_KEY, '1');
  setText($('loadErr'), '');
  $('start').classList.add('hidden');
  stats.camStart = performance.now();
  ready = true;
  camStarting = false;
  loop();
  if (firstRun.on) {   // v38: first run -> straight into the photo setup (name + photos), then object / text / ready
    firstRun.on = false; welcomeSeen();
    if (firstRun.enroll && mode === 'scan' && !hasOwnProfile()) openEnroll();
  }
}

// v58: ask for Full HD (falls back by itself to what the camera has). A face 3-4 m away is ~1.5x more pixels than at 1280x720,
// so the recogniser gets a real picture instead of a blown-up blur. The detector still runs on a downscaled copy (same speed);
// only the face crop comes from the full frame. A phone that turns out slow goes back to 1280x720 by itself.
const CAM_HI = { w: 1920, h: 1080 }, CAM_LO = { w: 1280, h: 720 };
let camRes = (() => { try { return localStorage.getItem('ar-cam-lo') === '1' ? CAM_LO : CAM_HI; } catch (_) { return CAM_HI; } })();
async function camDowngrade() {
  if (camRes === CAM_LO || !stream) return;
  camRes = CAM_LO; try { localStorage.setItem('ar-cam-lo', '1'); } catch (_) {}
  const tr0 = stream.getVideoTracks()[0];
  try { await tr0.applyConstraints({ width: { ideal: CAM_LO.w }, height: { ideal: CAM_LO.h }, frameRate: { ideal: 30 } }); } catch (_) {}
}
window.__ar.cam = { get res() { return camRes; }, downgrade: camDowngrade, settings: () => (stream ? stream.getVideoTracks()[0].getSettings() : null) };
// v58: recogniser input for one tracked face: a small face gets its landmarks again from a zoomed look (detector.refine)
const REC = { refine: true, refinePx: 80, confirmGap: 0 };   // v59: confirmGap = least ms between the two agreeing answers of a name
window.__ar.rec = REC;
// v58: «come a little closer» — only when a face has stayed «?» for a few seconds because it is too small to be
// recognised at all (below the size floor), and only now and then.
const closer = { last: -1e9, n: 0 };
function closerHint(tracks, now) {
  if (closer.n >= 3 || now - closer.last < 60000) return;
  if (!(gallery.people.length || serverOn())) return;
  if (tracks.some((t) => t.label)) return;
  const far = tracks.find((t) => !t.label && t.missed === 0 && t.wpx < IDENT_MIN_PX && t.wpx >= 18 && unrecMs(t, now) > UNK.delay + 1000);   // v59: only after the «?» would have shown for a second
  if (!far) return;
  closer.last = now; closer.n++; toast(tr('rec.closer'));
}
window.__ar.closer = closer;
window.__ar.unk = UNK;
async function embedTrack(t, vw, vh) {
  let kps = t.kps;
  if (REC.refine && t.det && t.wpx < REC.refinePx) { const f = await detector.refine(frameCanvas, vw, vh, t.det, REC.refinePx); if (f.refined) { kps = f.kps; stats.refined = (stats.refined || 0) + 1; } }
  return embedder.run(embedder.crop(frameCanvas, kps, vw, vh));
}

async function openCamera(f) {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  facing = f;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false,
      video: { facingMode: { ideal: f }, width: { ideal: camRes.w }, height: { ideal: camRes.h }, frameRate: { ideal: 30 } } });
  } catch (e) {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
  }
  video.srcObject = stream;
  await video.play().catch(() => {});
  await new Promise((r) => (video.readyState >= 2 ? r() : video.addEventListener('loadeddata', r, { once: true })));
  const s = stream.getVideoTracks()[0].getSettings();
  const mirror = (s.facingMode || f) === 'user';
  video.classList.toggle('mirror', mirror);
  labels.mirror = mirror;
  tracker.tracks = [];
  clearFaceOverlays();
  resize();
}

// v56: the size the PERSON sees. With the phone sideways and the screen not rotated by the system, #ui is turned as a whole
// (see orient.js / app.css) and everything is laid out in the turned, landscape-shaped box.
function viewSize() { return orient.size(); }
function applyView() {
  const { W, H, sw, sh } = viewSize(), r = orient.rot, root = document.documentElement;
  root.classList.toggle('rot', !!r); root.classList.toggle('rot90', r === 90); root.classList.toggle('rot270', r === 270);
  if (r) { root.style.setProperty('--ew', W + 'px'); root.style.setProperty('--eh', H + 'px'); root.style.setProperty('--sw', sw + 'px'); root.style.setProperty('--sh', sh + 'px'); }
  else for (const k of ['--ew', '--eh', '--sw', '--sh']) root.style.removeProperty(k);
}
function resize() {
  applyView();
  const { W, H } = viewSize();
  labels.resize(W, H);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  guide.width = W * dpr; guide.height = H * dpr; gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
// v55/v56: rotating the phone (by the system or by itself). The overlay canvas, the 3D labels and the guide are sized again,
// and everything that was drawn for the old shape of the screen is cleared (the same cleanup as v52), so no
// name/filter/emoji is left in the wrong place. Browsers report the new size a little late, so it is repeated.
let viewShape = '';
const shapeOf = () => { const v = viewSize(); return orient.rot + (v.W > v.H ? 'land' : 'port'); };
viewShape = shapeOf();
function afterRotate() {
  viewShape = shapeOf();
  tracker.tracks = [];
  try { clearFaceOverlays(); } catch (_) {}
  resize();
  for (const ms of [80, 250, 600]) setTimeout(() => { resize(); }, ms);
}
function checkShape() { if (viewShape && shapeOf() !== viewShape) afterRotate(); else resize(); }
window.addEventListener('orientationchange', () => setTimeout(afterRotate, 0));
window.addEventListener('resize', checkShape);   // also covers desktop windows and split screen
try { if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', () => setTimeout(() => { orient.refresh(); afterRotate(); }, 0)); } catch (_) { /* old browsers */ }
try { if (window.visualViewport) window.visualViewport.addEventListener('resize', checkShape); } catch (_) {}
window.__ar.afterRotate = afterRotate;
// the phone is physically turned and the system did not do it: turn the whole interface (short fade), rebuild everything
orient.onChange(() => {
  const ui = $('ui'); ui.classList.add('turning');
  setTimeout(() => { applyView(); afterRotate(); requestAnimationFrame(() => ui.classList.remove('turning')); }, 170);
});
window.__ar.orient = orient;
// frame size as the detector sees it (turned upright when the phone is sideways), and the same frame drawn upright
function frameDims() { const w = video.videoWidth, h = video.videoHeight; return orient.rot ? { vw: h, vh: w } : { vw: w, vh: h }; }
function drawFrame(ctx, vw, vh, R = orient.rot) {
  const rw = video.videoWidth, rh = video.videoHeight;
  if (!R) { ctx.drawImage(video, 0, 0, vw, vh); return; }
  ctx.save(); ctx.translate(vw / 2, vh / 2); ctx.rotate(R === 90 ? -Math.PI / 2 : Math.PI / 2); ctx.drawImage(video, -rw / 2, -rh / 2, rw, rh); ctx.restore();
}
// v57: self-correction. Some phones have the sensors (or the camera frames) the other way round. When the phone is sideways and
// the turned frame shows no face for ~1 s, the opposite turn is tried now and then; if faces show up only there (twice in a row),
// this device's sides are swapped for good (saved on the phone) and the interface turns the other way too.
const probe = { canvas: document.createElement('canvas'), noneSince: 0, last: 0, hits: 0, cool: 0 };
async function orientProbe(res, vw, vh, long, now) {
  if (!orient.rot || !orient.enabled || mode !== 'scan') { probe.noneSince = 0; probe.hits = 0; return; }
  // A detector also "finds" a face that stands on its head (with made-up landmarks, but a lower score) and never recognises it.
  // So: sideways + (no face, or a face that is not sure) -> now and then look at the OTHER turn; if it shows a clearly better face there, again and again, the sides are swapped.
  const best = res.faces.reduce((m, f) => Math.max(m, f.score), 0);
  probe.best = best;
  if (best >= 0.93) { probe.noneSince = 0; probe.hits = 0; return; }
  if (!probe.noneSince) probe.noneSince = now;
  if ((!best && now - probe.noneSince < 1000) || now - probe.last < 1000 || now < probe.cool) return;
  probe.last = now;
  const c = probe.canvas; if (c.width !== vw || c.height !== vh) { c.width = vw; c.height = vh; }
  drawFrame(c.getContext('2d'), vw, vh, orient.rot === 90 ? 270 : 90);
  let r2; try { r2 = await detector.detect(c, vw, vh, long); } catch (_) { return; }
  const best2 = r2.faces.reduce((m, f) => Math.max(m, f.score), 0);
  probe.best2 = best2;
  if (best2 >= 0.75 && best2 >= best + 0.04) probe.hits++; else probe.hits = 0;
  if (probe.hits >= (best ? 3 : 2)) {
    probe.hits = 0; probe.noneSince = 0; probe.cool = now + 15000;
    orient.setFlip(!orient.flip);
    toast(tr('ori.auto'));
  }
}
window.__ar.orientProbe = probe;
window.__ar.frameDims = frameDims;

// ---------- main loop ----------
let lastVideoTime = -1, lastFrameShape = '';
function schedule() {
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(loop);
  else requestAnimationFrame(loop);
}
function ema(old, v, a = 0.1) { return old ? old + (v - old) * a : v; }

const LOOP_SLOW_MS = 130;
async function loop() {
  try {
  if (!ready || !video.videoWidth) return;
  if (!video.requestVideoFrameCallback && video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  const { vw, vh } = frameDims();
  // v55: the camera frame changed shape (phone rotated): boxes of the old frame are meaningless -> start clean
  const fkey = vw + 'x' + vh + 'r' + orient.rot;
  if (lastFrameShape && lastFrameShape !== fkey) { tracker.tracks = []; try { clearFaceOverlays(); } catch (_) {} resize(); }
  lastFrameShape = fkey;
  const now = performance.now();
  const t0 = now;
  let res;
  // grab the video frame ONCE into a CPU canvas; detector and embedder both read from it (one GPU->CPU readback per frame)
  if (frameCanvas.width !== vw || frameCanvas.height !== vh) { frameCanvas.width = vw; frameCanvas.height = vh; }
  const g0 = performance.now();
  drawFrame(frameCtx, vw, vh);   // v56: turned upright first when the phone is held sideways
  stats.grab = ema(stats.grab, performance.now() - g0, 0.1);   // v59: the full-size frame copy (what a higher camera resolution costs)
  const long = mode === 'scan' ? (perf.slow ? Math.min(settings.range, 384) : settings.range) : 384;
  // v52: a failed detect must not skip the draw/cleanup (or the last name/emoji stays on screen)
  try { res = await detector.detect(frameCanvas, vw, vh, long); } catch (e) { console.warn(e); res = { faces: [] }; }
  try { await orientProbe(res, vw, vh, long, now); } catch (e) { console.warn(e); }
  const dt = performance.now() - t0;
  perf.frame++;
  // measured slow (e.g. ~>110 ms per detection after warm-up) -> slow mode; back when clearly fast again
  if (stats.frames > 30) {
    // v59: judged on the whole frame loop (frame copy + detector + tracker + drawing), not only on the detector: a phone whose
    // detector is fast but whose loop is slow (big frame copy, drawing) also goes to 1280x720 / slow mode
    // ...but only when it STAYS slow for 5 s in a row (a start-up hiccup or a busy moment must not push the camera down for good:
    // 720p loses the far faces)
    if (stats.loop > LOOP_SLOW_MS && stats.frames > 90) { if (!perf.loopSince) perf.loopSince = now; } else perf.loopSince = 0;
    if (stats.det > 110) { if (!perf.detSince) perf.detSince = now; } else perf.detSince = 0;
    const heavy = (perf.detSince && now - perf.detSince > 5000) || (perf.loopSince && now - perf.loopSince > 5000);
    if (!perf.slow && heavy) { perf.slow = true; perf.auto = true; camDowngrade(); }
    else if (perf.slow && perf.auto && stats.det < 45 && !(stats.loop > LOOP_SLOW_MS * 0.6)) { perf.slow = false; perf.auto = false; }
  }
  stats.det = ema(stats.det, dt); stats.detSamples.push(dt); if (stats.detSamples.length > 600) stats.detSamples.shift();
  if (stats.lastT) stats.fps = ema(stats.fps, 1000 / (now - stats.lastT));
  stats.lastT = now; stats.frames++;
  const tracks = tracker.update(res, vw, vh);
  stats.faces = res.faces.length;

  if (mode === 'scan') {
    // draw first, then (at most) one embedding for this frame: the two models share one WASM runtime
    const r0 = performance.now();
    labels.render(tracks, vw, vh, settings.showUnknown, now);
    closerHint(tracks, now);
    // «Ήχος αναγνώρισης»: one soft chime when someone new is recognised (not for '?' faces)
    chimes.update(tracks.filter((x) => x.label && x.missed <= 3).map((x) => (x.personId ? 'p' + x.personId : 'l' + x.label)), now, settings.sound !== false && flagOn('chime'));
    stats.loop = ema(stats.loop, performance.now() - t0, 0.08);   // v59: frame work of the loop (frame copy + detector + tracker + drawing), without the embeddings
    const rdt = performance.now() - r0; stats.renderSamples.push(rdt); if (stats.renderSamples.length > 600) stats.renderSamples.shift();
    let useLocal = true, filter = null;
    if (serverOn()) {
      await serverStep(tracks, vw, vh, now); useLocal = srv.offline;
      // people saved only on this phone keep working: faces the server doesn't know are matched locally too
      if (!useLocal && gallery.people.length) { useLocal = true; filter = (x) => !x.srv && (x.srvMiss || 0) >= 1; }
    }
    const t = useLocal && !(perf.slow && perf.frame % 2) ? tracker.pick(filter) : null;
    if (t) {
      const e0 = performance.now();
      try {
        const e = await embedTrack(t, vw, vh);
        const ems = performance.now() - e0;
        stats.emb = ema(stats.emb, ems, 0.2); stats.embN++; stats.embSamples.push(ems); if (stats.embSamples.length > 300) stats.embSamples.shift();
        tracker.onEmbedding(t, e);
      } catch (err) { console.warn(err); }
    }
  } else {
    labels.render([], vw, vh, false, now);
    await enrollFrame(res, vw, vh);
  }
  renderBubbles(); renderWhy(mode === 'scan' ? tracks : [], vw, vh); if (v34) v34.tickHud(mode === 'scan' ? tracks : [], vw, vh);
  syncShot();
  } catch (e) {
    console.warn(e);
    try { clearFaceOverlays(); } catch (_) {}
  } finally {
    schedule();
  }
}

// ---------- people ----------
let localPeople = [];
// Family members on the server (shown in the main list next to the people stored on this phone).
// mode: 'member' = full list via GET /people (this device has a person token),
//       'public' = names + ready status via GET /people/public (server has ARN_PUBLIC_LIST=1),
//       'count'  = only the number of people (from /health) + a hint to sign in.
const fam = { people: null, count: null, mode: '', err: '', at: 0, busy: false, timer: 0 };

async function reloadPeople() {
  const people = (await db.allPeople()).sort((a, b) => a.name.localeCompare(b.name, locale()));
  localPeople = people;
  gallery.set(people);
  tracker.relabel();
  $('hint').classList.toggle('hidden', people.length > 0 || mode !== 'scan' || serverOn());
  setText($('hint'), lt('hint.empty'));
  renderPeople();
  return people;
}

async function famFromPublic() {
  const h = noteHealth(await api.health(6000));
  if (h.public_list) {
    const r = await api.peoplePublic();
    Object.assign(fam, { people: r.people, count: r.count, mode: 'public', onlineOnly: !!r.online_only, onlineCount: r.online_count });
  } else Object.assign(fam, { people: null, count: h.people, mode: 'count' });  // older server or list turned off
}
async function refreshFamily() {
  if (!cfg.url) { Object.assign(fam, { people: null, count: null, mode: '', err: '' }); renderPeople(); return; }
  if (fam.busy) return;
  fam.busy = true;
  try {
    if (cfg.token) {
      try {
        if (!caps) try { noteHealth(await api.health(6000)); } catch (e) { /* the list call below reports it */ }
        const { people } = await api.people(); Object.assign(fam, { people, count: people.length, mode: 'member' });
        if (cfg.personId == null) { const me = await api.me(); cfg.personId = me.id; cfg.name = me.name; server.saveCfg(cfg); }
      }
      catch (e) {
        if (e.status !== 401 && !isDeadToken(e)) throw e;
        if (isDeadToken(e) && forgetServerProfile()) setStatus(lt('srv.profileGone'));
        await famFromPublic();
      }   // token no longer valid
    } else await famFromPublic();
    fam.err = '';
  } catch (e) { fam.err = server.errEl(e); }
  finally { fam.busy = false; fam.at = Date.now(); renderPeople(); }
}
const plural = (n) => tr('p.count', { n });

function renderPeople() {
  const people = localPeople;
  const ul = $('pList'); ul.innerHTML = '';
  const norm = (x) => (x || '').trim().toLocaleLowerCase('el');
  const isMe = (sp) => fam.mode === 'member' && sp.id != null && sp.id === cfg.personId;
  // normal users: only people who are online now (+ yourself); older servers send no 'online' -> no other names
  const srvList = ((cfg.url && fam.people) || []).filter((sp) => adv || sp.online === true || isMe(sp));
  const matched = new Set();
  const srvTag = (sp) => adv
    ? `☁️ server · ${tr(sp.active ? 'p.srvActive' : 'p.srvIncomplete')}${sp.online ? ' · 🟢 online' : ''}${isMe(sp) ? ' · ' + tr('p.you') : ''}${dispTag(sp.display)}`
    : `☁️ ${isMe(sp) ? tr('p.you') : tr('p.onlineNow')}${dispTag(sp.display)}`;
  for (const p of people) {
    const sp = srvList.find((x) => !matched.has(x) && norm(x.name) === norm(p.name));   // same person on phone + server: one row
    if (sp) matched.add(sp);
    const li = document.createElement('li');
    li.innerHTML = `<img alt=""><div class="nm"></div><button data-a="add">${escapeHtml(tr('p.addShots'))}</button><button data-a="ren">✏️</button><button data-a="del" class="danger">🗑</button>`;
    li.querySelector('img').src = p.thumb || '';
    li.querySelector('.nm').innerHTML = `${escapeHtml(p.name)}<small>${escapeHtml(tr('p.shotsHere', { n: p.embeddings.length }))}${sp ? ' · ' + escapeHtml(srvTag(sp)) : ''}</small>`;
    li.querySelector('[data-a=add]').onclick = () => { closePeople(); openEnroll(p); };
    li.querySelector('[data-a=ren]').onclick = async () => {
      const n = prompt(tr('p.rename'), p.name); if (!n || !n.trim()) return;
      p.name = n.trim(); await db.putPerson(p); await reloadPeople();
    };
    li.querySelector('[data-a=del]').onclick = async () => {
      if (!confirm(tr('p.delete', { name: p.name }))) return;
      await db.deletePerson(p.id); await reloadPeople();
    };
    ul.appendChild(li);
  }
  let srvOnly = 0;
  for (const sp of srvList) {
    if (matched.has(sp)) continue;
    srvOnly++;
    const me = isMe(sp);
    const li = document.createElement('li'); li.className = 'srv' + (me ? ' me' : '');
    li.innerHTML = '<div class="av">☁️</div><div class="nm"></div>';
    li.querySelector('.nm').innerHTML = `${escapeHtml(sp.name)}<small>${escapeHtml(srvTag(sp))}</small>`;
    if (!me && canMod()) {   // v32: report / block
      const b = document.createElement('button'); b.type = 'button'; b.className = 'pmod'; b.textContent = '⋯';
      b.setAttribute('aria-label', tr('mod.aria', { name: sp.name })); b.title = tr('mod.open');
      b.onclick = () => openMod(sp.id, sp.name); li.appendChild(b);
    }
    ul.appendChild(li);
  }
  $('pEmpty').classList.toggle('hidden', ul.children.length > 0);
  syncEnrollBtn();
  $('peopleCount').textContent = people.length + srvOnly;
  const fc = $('famCount');
  let t = '';
  const online = (fam.people || []).filter((sp) => sp.online === true).length;
  const knowsOnline = fam.mode === 'public' ? fam.onlineOnly : (fam.people || []).some((sp) => 'online' in sp);
  if (cfg.url && fam.count != null && !adv) {
    if (knowsOnline || fam.mode === 'public') t = tr('fam.online', { n: fam.mode === 'public' ? (fam.onlineCount ?? online) : online });
    else t = tr('fam.family', { people: plural(fam.count) });
    if (fam.mode === 'count' && !cfg.token && fam.count > 0) t += tr('fam.whoOnline');
    if (fam.err) t = tr('fam.offlineLast', { e: fam.err });
  } else if (cfg.url && fam.count != null) {
    const onlyHere = people.length - matched.size;
    t = tr('fam.network', { people: plural(fam.count) }) + (fam.mode !== 'count' && onlyHere > 0 ? tr('fam.onlyHere', { people: plural(onlyHere) }) : '');
    if (fam.mode === 'count' && fam.count > 0) t += tr('fam.whoAre');
    if (fam.err) t += tr('fam.errLast', { e: fam.err });
  } else if (cfg.url && fam.err) t = adv ? tr('fam.srvDownAdv', { e: fam.err }) : tr('fam.offline');
  fc.textContent = t; fc.classList.toggle('hidden', !t);
}
// what a person chose to show (only present when they allow you to see it)
// what a viewer shows for one person, from any server version's `display`
const ITEM_OF_MODE = { message: 'message1', message2: 'message2', object3d: 'object3d' };
function viewOf(d) {
  const items = Array.isArray(d.items) && d.items.length ? d.items : ['name', ITEM_OF_MODE[d.mode] || 'message1'];
  const texts = [];
  if (d.items) { for (const k of ['message1', 'message2']) if (items.includes(k) && d[k]) texts.push(d[k]); }
  else if (d.mode !== 'object3d' && d.text) texts.push(d.text);
  const sz = d.sizes || {};
  return { items, showName: items.includes('name'), text: texts.join('\n'),
    objectId: items.includes('object3d') && flagOn('objects3d') ? (d.object_id || DEFAULT_OBJECT) : '',
    filterId: flagOn('filters') ? (d.filter || '') : '',
    sizes: d.sizes ? { name: +sz.name || 1, text: +sz.text || 1, object: +sz.object || 1 } : null,
    style: flagOn('text_styles') ? (d.style || 'bold') : 'bold' };   // 0.5.0 text style (older servers: the bold look)
}
function dispTag(d) {
  if (!d) return '';
  const v = viewOf(d), out = [];
  if (v.objectId) { const o = objectInfo(v.objectId); out.push(tr('p.shows', { obj: `${o.emoji} ${o.name}` })); }
  if (v.text) { const t = v.text.replace(/\n/g, ' · '); out.push(`💬 «${t.length > 40 ? t.slice(0, 40) + '…' : t}»`); }
  if (d.items && !v.showName) out.push(tr('p.noName'));
  return out.length ? ' · ' + out.join(' · ') : '';
}
function escapeHtml(s) { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function openPeople() {
  setGo('main');   // v29: always opens on the main menu
  $('people').classList.remove('hidden'); syncShot();
  refreshFamily(); clearInterval(fam.timer);
  fam.timer = setInterval(() => { if (!document.hidden) refreshFamily(); }, 15000);   // live while the list is open
}
// «＋ Νέο άτομο» (and, v23, «＋ Προσθήκη νέου προφίλ» in the Άτομα panel) only while this device has NO owner's
// profile (server token, or the on-device «me» person). Once you have one, both are hidden; a dead token (v20) or
// «Αποσύνδεση / επαναφορά» clears it and both come back.
function hasOwnProfile() { return !!cfg.token || (localPeople || []).some((p) => p.me); }
function syncEnrollBtn() {
  const own = hasOwnProfile();
  $('btnEnroll').classList.toggle('hidden', own || mode === 'enroll');
  $('pAddNew').classList.toggle('hidden', own);
  $('pResetDevice').classList.toggle('hidden', !own);
}
// v20: the server says the stored token is dead (profile deleted in the dashboard / token changed).
// Only the server's own answer counts (code 'bad_token', or 404 from /people/me) — never a network error.
function isDeadToken(e, fromMe = false) { return !!e && (e.code === 'bad_token' || (fromMe && e.status === 404)); }
// Forget this device's server profile (token + my id) so «＋ Νέο άτομο» comes back. Nothing is deleted on the server.
function forgetServerProfile() {
  if (!cfg.token && cfg.personId == null) return false;
  Object.assign(cfg, { token: '', personId: null, name: '', enabled: false, account: null }); server.saveCfg(cfg);
  srv.offline = false;
  for (const t of tracker.tracks) if (t.srv) { t.srv = false; t.label = null; t.message = ''; t.objectId = ''; t.personId = null; t.showName = true; t.sizes = null; t.style = null; }
  tracker.relabel(); $('srvMe').classList.add('hidden'); syncServerUi();
  if (mode === 'enroll' && !en.person) setupEnrollServer(null, true);   // enrolment open: show name + key fields again
  return true;
}
// A message in the settings panel with a «＋ Νέο άτομο» button right under it.
function infoWithEnroll(text) {
  const info = $('srvInfo'); dynText.delete(info); info.textContent = typeof text === 'function' ? text() : text;   // redrawn by refreshServer on a language change
  const b = document.createElement('button'); b.type = 'button'; b.className = 'primary info-enroll'; b.textContent = tr('fab.new');
  b.onclick = () => { closePeople(); openEnroll(); };
  info.appendChild(document.createElement('br')); info.appendChild(b);
}
function closePeople() { $('people').classList.add('hidden'); syncShot(); clearInterval(fam.timer); fam.timer = 0; syncLookPv(); }
// ---------- v31: live preview on «Εμφάνιση και ήχος» ----------
// What the preview shows = exactly what the camera screen would draw for me with the CURRENT (unsaved) choices:
// my name (or a sample), the text style, the sizes, the 3D object and my comment; «?» on a sample stranger when
// that option is on. Read fresh on every frame, so any change (also of language) shows at once.
let lookTest = null;   // v46 screenshots / tests: merge over the live state
function lookState() {
  const unknown = !!settings.showUnknown;
  const me = !$('srvMe').classList.contains('hidden') && hasCap('display');
  let st;
  if (!me) {   // no server profile: only my own screen's options (no style / object / comment for local people)
    const mine = (localPeople || []).find((p) => p.me);
    st = { name: (mine && mine.name) || cfg.name || tr('disp.namePh'), showName: true, style: 'bold', sizes: null, objectId: '', filterId: dispFilt || '', message: '', unknown };
  } else {
    const items = selItems();
    const texts = [['message1', 'srvMsg'], ['message2', 'srvMsg2']].filter(([k]) => items.includes(k)).map(([, id]) => $(id).value.trim()).filter(Boolean);
    st = {
      name: cfg.name || tr('disp.namePh'),
      showName: dispMulti ? items.includes('name') : true,
      style: hasCap('styles') ? dispStyle : 'bold',
      sizes: hasCap('sizes') ? { name: +$('szName').value, text: +$('szText').value, object: +$('szObj').value } : null,
      objectId: items.includes('object3d') ? dispObj : '',
      filterId: dispFilt || '',
      message: texts.join('\n'), unknown,
    };
  }
  return lookTest ? Object.assign({}, st, lookTest) : st;
}
var lookPv = new LookPreview($('lookPrev'), { getState: lookState, getFont: () => labels.font, fontUrl: FONT_URL });
// runs only while «Εμφάνιση και ήχος» is the open page of an open settings panel; otherwise stopped + disposed
function syncLookPv() {
  if (!lookPv) return;
  if (setPage === 'look' && !$('people').classList.contains('hidden')) lookPv.start();
  else lookPv.stop();
}
function updatePreview() { if (lookPv && lookPv.on) lookPv.start(); }   // redraw now (start() on a running preview = draw)
window.__ar.lookPv = { get on() { return lookPv.on; }, stats: lookStats, snapshot: () => lookPv.snapshot(), state: () => lookState(), testState(s) { lookTest = s || null; updatePreview(); } };
// ---------- v29: Settings = main menu + sub-pages ----------
// Rows show only when their page has something to show (profile: a server is set; who / messages: my server
// profile and a server that supports them). «‹ Πίσω» (or Esc) returns to the menu; ✕ closes as before.
const SET_PAGES = ['main', 'people', 'profile', 'account', 'look', 'who', 'pings', 'near', 'events', 'ach', 'lang', 'privacy', 'adv', 'safety', 'a11y', 'bday'];
let setPage = 'main';
function pageAvailable(pg) {
  const me = !$('srvMe').classList.contains('hidden');
  if (pg === 'profile') return !!cfg.url;
  if (pg === 'account') return !!(account && account.available());   // v37: only when the server has sign-in set up
  if (pg === 'who') return me && (!$('srvPrivBox').classList.contains('hidden') || !$('srvVisBox').classList.contains('hidden'));
  if (pg === 'pings') return me && !$('pingBox').classList.contains('hidden');
  if (pg === 'near') return !!(cfg.url && cfg.token && hasCap('nearby'));   // v50
  if (pg === 'bday') return !!(birthday && birthday.available());   // v53
  if (pg === 'help') return true;   // sheet opened from the menu
  if (pg === 'tutorial') return flagOn('tutorials');
  if (pg === 'events') return !!(cfg.url && cfg.token && flagOn('events') && (hasCap('events') || hasCap('groups')));
  if (pg === 'safety') return flagOn('safety');   // page itself explains when a 0.9.0 server is needed
  if (pg === 'a11y') return true;
  if (pg === 'ach') return flagOn('achievements');
  return SET_PAGES.includes(pg);
}
function syncMenu() {
  const me = !$('srvMe').classList.contains('hidden');
  $('people').classList.toggle('has-me', me);
  for (const r of document.querySelectorAll('#people .srow')) {
    if (!r.dataset.go) continue;   // v43: «Πλήρης οδηγός χρήσης» is a plain link
    r.classList.toggle('hidden', !pageAvailable(r.dataset.go));
  }
  const L = LANGS.find((l) => l.id === getLang()); $('mLangSub').textContent = L ? `${L.flag} ${L.label}` : '';
  for (const b of document.querySelectorAll('#people .set-lang')) b.setAttribute('aria-checked', String(b.dataset.lang === getLang()));
  const row = document.querySelector(`#people .srow[data-go="${setPage}"] b`); $('subTitle').textContent = row ? row.textContent : '';
  if (setPage !== 'main' && !pageAvailable(setPage)) setGo('main');
}
function setGo(pg) {
  if (!SET_PAGES.includes(pg)) pg = 'main';
  setPage = pg; $('people').dataset.page = pg;
  for (const sec of document.querySelectorAll('#people .spage')) sec.classList.toggle('on', sec.dataset.page === pg);
  const row = document.querySelector(`#people .srow[data-go="${pg}"] b`);
  $('subTitle').textContent = row ? row.textContent : '';
  $('subTitle').classList.toggle('hidden', pg === 'main'); $('setTitle').classList.toggle('hidden', pg !== 'main');
  $('pBack').classList.toggle('hidden', pg === 'main');
  $('setBody').scrollTop = 0;
  if (pg === 'look' && !$('srvMe').classList.contains('hidden')) { try { pickObject(dispObj); renderFiltPick(); } catch (_) {} }
  syncMenu();
  syncLookPv();
  if (pg === 'privacy') renderPrivacy();
  if (pg === 'account' && account) { $('accMsg').textContent = ''; account.refresh(); }
  if (pg === 'ach') try { renderAch(); } catch (_) {}
  if (pg === 'events') try { refreshEvents(); } catch (_) {}
  if (pg === 'safety' && v34) try { v34.refreshSafety(); } catch (_) {}
  if (pg === 'pings' && v34) try { v34.refreshWaiting(); } catch (_) {}
  if (pg === 'near' && nearby) try { nearby.sync(); } catch (_) {}
  if (pg === 'bday' && birthday) try { birthday.sync(); birthday.load(); } catch (_) {}
  if (pg === 'a11y' && v34) try { v34.applyA11y(); v34.syncV34Ui(); } catch (_) {}
}
for (const r of document.querySelectorAll('#people .srow')) r.onclick = () => {
  if (!r.dataset.go) return;   // let href links (the public user guide) navigate normally
  if (r.dataset.go === 'help') return openHelp();
  if (r.dataset.go === 'tutorial') { closePeople(); return v34 && v34.openTutorial(); }
  setGo(r.dataset.go);
};
$('pBack').onclick = () => setGo('main');
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('people').classList.contains('hidden') && setPage !== 'main') { e.preventDefault(); setGo('main'); }
});
{ const mo = new MutationObserver(() => syncMenu()); for (const id of ['srvMe', 'srvPrivBox', 'srvVisBox', 'pingBox']) mo.observe($(id), { attributes: true, attributeFilter: ['class'] }); }
for (const b of document.querySelectorAll('#people .set-lang')) b.onclick = () => {
  if (b.dataset.lang === getLang()) return;
  $('optLang').value = b.dataset.lang; $('optLang').dispatchEvent(new Event('change'));
};
// ---------- v38: first-time setup is part of the photo setup (the old 3-step welcome tour is gone) ----------
// First run only: no «welcomed» flag, no people on this device, no server profile (token) and the camera never used
// here before (an existing user who updates is never sent through it; the flag is then set silently). The start card
// becomes «📸 Ξεκινάμε»: it opens the camera and goes straight into the usual enrolment (name + photos), and when
// that is done js/onboard.js walks through the basics: 3D object -> text -> «Έτοιμο, χρησιμοποίησέ το».
const WELCOME_KEY = 'ar-names-welcomed';
let welcomeP = Promise.resolve(null);
const firstRun = { on: false, enroll: true };
function welcomeSeen() { try { localStorage.setItem(WELCOME_KEY, '1'); } catch (_) {} }
async function welcomeFirstRun() {
  let show = false;
  try {
    if (!localStorage.getItem(WELCOME_KEY)) {
      const people = await db.allPeople().catch(() => []);
      show = !people.length && !cfg.token && localStorage.getItem(CAM_OK_KEY) !== '1';
      if (!show) welcomeSeen();
    }
  } catch (_) {}
  document.documentElement.classList.remove('wel-check');
  return show ? 'first' : null;
}
function setFirstRunCard(on) {
  firstRun.on = on;
  $('startIntro').dataset.i18n = on ? 'start.introFirst' : 'start.intro'; $('startIntro').textContent = tr($('startIntro').dataset.i18n);
  $('startLook').classList.toggle('hidden', !on);
}
async function welcomeAfter(w) {
  if (!ready) {
    if (!camStarting) { unlockAudioOnFirstTouch(); await start(); }
    for (let i = 0; i < 300 && camStarting && !ready; i++) await new Promise((r) => setTimeout(r, 100));
  }
  if (w === 'enroll' && ready && mode === 'scan' && !hasOwnProfile()) openEnroll();
}
async function openHelp() {
  closePeople();
  openHelpSheet();
}
function openHelpSheet() {
  buildHelp();
  $('helpSheet').classList.remove('hidden');
  document.body.classList.add('help-on');
  syncShot();
}
function closeHelpSheet() {
  $('helpSheet').classList.add('hidden');
  document.body.classList.remove('help-on');
  syncShot();
}
$('enSignIn').onclick = () => { closeEnroll(); openPeople(); setGo('account'); };
$('startSignIn').onclick = async () => {   // «Έχω ήδη προφίλ — Σύνδεση» on the very first screen
  unlockAudio(); goFullscreen(); firstRun.enroll = false;
  await start();
  if (ready) { openPeople(); setGo('account'); }
};
$('startLook').onclick = () => { if (camStarting || ready) return; unlockAudio(); goFullscreen(); firstRun.enroll = false; start(); };   // «Μόνο να δω πρώτα»
window.__ar.setNav = { go: (pg) => setGo(pg), get page() { return setPage; }, available: (pg) => pageAvailable(pg) };
function famOnFocus() { if (!document.hidden && Date.now() - fam.at > 3000) refreshFamily(); }
document.addEventListener('visibilitychange', famOnFocus);
window.addEventListener('focus', famOnFocus);

// ---------- enrollment ----------
const STEPS = [
  { msg: 'step.front', ok: (p) => Math.abs(p.yaw) < 12 && Math.abs(p.pitch) < 15 },
  { msg: 'step.side', ok: (p) => Math.abs(p.yaw) > 18, sign: 'yaw' },
  { msg: 'step.other', ok: (p, st) => Math.abs(p.yaw) > 18 && Math.sign(p.yaw) !== st.yawSign },
  { msg: 'step.chin', ok: (p) => Math.abs(p.pitch) > 10, sign: 'pitch' },
  { msg: 'step.opposite', ok: (p, st) => Math.abs(p.pitch) > 10 && Math.sign(p.pitch) !== st.pitchSign },
];
const PER_STEP = 2, STEP_TIMEOUT = 4500;
const en = { person: null, samples: [], auto: false, step: 0, stepStart: 0, lastCap: 0, prevFacing: 'environment', busy: false, oneShot: false, st: {} };

// v32: a new profile only after the privacy consent (checkbox + «Συμφωνώ»); adding photos to an existing one needs nothing
function openEnroll(existing = null) {
  if (!existing && !consentOk()) {
    askConsent(false).then((ok) => { if (ok && mode === 'scan') openEnrollNow(existing); });
    return;
  }
  openEnrollNow(existing);
}
function openEnrollNow(existing = null, extra = {}) {
  mode = 'enroll';
  en.person = existing; en.samples = []; en.auto = false; en.step = 0; en.oneShot = false; en.st = {};
  en.safetyId = extra && extra.safetyId ? extra.safetyId : null;
  en.guided = !existing && !en.safetyId && !!onboard && !onboard.isDone();   // v38: first photo setup = guided (steps 1-4)
  $('enGuide').classList.toggle('hidden', !en.guided);
  $('enName').value = (extra && extra.name) || (existing ? existing.name : '');
  $('enName').disabled = !!existing || !!en.safetyId;
  $('enThumbs').innerHTML = '';
  $('enSave').disabled = true;
  en.steps = STEPS; en.srvMode = false;
  $('enroll').classList.remove('hidden'); $('enOval').classList.remove('hidden'); setCapturing(false); syncShot();
  $('btnEnroll').classList.add('hidden');
  $('hint').classList.add('hidden');
  renderSteps();
  setMsg(en.safetyId ? lt('saf.photos') : (existing ? lt('en.addFor', { name: existing.name }) : lt('en.start')));
  if (en.safetyId) { $('enSrv').classList.add('hidden'); }
  else setupEnrollServer(existing);
  en.prevFacing = facing;
  if (facing !== 'user' && !window.__ar.keepCamera) openCamera('user');
}
async function closeEnroll() {
  mode = 'scan';
  en.safetyId = null;
  gctx.clearRect(0, 0, guide.width, guide.height);
  $('enroll').classList.add('hidden'); $('enOval').classList.add('hidden'); setCapturing(false);
  syncEnrollBtn();
  if (en.prevFacing !== facing && !window.__ar.keepCamera) await openCamera(en.prevFacing);
  await reloadPeople();
}
function setMsg(t) { setText($('enMsg'), t); capInfo(); }
// v25: while the poses are being captured the panel shrinks to a compact translucent bar at the bottom,
// so the user sees their face (and the face-oval target) on the full camera preview.
function setCapturing(on) {
  $('enroll').classList.toggle('capturing', !!on);
  document.body.classList.toggle('en-cap', !!on);
  capInfo();
}
function capInfo() {
  if (!en.steps) return;
  const n = Math.min(en.step + 1, en.steps.length);
  $('enCapInfo').textContent = tr('en.capInfo', { i: n, n: en.steps.length, shots: tr('en.shots', { n: en.samples.length }) });
}
// face-oval target: turns green when the detected face sits inside it
function ovalFit(box) {
  const o = $('enOval'); if (o.classList.contains('hidden')) return false;
  let ok = false;
  if (box) {
    const r = orient.rectV(o.getBoundingClientRect()), cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2, h = box.y1 - box.y0;
    ok = cx > r.left && cx < r.right && cy > r.top && cy < r.bottom && h > r.height * 0.3 && h < r.height * 1.25;
  }
  o.classList.toggle('ok', ok); o.classList.toggle('none', !box);
  return ok;
}
function renderSteps() {
  $('enSteps').innerHTML = en.steps.map((_, i) => `<span class="${!en.auto ? '' : i < en.step ? 'done' : i === en.step ? 'now' : ''}"></span>`).join('');
}
function largest(res) {
  const f = res.faces || []; if (!f.length) return -1;
  let bi = 0, ba = 0;
  f.forEach((d, i) => { const a = (d.x1 - d.x0) * (d.y1 - d.y0); if (a > ba) { ba = a; bi = i; } });
  return bi;
}
function drawGuide(face, vw, vh, color) {
  const { W, H } = viewSize();
  gctx.clearRect(0, 0, W, H);
  if (!face) return null;
  const s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
  let x0 = face.x0 * s + ox, x1 = face.x1 * s + ox; const y0 = face.y0 * s + oy, y1 = face.y1 * s + oy;
  if (labels.mirror) [x0, x1] = [W - x1, W - x0];
  gctx.strokeStyle = color; gctx.lineWidth = 4;
  gctx.beginPath(); gctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) * 0.62, (y1 - y0) * 0.62, 0, 0, Math.PI * 2); gctx.stroke();
  return { x0, x1, y0, y1 };
}
async function capture(face, vw, vh, pose) {
  en.busy = true;
  try {
    const input = embedder.crop(frameCanvas, face.kps, vw, vh);
    const thumb = embedder.thumb();
    const blob = enrollToServer() ? await frameJpeg(face, vw, vh) : null;
    const e = await embedder.run(input);
    const img = new Image(); img.src = thumb; $('enThumbs').appendChild(img);
    en.samples.push({ e, thumb, pose, blob, el: img, label: server.classifyPose(pose) });
    capInfo(); img.scrollIntoView && $('enroll').classList.contains('capturing') && ($('enThumbs').scrollLeft = 1e6);
    $('enSave').disabled = !$('enName').value.trim();
  } finally { en.busy = false; }
}
async function enrollFrame(res, vw, vh) {
  const i = largest(res);
  const face = i >= 0 ? res.faces[i] : null;
  const pose = face ? face.pose : null;
  const box = drawGuide(face, vw, vh, en.auto ? '#fdd835' : '#43a047');
  window.__ar.lastEnFace = box;
  if (ovalFit(box)) gctx.clearRect(0, 0, viewSize().W, viewSize().H);   // face in the oval: one clean green guide
  if (i < 0) { if (en.auto) setMsg(lt('en.noFace')); return; }
  const lms = face;
  const now = performance.now();
  if (en.oneShot && !en.busy) { en.oneShot = false; await capture(lms, vw, vh, pose); setMsg(lt('en.countSave', { n: en.samples.length })); return; }
  if (!en.auto || en.busy) return;
  if (en.srvMode) return enrollFrameServer(face, pose, vw, vh, now);
  const step = STEPS[en.step];
  const taken = en.samples.filter((s) => s.step === en.step).length;
  const okPose = pose && step.ok(pose, en.st);
  const timedOut = now - en.stepStart > STEP_TIMEOUT;
  if ((okPose || (timedOut && taken === 0)) && now - en.lastCap > 220) {
    en.lastCap = now;
    if (step.sign === 'yaw' && pose) en.st.yawSign = Math.sign(pose.yaw);
    if (step.sign === 'pitch' && pose) en.st.pitchSign = Math.sign(pose.pitch);
    await capture(lms, vw, vh, pose);
    en.samples[en.samples.length - 1].step = en.step;
    const n = en.samples.filter((s) => s.step === en.step).length;
    if (n >= PER_STEP) nextStep();
  } else if (timedOut && taken > 0) nextStep();
}
function nextStep() {
  en.step++; en.stepStart = performance.now();
  if (en.step >= en.steps.length) {
    en.auto = false; renderSteps(); setCapturing(false);
    setMsg(lt('en.done', { n: en.samples.length }));
    $('enAuto').disabled = false;
    return;
  }
  renderSteps(); setMsg(lt(en.steps[en.step].msg));
}
async function saveEnroll() {
  if (enrollToServer()) return saveEnrollServer();
  const name = $('enName').value.trim();
  if (!name || !en.samples.length) return;
  let p = en.person;
  if (!p) {
    const same = gallery.people.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (same && confirm(tr('en.sameName', { name: same.name }))) p = same;
  }
  const front = en.samples.find((s) => s.pose && Math.abs(s.pose.yaw) < 12) || en.samples[0];
  if (p) { p.embeddings = [...p.embeddings, ...en.samples.map((s) => s.e)].slice(-40); if (!p.thumb) p.thumb = front.thumb; }
  else {
    p = { id: db.newId(), name, thumb: front.thumb, created: Date.now(), embeddings: en.samples.map((s) => s.e) };
    if (!hasOwnProfile()) p.me = true;   // the first person enrolled on a device without a profile = the owner
  }
  await db.putPerson(p);
  window.__ar.lastSaved = { id: p.id, name: p.name, n: p.embeddings.length };
  await closeEnroll();
  setStatus(lt('en.saved', { name: p.name }));
}
async function enrollFromFiles(files) {
  for (const f of files) {
    try {
      const bmp = await createImageBitmap(f);
      const res = await detector.detect(bmp, bmp.width, bmp.height, 640);
      const i = largest(res);
      if (i < 0) { setMsg(lt('en.noFaceInFile', { file: f.name })); continue; }
      const input = embedder.crop(bmp, res.faces[i].kps, bmp.width, bmp.height);
      const thumb = embedder.thumb();
      const e = await embedder.run(input);
      const img = new Image(); img.src = thumb; $('enThumbs').appendChild(img);
      en.samples.push({ e, thumb, pose: null, blob: enrollToServer() ? f : null, el: img, label: server.classifyPose(res.faces[i].pose) });
    } catch (err) { console.warn(err); setMsg(lt('en.fileErr', { e: err.message })); }
  }
  $('enSave').disabled = !($('enName').value.trim() && en.samples.length);
  if (en.samples.length) setMsg(lt('en.countSave', { n: en.samples.length }));
}

// ---------- UI wiring ----------
$('btnStart').onclick = () => { if (camStarting || ready) return; unlockAudio(); goFullscreen(); firstRun.enroll = true; start(); };

// ---- Full screen / install (hides the browser address bar) ----
const isStandalone = () => window.matchMedia('(display-mode: fullscreen)').matches || window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function goFullscreen() {
  if (isStandalone()) return;
  const el = document.documentElement;
  try { const p = (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el, { navigationUI: 'hide' }); p?.catch?.(() => {}); } catch (_) {}
}
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (!isStandalone()) $('btnInstall').classList.remove('hidden'); });
window.addEventListener('appinstalled', () => { deferredInstall = null; $('btnInstall').classList.add('hidden'); });
$('btnInstall').onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); try { await deferredInstall.userChoice; } catch (_) {} deferredInstall = null; $('btnInstall').classList.add('hidden'); };
// v26: iOS Safari has no install prompt -> a small hint (Safari only: other iOS browsers have no «Add to Home Screen»
// for web apps on older iOS). ✕ closes it for good.
const IOS_HINT_KEY = 'ar-names-ios-hint-closed';
const iosSafari = IOS && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|YaBrowser|DuckDuckGo/i.test(navigator.userAgent);
let iosHintClosed = false; try { iosHintClosed = localStorage.getItem(IOS_HINT_KEY) === '1'; } catch (_) {}
if (iosSafari && !isStandalone() && !iosHintClosed) $('iosHint').classList.remove('hidden');
$('iosHintClose').onclick = () => { $('iosHint').classList.add('hidden'); try { localStorage.setItem(IOS_HINT_KEY, '1'); } catch (_) {} };
window.__ar.iosSafari = iosSafari;

$('btnFlip').onclick = () => openCamera(facing === 'user' ? 'environment' : 'user');
$('btnEnroll').onclick = () => openEnroll();
$('pAddNew').onclick = () => { if (hasOwnProfile()) return syncEnrollBtn(); closePeople(); openEnroll(); };
// v20: «Αποσύνδεση / επαναφορά αυτής της συσκευής» — forget my profile on THIS phone only (server profile untouched)
$('pResetDevice').onclick = async () => {
  if (!confirm(tr('set.resetConfirm'))) return;
  if (account) account.signOutDevice();   // v37: this phone's sign-in token stops on the server too
  forgetServerProfile();
  for (const p of localPeople) if (p.me) { delete p.me; await db.putPerson(p); }
  await reloadPeople(); syncEnrollBtn();
  infoWithEnroll(lt('set.resetDone'));
  setStatus(lt('set.resetStatus'));
  refreshFamily();
};
$('btnPeople').onclick = openPeople;
$('pClose').onclick = closePeople;
$('enCancel').onclick = closeEnroll;
$('enSave').onclick = saveEnroll;
$('enName').oninput = () => { $('enSave').disabled = !($('enName').value.trim() && en.samples.length); };
$('enToSrv').onchange = () => setupEnrollServer(en.person, true);
$('enAuto').onclick = () => {
  en.srvMode = enrollToServer(); en.steps = en.srvMode ? SRV_STEPS : STEPS;
  en.auto = true; en.step = 0; en.stepStart = performance.now(); en.st = {};
  $('enAuto').disabled = true; renderSteps(); setMsg(lt(en.steps[0].msg)); setCapturing(true);
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();   // close the keyboard
};
$('enStop').onclick = () => {
  en.auto = false; renderSteps(); setCapturing(false); $('enAuto').disabled = false;
  setMsg(en.samples.length ? lt('en.countSaveOrRestart', { n: en.samples.length }) : lt('en.stopped'));
};
$('enOne').onclick = () => { en.oneShot = true; };
$('enFile').onchange = (ev) => { enrollFromFiles([...ev.target.files]); ev.target.value = ''; };
$('pExport').onclick = async () => {
  const blob = new Blob([await db.exportJSON()], { type: 'application/json' });
  const name = `noera-backup-${new Date().toISOString().slice(0, 10)}.json`;
  // v26 iOS: share sheet («Αποθήκευση στα Αρχεία») when possible, else the normal download
  if (IOS && navigator.canShare && navigator.share) {
    const f = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
  }
  download(blob, name);
};
$('pImport').onchange = async (ev) => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  try { const n = await db.importJSON(await f.text()); alert(tr('set.imported', { n })); await reloadPeople(); }
  catch (e) { alert(tr('common.error', { e: e.message })); }
};
$('pClear').onclick = async () => {
  if (!confirm(tr('set.clearConfirm'))) return;
  await db.clearAll(); await reloadPeople();
};
const thr = $('thr');
thr.value = settings.threshold; $('thrVal').textContent = settings.threshold.toFixed(2);
thr.oninput = () => { settings.threshold = +thr.value; $('thrVal').textContent = settings.threshold.toFixed(2); db.saveSettings(settings); tracker.relabel(); };
$('optRange').value = String(settings.range);
$('optRange').onchange = (e) => { settings.range = +e.target.value; db.saveSettings(settings); };
$('optUnknown').checked = settings.showUnknown;
$('optUnknown').onchange = (e) => { settings.showUnknown = e.target.checked; db.saveSettings(settings); updatePreview(); };
// v56: «Να καταλαβαίνει πώς κρατάω το κινητό» — sensors; iOS 13+ asks permission from the first tap
orient.enabled = settings.sense !== false;
$('optSense').checked = orient.enabled;
$('oriFlip').onclick = () => { orient.toggleFlip(); toast(tr('ori.flipped')); };
$('optSense').onchange = (e) => { settings.sense = e.target.checked; db.saveSettings(settings); orient.setEnabled(e.target.checked); if (e.target.checked) orient.request(); };
orient.start();   // listening is harmless: on iOS the events only start once the permission is granted
if (orient.needsPermission) {
  if (orient.enabled) {
    $('oriNote').classList.remove('hidden');   // iOS only (needsPermission is false elsewhere): a short note before the system question
    document.addEventListener('click', () => { $('oriNote').classList.add('hidden'); orient.request(); }, { once: true, capture: true });
  }
}
$('optSound').checked = settings.sound !== false;
$('optSound').onchange = (e) => {
  settings.sound = e.target.checked; db.saveSettings(settings);
  if (e.target.checked) soundSample();   // v31: hear it at once (the preview «recognises» the sample person too)
};
// v31: «▶ Δοκιμή ήχου» — the recognition chime as it sounds on the camera screen (also when the sound is off,
// so you can decide); the preview replays the «just recognised» pop at the same moment.
function soundSample() { unlockAudio(); resumeAudio(); playChime(); if (lookPv) lookPv.pop(); }
$('lookTest').onclick = () => soundSample();

// Service worker (sw.js: offline cache + COOP/COEP headers) is registered by coi-serviceworker.js,
// which also reloads once so the page becomes crossOriginIsolated (multi-threaded WASM) on GitHub Pages.
// Fallback: if the worker took control only after this page loaded, reload once before the camera starts.
if ('serviceWorker' in navigator && !self.crossOriginIsolated) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!stream && !sessionStorage.getItem('arCoiReload')) { sessionStorage.setItem('arCoiReload', '1'); location.reload(); }
  });
} else if (self.crossOriginIsolated) sessionStorage.removeItem('arCoiReload');
// ---------------------------------------------------------------------------------------------
// v25 automatic updates. sw.js serves our own code network-first, so a normal open already shows the
// newest version. This block covers a page that stays open while a new version is published: the new
// service worker announces itself; the page reloads by itself only when that cannot disturb anyone
// (hidden, or just opened before the camera runs), otherwise it shows a small banner and reloads
// the next time the app comes back to the foreground. Never during enrollment or while typing.
const APP_VERSION = 'v59';   // keep in sync with CACHE in sw.js

// v40: decorative avatar images are webp, with a PNG fallback if the file fails to load
document.querySelectorAll('img[data-png]').forEach((img) => {
  img.addEventListener('error', () => { if (img.dataset.png && img.src !== new URL(img.dataset.png, location.href).href) img.src = img.dataset.png; }, { once: true });
});
const UPD_KEY = 'ar-names-upd-reload';
const upd = { pending: '', t0: performance.now(), hadController: !!(navigator.serviceWorker && navigator.serviceWorker.controller), reloads: 0 };
window.__ar.upd = upd; window.__ar.APP_VERSION = APP_VERSION;
setText($('appVer'), lt('app.version', { v: APP_VERSION }));
const verNum = (v) => { const m = /v(\d+)$/.exec(v || ''); return m ? +m[1] : 0; };
function updBusy() {
  if (mode === 'enroll' || !$('enroll').classList.contains('hidden') || !$('tokSheet').classList.contains('hidden')) return true;
  if (V32_SHEETS.some((id) => !$(id).classList.contains('hidden'))) return true;
  if (!$('gate').classList.contains('hidden')) return true;   // v44: sign-in screen
  const a = document.activeElement;
  if (a && (a.tagName === 'TEXTAREA' || a.isContentEditable || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button', 'file'].includes(a.type)))) return true;
  if (dispDirty || ($('pingText') && $('pingText').value.trim() && !$('pingSheet').classList.contains('hidden'))) return true;
  return false;
}
function updReload(why) {
  if (sessionStorage.getItem(UPD_KEY) === upd.pending) return false;   // already reloaded once for this version -> no loops
  sessionStorage.setItem(UPD_KEY, upd.pending);
  upd.reloads++; upd.reason = why;
  location.reload();
  return true;
}
function updMaybeReload(trigger) {
  if (!upd.pending || updBusy()) return;
  const early = !stream && !camStarting && !ready && performance.now() - upd.t0 < 5000;
  if (document.hidden || early || trigger === 'visible' || trigger === 'tap') updReload(trigger);
  else $('updBar').classList.remove('hidden');
}
function onSwVersion(v) {
  upd.swVersion = v;
  if (verNum(v) <= verNum(APP_VERSION)) return;   // the page is already this (or a newer) version
  upd.pending = v;
  updMaybeReload('sw');
  if (upd.pending && !document.hidden) $('updBar').classList.remove('hidden');
}
async function updCheck() {
  try { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); } catch (_) {}
}
if ('serviceWorker' in navigator) {
  // reached the version we reloaded for -> clear the loop guard (it stays set if the reload did not help, e.g. offline)
  if (sessionStorage.getItem(UPD_KEY) && verNum(sessionStorage.getItem(UPD_KEY)) <= verNum(APP_VERSION)) sessionStorage.removeItem(UPD_KEY);
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
    if ((d.type === 'updated' || d.type === 'version') && d.version) onSwVersion(d.version);
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (upd.hadController && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'version' });
    upd.hadController = true;
  });
  if (navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'version' });
  updCheck();
  setInterval(updCheck, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { updMaybeReload('hidden'); return; }
    if (upd.pending) updMaybeReload('visible');
    updCheck();
  });
  $('updBar').onclick = () => { if (!updBusy()) updReload('tap'); else toast(tr('upd.busy')); };
}
window.__ar.updCheck = updCheck;

if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
  setText($('loadErr'), lt('start.needHttps'));
}
// ---------- v27: language (first-run picker + Settings) ----------
applyI18n(document);
function langReady() {
  if (savedLang() && !document.documentElement.classList.contains('need-lang')) return Promise.resolve(getLang());
  return new Promise((resolve) => {
    let sel = savedLang() || guessLang();
    const opts = [...document.querySelectorAll('#langPick .lang-opt')];
    const mark = () => {
      for (const b of opts) b.setAttribute('aria-checked', String(b.dataset.lang === sel));
      $('langGo').textContent = (I18N[sel] && I18N[sel]['lang.continue']) || 'OK';
      $('langPick').setAttribute('lang', sel);
    };
    for (const b of opts) {
      b.setAttribute('role', 'radio');
      b.onclick = () => { sel = b.dataset.lang; mark(); };
      b.ondblclick = () => $('langGo').click();
    }
    mark();
    $('langGo').onclick = () => {
      setLang(sel);
      document.documentElement.classList.remove('need-lang');
      resolve(sel);
    };
    window.__ar.langPicking = true;
    setTimeout(() => { const b = opts.find((x) => x.dataset.lang === sel); if (b) b.focus(); }, 50);
  }).then((l) => { window.__ar.langPicking = false; return l; });
}
$('optLang').value = getLang();
$('optLang').onchange = () => { setLang($('optLang').value); toast(tr('lang.changed')); };
// redraw everything that was written by code (static HTML texts are done by applyI18n inside setLang)
window.addEventListener('langchange', () => {
  for (const [el, f] of dynText) { try { el.textContent = f(); } catch (e) { console.warn('i18n', e); } }
  $('optLang').value = getLang(); $('advNote').classList.add('hidden');   // v29: the 3-s note is in the old language
  if (mode === 'enroll') capInfo();
  renderMsgHist(); renderPeople(); syncServerUi();
  for (const b of $('pingEmojis').children) if (b.dataset.em) b.setAttribute('aria-label', tr('ping.sendEmoji', { em: b.dataset.em }));
  if (ping.target) $('pingTitle').textContent = sendTitle(ping.target.name);
  $('grpInfo').textContent = '';
  if (!$('people').classList.contains('hidden')) {
    if (!$('srvMe').classList.contains('hidden')) syncItems();
    refreshServer(); refreshFamily();
  }
});
window.__ar.lang = { get: getLang, set: setLang };

// v27: first run (no language saved yet, also for existing users) -> the language picker comes first; nothing
// else starts (no models, no camera) until a language is chosen. Saved data is never touched.
// v37: «Λογαριασμός» — sign in with Google / email; a sign-in on a new phone brings the profile back (no new photos)
function accountOfferEnroll(text) {
  openPeople(); setGo('account');
  if (hasOwnProfile()) return;
  const m = $('accMsg'); m.textContent = text;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'primary info-enroll'; b.textContent = tr('fab.new');
  b.onclick = () => { closePeople(); welcomeAfter('enroll'); };
  m.appendChild(document.createElement('br')); m.appendChild(b);
}
async function accountRestored(person, token) {
  Object.assign(cfg, { token, personId: person.id, name: person.name, enabled: true }); server.saveCfg(cfg);
  welcomeSeen(); if (onboard) onboard.markDone(); srv.offline = false;
  if (mode === 'enroll') closeEnroll();
  syncServerUi(); tracker.relabel(); syncEnrollBtn();
  try { await refreshServer(); } catch (_) {}
  refreshFamily();
  setStatus(lt('acc.restoredStatus', { name: person.name }));
}
langReady().then(() => {
  initServerUi();
  gate = createGate();   // v44: the sign-in screen at the start; started right after the account layer below
  account = initAccount({
    api, cfg, hasCap, toast, errMsg, health: () => srvHealth, loadHealth: async () => noteHealth(await api.health()),
    saveCfg: () => server.saveCfg(cfg), onRestored: accountRestored, offerEnroll: accountOfferEnroll,
    gate,
  });
  window.__ar.account = account;
  onboard = initOnboard({
    api, cfg, hasCap, toast, errMsg, saveCfg: () => server.saveCfg(cfg),
    rememberMsg: (t) => msgHistAdd('', t),
    prefill: () => ({ obj: selItems().includes('object3d') ? dispObj : '', msg: $('srvMsg').value.trim() }),
    noObj: () => !flagOn('objects3d'),   // v53
    afterSave: async () => { try { await refreshServer(); } catch (_) {} tracker.relabel(); refreshFamily(); setStatus(lt('su.readyStatus')); await runAsks(); },
  });
  $('profSetup').onclick = () => { closePeople(); onboard.open({ prefill: true }); };
  window.__ar.onboard = onboard;
  if (cfg.token && cfg.url) api.me().then((me) => { if (me && me.enrollment && me.enrollment.active) onboard.markDone(); }).catch(() => {});   // v38: existing users are never sent through the guide
  if (account.hasPendingSignIn()) welcomeSeen();   // back from Google: no first-run tour on top of the sign-in
  gate.start({ cfg, api, account, hasCap, errMsg, health: () => srvHealth, loadHealth: async () => noteHealth(await api.health()) });
  welcomeP = welcomeFirstRun(); boot();
});

// ======================================================================
// Family-server mode (optional; everything below is inactive until a server URL is set)
// ======================================================================
function serverOn() { return !!(cfg.enabled && cfg.url && cfg.token); }
const SRV_INTERVAL = 400; // at most 2.5 recognise calls per second
// v18 multi-face: every face in view is checked (safety limit SRV_MAX_FACES for CPU / battery), in batches of
// SRV_BATCH per request. Most overdue first (never-checked faces before everyone else), so nobody starves; among
// equally due faces the larger / more centred ones go first. Known faces are re-checked every 1.5 s, unknown 350 ms.
const SRV_BATCH = 4, SRV_MAX_FACES = 12, SRV_RECHECK_KNOWN = 1500, SRV_RECHECK_UNKNOWN = 350;
const SRV_MIN_PX = 36, SRV_MAX_YAW = 75;
// v59: a face that has no name yet is looked at more often, until it has one (then it goes back to the calm rhythm):
//  - the second look that confirms a name (pending) is not made to wait for the normal interval; two requests may be in the air,
//  - a face not asked yet goes first; a face the server already answered 'unknown' is re-checked every 350 ms (as before) until it
//    has been unnamed for 10 s, then every 700 ms (a stranger standing there for a minute must not keep the phone and the server busy).
// The safety rules are untouched: thresholds, margin, size/quality floor, 2 agreeing answers for a name.
const SRV_FAST = 130, SRV_MAX_INFLIGHT = 2, SRV_BATCH_URGENT = 3;
const srvFast = () => (perf.slow ? 320 : SRV_FAST);
function srvRecheck(t, now) {
  if (t.srv) return SRV_RECHECK_KNOWN;
  if (t._pendId) return Math.max(40, REC.confirmGap * 0.5);
  if (t.srvAsk === 1 && !t.srvAns) return 100;   // first look still on its way: the second look (another camera frame) goes out right behind it
  return unrecMs(t, now) < 10000 ? SRV_RECHECK_UNKNOWN : 700;
}
// v26 slow mode (iOS without threads / slow phone): 2 faces per request, every 700 ms -> the camera stays smooth
const srvBatch = () => (perf.slow ? 2 : SRV_BATCH), srvInterval = () => (perf.slow ? 700 : SRV_INTERVAL);
const srv = { inflight: false, pend: 0, last: 0, offline: false, retryAt: 0, calls: 0, ok: 0, lastError: null, batches: [] };

function whyNot(t) {   // why this face is not sent to the server (null = it is sent)
  if (t.missed > 0) return 'lost';
  if (t.wpx < SRV_MIN_PX) return 'small';
  if (Math.abs(t.pose.yaw) > SRV_MAX_YAW) return 'turned';
  return null;
}
function srvOrder(tracks, vw, vh, now) {
  const asp = vh ? vw / vh : 1, diag = Math.hypot(0.5 * asp, 0.5);   // box is normalised 0..1
  const live = tracks.filter((t) => !whyNot(t))
    .map((t) => {
      const due = now - (t.srvAt || 0) - srvRecheck(t, now);
      const bx = (t.box.x0 + t.box.x1) / 2, by = (t.box.y0 + t.box.y1) / 2;
      const centre = 1 - Math.min(1, Math.hypot((bx - 0.5) * asp, by - 0.5) / diag);
      return { t, due, never: !t.srvAt, pend: !!t._pendId, un: !t.srv, prio: t.wpx * (0.5 + centre) };
    });
  // safety cap: if more than SRV_MAX_FACES are in view, keep the largest / most centred ones
  const kept = live.sort((a, b) => b.prio - a.prio).slice(0, SRV_MAX_FACES);
  return kept.filter((x) => x.due > 0)
    .sort((a, b) => (b.never - a.never) || (b.pend - a.pend) || (b.un - a.un) || (Math.round(b.due / 250) - Math.round(a.due / 250)) || (b.prio - a.prio))
    .map((x) => x.t);
}

function applyServerKnown(t, f) {
  const v = viewOf(f.display || { mode: 'message', text: f.message || '' });
  t.srvMiss = 0; t.srvUnknownAt = 0; t.srv = true; t.label = f.name; t.personId = f.person_id; t.sim = f.similarity;
  t.objectId = v.objectId; t.filterId = v.filterId || ''; t.message = v.text; t.showName = v.showName; t.sizes = v.sizes; t.style = v.style;
  t.isSelf = !!f.is_self; t.acceptsPings = f.accepts_pings !== false;   // 0.6.0 (older servers: no pings cap anyway)
  t.gender = f.gender || '';   // v54: grammar only, never drawn as a label
  if (v34) v34.applyRecognize(t, f);
  if (t.personId && !t.isSelf && flagOn('meet')) maybeFirstMeet(t.personId, t.label, t.gender);
  if (f.birthday_today && birthday) birthday.noteFace(t.personId, t.label, t.isSelf, t.gender);   // v53: a flag only; the date never reaches this phone
  if (!t.recognisedAt) t.recognisedAt = performance.now();
  t._pendId = null; t._pendHits = 0;
}
async function serverStep(tracks, vw, vh, now) {
  if (srv.offline && now < srv.retryAt) return;
  if (srv.pend >= SRV_MAX_INFLIGHT) return;
  const order = srvOrder(tracks, vw, vh, now);
  if (!order.length) return; // no faces in view -> no network traffic
  // urgent = the first face in line is waiting for its first look or for its confirming answer (nothing else is rushed)
  const o0 = order[0], urgent = !!o0 && !o0.srv && (!o0.srvAt || !!o0._pendId || (o0.srvAsk === 1 && !o0.srvAns));
  // never more than ~45 % of the time on the embedding of this very request (a slow phone keeps a smooth camera)
  if (now - srv.last < (urgent ? Math.max(srvFast(), 1.2 * (srv.cost || 0)) : srvInterval())) return;
  if (srv.pend && !urgent) return;   // calm rechecks: one request at a time, as before
  const cand = order.slice(0, urgent && !perf.slow ? SRV_BATCH_URGENT : srvBatch());
  srv.last = now;
  const faces = [], c0 = performance.now();
  for (const t of cand) {
    try {
      const e0 = performance.now();
      const e = tracker.average(t, await embedTrack(t, vw, vh));   // v58: the server gets the track's averaged embedding
      const ems = performance.now() - e0;
      stats.emb = ema(stats.emb, ems, 0.2); stats.embN++; stats.embSamples.push(ems); if (stats.embSamples.length > 300) stats.embSamples.shift();
      t.srvAt = now; t.srvAsk = (t.srvAsk || 0) + 1;
      faces.push({ id: t.id, box: [t.box.x0, t.box.y0, t.box.x1, t.box.y1], embedding: Array.from(e, (v) => Math.round(v * 1e5) / 1e5) });
    } catch (err) { console.warn(err); }
  }
  srv.cost = ema(srv.cost, performance.now() - c0, 0.3);
  srv.batches.push(faces.map((f) => f.id)); if (srv.batches.length > 50) srv.batches.shift();
  if (!faces.length) return;
  srv.pend++; srv.inflight = true; srv.calls++;
  const sent = performance.now();
  api.recognize(faces, (v34 && v34.emergencyModeOn() && hasCap('emergency')) ? { emergency: true } : {}).then((r) => {
    if (srv.offline) { srv.offline = false; tracker.relabel(); setStatus(lt('srv.reconnected')); }
    srv.ok++; srv.lastError = null; stats.rtt = ema(stats.rtt, performance.now() - sent, 0.2);
    for (const f of r.faces) {
      const t = tracker.tracks.find((x) => x.id === f.id);
      if (!t) continue;
      t.embeds++; t.srvAns = (t.srvAns || 0) + 1;
      if (f.status === 'missing' && v34) {
        v34.applyRecognize(t, f);
        if (!t.recognisedAt) t.recognisedAt = performance.now();
      } else if (f.status === 'known') {
        // 0.4.0: 'display.items' (1-2 of name/message1/message2/object3d) + sizes; 0.10.1/combo3: up to 3; 0.3.0: one 'display.mode'; older: 'message'
        // v48: never show a name on a small/low-quality face, or on a single server hit.
        const weak = !identQuality(t) || (f.similarity != null && f.similarity < THR_FLOOR);
        if (weak) {
          t._pendId = null; t._pendHits = 0;
          t.srvMiss = (t.srvMiss || 0) + 1; t.srvUnknownAt = performance.now();
          if (t.srv && t.srvMiss >= 2) clearIdentity(t);
        } else if (t.personId && t.personId === f.person_id && t.label) {
          applyServerKnown(t, f);
        } else if (t._pendId === f.person_id && (t._pendHits || 0) >= 1) {
          if (performance.now() - (t._pendAt || 0) >= REC.confirmGap) applyServerKnown(t, f);   // else: wait for one more answer, not older than the first
        } else {
          if (t.label && t.personId !== f.person_id) clearIdentity(t);
          t._pendId = f.person_id; t._pendHits = 1; t._pendAt = performance.now();
        }
      } else {
        t._pendId = null; t._pendHits = 0;
        t.srvMiss = (t.srvMiss || 0) + 1; t.srvUnknownAt = performance.now();
        if (t.srv && t.srvMiss >= 2) clearIdentity(t);
      }
    }
  }).catch((e) => {
    srv.lastError = e;
    if (isDeadToken(e) && forgetServerProfile()) { setStatus(lt('srv.profileGone')); refreshFamily(); return; }
    const wasOffline = srv.offline;
    srv.offline = true;
    srv.retryAt = performance.now() + (e.status === 401 ? 15000 : 5000);
    if (!wasOffline) {
      for (const t of tracker.tracks) if (t.srv) { t.srv = false; t.label = null; t.message = ''; t.objectId = ''; t.showName = true; t.sizes = null; t.style = null; }
      tracker.relabel();
      const local = gallery.people.length ? 'srv.continueLocal' : 'srv.retrySoon';
      setStatus(e.status === 401 ? lt(adv ? 'srv.badTokenAdv' : 'srv.profileNotFound')
        : () => tr('srv.offlineCont', { what: tr(local) }));
    }
  }).finally(() => { srv.pend = Math.max(0, srv.pend - 1); srv.inflight = srv.pend > 0; });
}

// v18: «γιατί άγνωστο» — small hint under faces without a name, ONLY in the hidden advanced mode
const WHY_TEXT = new Proxy({}, { get: (_, k) => tr('why.' + String(k)) });   // why.small / turned / lost / unknown / wait
const whyEls = new Map();
function renderWhy(tracks, vw, vh) {
  const live = new Set();
  if (adv && mode === 'scan' && serverOn() && !srv.offline && vw) {
    const W = labels.W, H = labels.H, sc = Math.max(W / vw, H / vh), ox = (W - vw * sc) / 2, oy = (H - vh * sc) / 2;
    for (const t of tracks) {
      if (t.label || t.missed > 3 || unrecMs(t, performance.now()) < UNK.delay) continue;   // v59: same 5 s delay as «?»
      const k = whyNot(t) || (t.srvUnknownAt ? 'unknown' : 'wait');
      t.why = k; live.add(t.id);
      let el = whyEls.get(t.id);
      if (!el) { el = document.createElement('div'); el.className = 'why'; $('bubbles').appendChild(el); whyEls.set(t.id, el); }
      const txt = '? ' + WHY_TEXT[k];
      if (el.textContent !== txt) el.textContent = txt;
      let x0 = t.box.x0 * vw * sc + ox, x1 = t.box.x1 * vw * sc + ox; const y1 = t.box.y1 * vh * sc + oy;
      if (labels.mirror) [x0, x1] = [W - x1, W - x0];
      el.style.transform = `translate(${(x0 + x1) / 2}px, ${y1 + 4}px) translate(-50%, 0)`;
    }
  }
  for (const [id, el] of whyEls) if (!live.has(id)) { el.remove(); whyEls.delete(id); }
}

// message bubbles above the 3D names (server mode only; local people have no message)
const bubbleEls = new Map();
function renderBubbles() {
  const live = new Set();
  if (mode === 'scan') {
    for (const [id, rec] of labels.meshes) {
      if (!rec.msg || rec.sx === undefined) continue;
      live.add(id);
      let el = bubbleEls.get(id);
      if (!el) { el = document.createElement('div'); el.className = 'bubble'; $('bubbles').appendChild(el); bubbleEls.set(id, el); }
      if (el.textContent !== rec.msg) el.textContent = rec.msg;
      const fs = Math.round(16 * (rec.textScale || 1)) + 'px';   // the person's «μέγεθος σχολίου»
      if (el.style.fontSize !== fs) el.style.fontSize = fs;
      const top = rec.top ?? rec.sy - rec.ss * 1.2;      // above the name / 3D object stack
      // v39: keep the bubble above the stack (and above the face). If the top bar is tight, sit just under it
      // rather than falling over the face.
      const pad = 64, h = el.offsetHeight || 24;
      const y = Math.max(top, pad + h);
      el.style.transform = `translate(${rec.sx}px, ${y}px) translate(-50%, -100%)`;
    }
  }
  for (const [id, el] of bubbleEls) if (!live.has(id)) { el.remove(); bubbleEls.delete(id); }
}

// v52: drop every per-face overlay (3D name/object/filter/greeting + HTML bubbles/hints/HUD + leftover ping floats)
function clearFaceOverlays() {
  try { labels.clear(); } catch (_) {}
  for (const [id, el] of whyEls) { try { el.remove(); } catch (_) {} whyEls.delete(id); }
  for (const [id, el] of bubbleEls) { try { el.remove(); } catch (_) {} bubbleEls.delete(id); }
  if (v34 && v34.tickHud) try { v34.tickHud([], 1, 1); } catch (_) {}
  const fx = $('pingFx'); if (fx) fx.replaceChildren();
}
function onCameraHidden() {
  tracker.tracks = [];
  clearFaceOverlays();
}
window.__ar.clearFaceOverlays = clearFaceOverlays;
document.addEventListener('visibilitychange', () => { if (document.hidden) onCameraHidden(); });
window.addEventListener('pagehide', onCameraHidden);

// ---------- server enrollment ----------
const SRV_STEPS = [
  { msg: 'step.front', ok: (p) => Math.abs(p.yaw) < 10 && p.pitch > -9 && p.pitch < 12 },
  { msg: 'step.side', ok: (p) => ['left', 'right'].includes(server.classifyPose(p)) && Math.abs(p.yaw) > 18, sign: 'yaw' },
  { msg: 'step.other', ok: (p, st) => ['left', 'right'].includes(server.classifyPose(p)) && Math.abs(p.yaw) > 18 && Math.sign(p.yaw) !== st.yawSign },
  { msg: 'step.up', ok: (p) => server.classifyPose(p) === 'up' },
  { msg: 'step.down', ok: (p) => server.classifyPose(p) === 'down' },
  { msg: 'step.profile', ok: (p) => server.classifyPose(p).startsWith('profile'), sign: 'yaw2', optional: true },
  { msg: 'step.profile2', ok: (p, st) => server.classifyPose(p).startsWith('profile') && Math.sign(p.yaw) !== st.yaw2Sign, optional: true },
];
const SRV_WAIT = 10000, SRV_WAIT_OPTIONAL = 6000, SRV_GAP = 600;

// Open enrollment: when the server says so, anyone with the address can create their profile without the family key.
let srvOpen = null; // null = unknown, true/false = as reported by /health
let srvReach = null; // null = unknown, true/false = did the last /health answer
function applyOpenEnrollment() {
  // v32: «invite» mode -> an invite code field (the family key stays for the administrator, advanced mode only)
  const inv = enrollMode() === 'invite';
  $('enFamKey').classList.toggle('hidden', srvOpen === true || (inv && !adv));
  $('enInvite').classList.toggle('hidden', !inv);   // the hint itself is the enrolment message (en.inviteHint)
  if (inv && !$('enInvite').value) $('enInvite').value = inviteGet();
}
async function checkOpenEnrollment() {
  if (!cfg.url) return srvOpen;
  try { srvOpen = !!noteHealth(await api.health(4000)).open_enrollment; srvReach = true; } catch { srvReach = false; /* keep last known */ }
  applyOpenEnrollment();
  return srvOpen;
}

function enrollToServer() { return !!en.safetyId || (!!cfg.url && !$('enSrv').classList.contains('hidden') && $('enToSrv').checked); }

function setupEnrollServer(existing, keepCheck = false) {
  const can = !!cfg.url && !existing;
  $('enSrv').classList.toggle('hidden', !can);
  if (!can) { $('enName').disabled = !!existing; if ($('enGender')) $('enGender').classList.add('hidden'); return; }
  if (!keepCheck) $('enToSrv').checked = true;
  const on = $('enToSrv').checked, registered = !!cfg.token;
  $('enSrvFields').classList.toggle('hidden', !on || registered);
  if ($('enGender')) $('enGender').classList.toggle('hidden', !on || registered);  // v54: ask gender when creating a new profile
  if (on && registered) {
    $('enName').value = cfg.name || ''; $('enName').disabled = true;
    setMsg(lt('en.srvAdd', { who: cfg.name ? ` («${cfg.name}»)` : '' }));
  } else {
    $('enName').disabled = false;
    if (on) {
      const hint = () => setMsg(lt(srvOpen === true ? 'en.srvHintOpen' : enrollMode() === 'invite' ? 'en.inviteHint' : enrollMode() === 'closed' && !adv && srvHealth && srvHealth.enroll_mode ? 'en.closedHint' : 'en.srvHintKey'));
      applyOpenEnrollment(); hint();
      const shown = $('enMsg').textContent;
      checkOpenEnrollment().then(() => {
        if (mode !== 'enroll' || existing !== en.person) return;
        if (srvReach === false && !en.auto && !en.samples.length) {
          // Server unreachable: fall back to on-device enrollment (the user can tick ☁️ again to retry).
          $('enToSrv').checked = false; $('enSrvFields').classList.add('hidden');
          setMsg(lt('en.srvOffline'));
        } else if ($('enMsg').textContent === shown) hint();
      });
    }
  }
}

async function enrollFrameServer(face, pose, vw, vh, now) {
  const step = en.steps[en.step];
  const taken = en.samples.filter((s) => s.step === en.step).length;
  const wait = now - en.stepStart;
  if (pose && step.ok(pose, en.st) && now - en.lastCap > SRV_GAP) {
    en.lastCap = now;
    if (step.sign === 'yaw') en.st.yawSign = Math.sign(pose.yaw);
    if (step.sign === 'yaw2') en.st.yaw2Sign = Math.sign(pose.yaw);
    await capture(face, vw, vh, pose);
    en.samples[en.samples.length - 1].step = en.step;
    if (taken + 1 >= PER_STEP) nextStep();
  } else if ((taken > 0 && wait > STEP_TIMEOUT) || wait > (step.optional ? SRV_WAIT_OPTIONAL : SRV_WAIT)) {
    nextStep(); // skip: the server will tell us what is still missing
  }
}

// JPEG of the area around the face (not the whole room), full camera resolution
let jpegCanvas = null;
async function frameJpeg(face, vw, vh) {
  const w = face.x1 - face.x0, h = face.y1 - face.y0, cx = (face.x0 + face.x1) / 2, cy = (face.y0 + face.y1) / 2;
  const half = Math.max(w, h) * 1.1;
  const x0 = Math.max(0, Math.round(cx - half)), y0 = Math.max(0, Math.round(cy - half * 1.1));
  const x1 = Math.min(vw, Math.round(cx + half)), y1 = Math.min(vh, Math.round(cy + half));
  const cw = Math.max(2, x1 - x0), ch = Math.max(2, y1 - y0);
  if (!jpegCanvas) jpegCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(cw, ch) : document.createElement('canvas');
  jpegCanvas.width = cw; jpegCanvas.height = ch;
  jpegCanvas.getContext('2d').drawImage(frameCanvas, x0, y0, cw, ch, 0, 0, cw, ch);
  if (jpegCanvas.convertToBlob) return jpegCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return new Promise((r) => jpegCanvas.toBlob(r, 'image/jpeg', 0.92));
}

async function saveEnrollServer() {
  const send = en.samples.filter((s) => s.blob && !s.sent);
  if (!send.length) { setMsg(lt('en.noNew')); return; }
  $('enSave').disabled = true; $('enAuto').disabled = true;
  const result = { ok: 0, rejected: {}, enrollment: null };
  try {
    if (en.safetyId && v34) {
      let i = 0;
      const r = await v34.saveSafetyFrames(send, en.safetyId, { onProgress: (i, n) => setMsg(lt('en.sending', { i, n })) });
      Object.assign(result, r);
      window.__ar.lastServerEnroll = result;
      const enr = result.enrollment;
      const rej = Object.entries(result.rejected || {}).map(([w, n]) => `${n}× ${w}`).join('· ');
      const head = () => tr(rej ? 'en.sentHeadRej' : 'en.sentHead', { ok: result.ok, rej });
      if (enr && enr.active) {
        setMsg(() => tr('en.srvReady', { head: head(), n: enr.frames }));
        setTimeout(() => { if (mode === 'enroll') closeEnroll(); }, 800);
      } else {
        const miss = enr ? enr.missing_poses : [];
        const need = enr ? enr.frames_still_needed : 0;
        setMsg(() => tr(miss && miss.length ? 'en.srvNeedMoreMiss' : 'en.srvNeedMore', { head: head(), need, miss: server.posesEl(miss) }));
      }
      return;
    }
    if (!cfg.token) {
      const name = $('enName').value.trim(), key = $('enFamKey').value.trim();
      if (!name) { setMsg(lt('en.needName')); return; }
      const gPick = gender && gender.enrollValue();
      if (!gPick) { setMsg(tr('gen.need')); const box = $('enGender'); if (box) box.classList.remove('hidden'); return; }
      if (!consentOk() && !(await askConsent(false))) { setMsg(lt('cs.not')); return; }
      if (!key && srvOpen !== true) await checkOpenEnrollment();
      const invite = enrollMode() === 'invite' ? cleanInvite($('enInvite').value) : '';
      if (!key && srvOpen !== true) {
        applyOpenEnrollment();
        if (enrollMode() === 'invite') { if (!invite) { setMsg(() => '⚠️ ' + tr('common.error', { e: tr('err.invite_required') })); $('enInvite').focus(); return; } }
        else { setMsg(lt(enrollMode() === 'closed' && !adv ? 'en.closedHint' : 'en.needKey')); return; }
      }
      setMsg(lt('en.creating'));
      let r;
      try {
        const c = consentGet();
        r = await api.createPerson(key || null, name, $('enSrvMsg').value.trim(), $('enSrvFamily').checked ? 'family' : 'selected',
          { consent: !!c, consentVersion: c ? c.v : '', invite, deviceId: deviceId(), gender: gPick });
      } catch (e) {
        if (e.status === 401 && e.code === 'family_key_required') { srvOpen = false; applyOpenEnrollment(); }
        if (/^invite_/.test(e.code || '')) { srvOpen = false; if (srvHealth) srvHealth.enroll_mode = 'invite'; applyOpenEnrollment(); }
        throw e;
      }
      inviteClear(); $('enInvite').value = '';
      cfg.token = r.token; cfg.personId = r.person.id; cfg.name = r.person.name; server.saveCfg(cfg);
      if (gender) { gender.own = (r.person && r.person.gender) || gPick; gender.markAsked(); }
      $('enFamKey').value = '';
      if (adv) showToken(r.token);   // normal users: the token stays on this phone, no technical screen
      syncServerUi();
      if (account) account.linkAfterEnroll();   // v37: signed in first (no profile yet) -> link the new profile
    }
    if (!cfg.personId) { const me = await api.me(); cfg.personId = me.id; cfg.name = me.name; server.saveCfg(cfg); }
    let i = 0;
    for (const s of send) {
      setMsg(lt('en.sending', { i: ++i, n: send.length }));
      try {
        const r = await api.addFrame(cfg.personId, s.label, s.blob);
        s.sent = true; s.el.classList.add('ok'); result.ok++; result.enrollment = r.enrollment;
      } catch (e) {
        if (e.status === 0 || e.status === 401) throw e;
        s.sent = true; s.el.classList.add('bad'); s.el.title = server.errEl(e);
        const why = server.errEl(e); result.rejected[why] = (result.rejected[why] || 0) + 1;
        if (e.detail && e.detail.enrollment) result.enrollment = e.detail.enrollment;
      }
    }
    window.__ar.lastServerEnroll = result;
    refreshFamily();
    const enr = result.enrollment;
    const rej = Object.entries(result.rejected).map(([w, n]) => `${n}× ${w}`).join('· ');
    const head = () => tr(rej ? 'en.sentHeadRej' : 'en.sentHead', { ok: result.ok, rej });
    if (enr && enr.active) {
      cfg.enabled = true; server.saveCfg(cfg); syncServerUi(); tracker.relabel();
      setMsg(() => tr('en.srvReady', { head: head(), n: enr.frames }));
      setStatus(lt('en.srvReadyStatus'));
      setTimeout(async () => {   // v17: close soon after a successful save; v38: then the guided basics (object / text / ready)
        if (mode === 'enroll' && $('tokSheet').classList.contains('hidden')) {
          const g = en.guided; en.guided = false;
          await closeEnroll();
          if (g && onboard && cfg.token) onboard.open();
          else runAsks();
        }
      }, 1200);
    } else {
      const miss = enr ? enr.missing_poses : [];
      const need = enr ? enr.frames_still_needed : 0;
      setMsg(() => tr(miss.length ? 'en.srvNeedMoreMiss' : 'en.srvNeedMore', { head: head(), need, miss: server.posesEl(miss) }));
    }
  } catch (e) {
    if (isDeadToken(e) && forgetServerProfile()) {
      setupEnrollServer(null, true);
      setMsg(lt('en.srvGone'));
      return;
    }
    setMsg(() => '⚠️ ' + (e.code === 'offline' || e.code === 'timeout'
      ? tr(adv ? 'en.srvNoAnswerAdv' : 'en.srvOffline2')
      : tr('common.error', { e: errMsg(e) })));
  } finally {
    $('enAuto').disabled = false;
    $('enSave').disabled = !en.samples.some((s) => s.blob && !s.sent);
  }
}

function showToken(tok) {
  $('tokVal').value = tok; $('tokCopied').textContent = '';
  $('tokSheet').classList.remove('hidden');
}
$('tokCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('tokVal').value); $('tokCopied').textContent = tr('tok.copied'); }
  catch (e) { $('tokVal').select(); document.execCommand && document.execCommand('copy'); $('tokCopied').textContent = tr('tok.selected'); }
};
$('tokOk').onclick = () => { $('tokVal').value = ''; $('tokSheet').classList.add('hidden'); };

// ---------- server settings + permissions ----------
function syncServerUi() {
  $('srvUrl').value = cfg.url || '';
  $('srvUrlNote').textContent = tr(!cfg.url ? 'srv.noUrl' : server.isDefaultUrl(cfg) ? 'srv.isDefault' : 'srv.custom');
  $('srvDefault').classList.toggle('hidden', server.isDefaultUrl(cfg));
  $('srvToken').value = cfg.token || '';
  $('srvOn').checked = !!cfg.enabled;
  $('srvOn').disabled = !(cfg.url && cfg.token);
  syncEnrollBtn();
  $('privacyNote').textContent = tr(serverOn() ? 'privacy.server' : 'privacy.local');
  syncMenu();
}
function initServerUi() {
  syncServerUi();
  $('srvUrl').onchange = () => {
    server.setUserUrl(cfg, $('srvUrl').value); srvOpen = null; srvReach = null; srv.offline = false;
    server.saveCfg(cfg); syncServerUi(); fam.people = null; fam.count = null; refreshFamily();
    if (!cfg.url) setText($('srvInfo'), lt('srv.disabled'));
  };
  $('srvDefault').onclick = () => {
    server.resetUrl(cfg); srvOpen = null; srvReach = null; srv.offline = false;
    server.saveCfg(cfg); syncServerUi(); refreshServer(true); refreshFamily();
  };
  $('srvToken').onchange = () => { cfg.token = $('srvToken').value.trim(); cfg.personId = null; cfg.name = ''; server.saveCfg(cfg); syncServerUi(); refreshFamily(); };
  $('srvTest').onclick = () => refreshServer(true);
  $('srvOn').onchange = () => {
    cfg.enabled = $('srvOn').checked; server.saveCfg(cfg); srv.offline = false;
    for (const t of tracker.tracks) { t.srv = false; t.message = ''; t.objectId = ''; t.showName = true; t.sizes = null; t.style = null; }
    tracker.relabel(); syncServerUi(); reloadPeople();
    setStatus(lt(cfg.enabled ? 'srv.modeServer' : 'srv.modeLocal'));
  };
  $('srvLogout').onclick = () => {
    if (cfg.token && !confirm(tr('srv.logoutConfirm'))) return;
    if (account) account.signOutDevice();
    Object.assign(cfg, { token: '', personId: null, name: '', enabled: false, account: null }); server.saveCfg(cfg);
    syncServerUi(); $('srvMe').classList.add('hidden'); setText($('srvInfo'), lt('srv.loggedOut')); tracker.relabel(); refreshFamily();
  };
  $('srvMsgSave').onclick = async () => {
    const f = { message: $('srvMsg').value.trim() };
    let note = '';
    if (hasCap('display')) {
      const items = selItems();
      Object.assign(f, { message2: $('srvMsg2').value.trim(), object_id: dispObj });
      if (hasCap('combo')) f.display_items = items;
      else f.display_mode = ({ message1: 'message', message2: 'message2', object3d: 'object3d' })[items[0]] || 'message';
      if (hasCap('styles')) f.text_style = dispStyle;
      if (hasCap('sizes')) Object.assign(f, { size_name: +$('szName').value, size_text: +$('szText').value, size_object: +$('szObj').value });
      if (hasCap('events') || hasCap('display')) f.name_filter = dispFilt || '';
      const empty = [['message1', f.message, 'srv.msg1'], ['message2', f.message2, 'srv.msg2']].filter(([k, t]) => items.includes(k) && !t).map((x) => x[2]);
      if (empty.length) note = tr('srv.emptyNote', { what: empty.map((k) => tr(k)).join(tr('srv.and')) });
    }
    const btn = $('srvMsgSave'); btn.disabled = true;
    try {
      await api.patchMe(cfg.personId, f); dispDirty = false;
      msgHistAdd(f.message2, f.message);   // v23: remember what I typed (most recent first)
      const ok = tr(hasCap('display') ? 'srv.saved' : 'srv.msgSaved') + note;
      setText($('srvInfo'), ok);
      closePeople(); setStatus(ok);   // v17: a successful save closes the settings panel
    }
    catch (e) {   // failure: panel stays open with the error
      if (isDeadToken(e) && forgetServerProfile()) infoWithEnroll(tr('srv.profileGone'));
      else $('srvInfo').textContent = '⚠️ ' + errMsg(e);
      if (setPage !== 'profile') toast('⚠️ ' + errMsg(e));   // v29: the info line lives on «Το προφίλ μου»
    }
    finally { btn.disabled = false; }
  };
  // object picker (from the registry in objects3d.js)
  for (const o of OBJECTS) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.obj = o.id; b.title = o.name; b.dataset.i18nTitle = 'obj.' + o.id;
    if (o.thumb) { const im = new Image(); im.loading = 'lazy'; im.decoding = 'async'; im.alt = ''; im.width = im.height = 48; im.src = assetUrl(o.thumb); b.appendChild(im); }
    else { const e = document.createElement('span'); e.className = 'emo'; e.textContent = o.emoji; b.appendChild(e); }
    const t = document.createElement('span'); t.textContent = o.name; t.dataset.i18n = 'obj.' + o.id; b.appendChild(t);   // v27: relabelled by applyI18n
    b.onclick = () => { pickObject(o.id); dispDirty = true; autoPick('object3d'); };
    $('objPick').appendChild(b);
  }
  for (const b of itemBoxes()) b.onchange = () => { dispDirty = true; syncItems(b); if (b.value === 'object3d' && b.checked) pickObject(dispObj); };
  $('srvMsg').oninput = () => { autoPick('message1'); updatePreview(); };
  $('srvMsg2').oninput = () => { autoPick('message2'); updatePreview(); };
  renderMsgHist();
  for (const id of ['szName', 'szText', 'szObj']) $(id).oninput = () => { dispDirty = true; showSize(id); updatePreview(); };
  for (const b of $('stylePick').children) b.onclick = () => { pickStyle(b.dataset.style); dispDirty = true; };
  renderFiltPick();
  setupGroups();
  $('srvFamily').onchange = async () => {
    try { await api.patchMe(cfg.personId, { visibility: $('srvFamily').checked ? 'family' : 'selected' }); await refreshServer(); }
    catch (e) { $('srvInfo').textContent = '⚠️ ' + errMsg(e); $('srvFamily').checked = !$('srvFamily').checked; }
  };
  $('srvDelMe').onclick = () => openDelete();   // v32: same full delete as Settings → Απόρρητο
  $('srvMsgSave2').onclick = () => $('srvMsgSave').click();   // v29: same save from «Εμφάνιση και ήχος»
  const btnPeople = $('btnPeople').onclick;
  $('btnPeople').onclick = () => { btnPeople(); refreshServer(); };
}

let dispObj = DEFAULT_OBJECT, dispStyle = 'bold', dispFilt = '';
const STYLE_NAMES = { bold: 1, curved: 1, soft: 1 };   // known styles (labels: i18n sty.*)
function pickFilt(id) {
  const f = filterInfo(id); const had = !!dispFilt; dispFilt = f.id; renderFiltPick(); updatePreview(); dispDirty = true; if (f.id && !had) achievements.noteFilter();
}
function renderFiltPick() {
  const box = $('filtPick'); if (!box) return;
  box.innerHTML = '';
  const season = seasonNow();
  const note = $('filtSeason');
  if (note) {
    if (season) { note.textContent = tr('filt.seasonOn', { name: tr('filt.' + season) }); note.classList.remove('hidden'); }
    else note.classList.add('hidden');
  }
  for (const f of FILTERS) {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'radio');
    b.dataset.filt = f.id; b.textContent = f.emoji; b.title = tr(f.key); b.setAttribute('aria-label', tr(f.key));
    const on = (f.id || '') === (dispFilt || ''); b.classList.toggle('sel', on); b.setAttribute('aria-checked', on);
    b.onclick = () => pickFilt(f.id);
    box.appendChild(b);
  }
}
function pickStyle(st) {
  dispStyle = STYLE_NAMES[st] ? st : 'bold';
  for (const b of $('stylePick').children) { const on = b.dataset.style === dispStyle; b.classList.toggle('sel', on); b.setAttribute('aria-checked', on); }
  updatePreview();
}
// «Ποιος με βλέπει» (server 0.5.0): Όλοι / only members of the groups I tick
let privMe = null, grpSearchTimer = 0, grpSearchSeq = 0;
function setupGroups() {
  const info = (t) => { $('grpInfo').textContent = t; };
  for (const id of ['privAll', 'privGroups']) $(id).onchange = async () => {
    const mode = $('privGroups').checked ? 'groups' : 'everyone';
    try { await api.patchMe(cfg.personId, { visibility: mode }); info(tr(mode === 'everyone' ? 'vis.setAll' : 'vis.setGroups')); await refreshGroups(); }
    catch (e) { info('⚠️ ' + errMsg(e)); await refreshGroups(); }
  };
  $('grpSearch').oninput = () => { clearTimeout(grpSearchTimer); grpSearchTimer = setTimeout(searchGroups, 350); };
  $('grpCreate').onclick = async () => {
    const name = $('grpNewName').value.trim().replace(/\s+/g, ' ');
    if (name.length < 2) return info(tr('grp.short'));
    try {
      const r = await api.createGroup(name);
      $('grpNewName').value = '';
      await seeMe(r.group.id, true, r.groups);
      info(tr('grp.created', { name: r.group.name }));
    } catch (e) { info('⚠️ ' + errMsg(e)); }
  };
}
async function seeMe(gid, on, groups) {   // tick / untick «με βλέπει» for one of my groups
  const ids = new Set((groups || []).filter((g) => g.sees_me).map((g) => g.id));
  on ? ids.add(gid) : ids.delete(gid);
  await api.patchMe(cfg.personId, { visible_groups: [...ids] });
  await refreshGroups();
}
async function searchGroups() {
  const q = $('grpSearch').value.trim(), ul = $('grpResults'), seq = ++grpSearchSeq;
  if (q.length < 2) { ul.innerHTML = q ? `<li class="small">${escapeHtml(tr('grp.type2'))}</li>` : ''; return; }
  try {
    const { groups } = await api.searchGroups(q);
    if (seq !== grpSearchSeq) return;
    ul.innerHTML = groups.length ? '' : `<li class="small">${escapeHtml(tr('grp.none'))}</li>`;
    for (const g of groups) {
      const li = document.createElement('li');
      li.innerHTML = '<span class="gname"></span><button type="button"></button>';
      li.querySelector('.gname').textContent = g.name;
      const b = li.querySelector('button');
      if (g.member) { b.textContent = tr('grp.member'); b.disabled = true; }
      else {
        b.textContent = tr('grp.join');
        b.onclick = async () => {
          b.disabled = true;
          try { const r = await api.joinGroup(g.id); await seeMe(g.id, true, r.groups); $('grpInfo').textContent = tr('grp.joined', { name: g.name }); searchGroups(); }
          catch (e) { b.disabled = false; $('grpInfo').textContent = '⚠️ ' + errMsg(e); }
        };
      }
      ul.appendChild(li);
    }
  } catch (e) { if (seq === grpSearchSeq) ul.innerHTML = `<li class="small">⚠️ ${escapeHtml(errMsg(e))}</li>`; }
}
async function refreshGroups(me = null) {
  const box = $('srvPrivBox');
  if (!hasCap('groups') || !cfg.token) { box.classList.add('hidden'); return; }
  try {
    if (!me) me = await api.me();
    privMe = me;
    const mode = (me.privacy && me.privacy.mode) || (me.visibility === 'family' ? 'everyone' : 'groups');
    $('privAll').checked = mode === 'everyone'; $('privGroups').checked = mode === 'groups';
    const { groups } = await api.myGroups();
    const ul = $('grpMine'); ul.innerHTML = '';
    const ticked = groups.filter((g) => g.sees_me).length;
    $('privNote').textContent = tr(mode === 'everyone' ? 'vis.noteAll' : ticked ? 'vis.noteGroups' : 'vis.noteNone');
    if (!groups.length) ul.innerHTML = `<li class="small">${escapeHtml(tr('grp.noGroups'))}</li>`;
    for (const g of groups) {
      const li = document.createElement('li');
      li.innerHTML = '<label class="check"><input type="checkbox"> <span class="gname"></span></label> <span class="small"></span><button type="button" class="danger"></button>';
      li.querySelector('button').textContent = tr('grp.leave');
      li.querySelector('.gname').textContent = g.name;
      const who = (g.member_names || []).filter(Boolean);
      li.querySelector('.small').textContent = `${plural(g.members)}` + (who.length ? ': ' + who.slice(0, 6).join(', ') + (who.length > 6 ? '…' : '') : '');
      const cb = li.querySelector('input');
      cb.checked = !!g.sees_me; cb.disabled = mode !== 'groups'; cb.title = tr('grp.seesMe');
      cb.setAttribute('aria-label', tr('grp.seesMeAria', { name: g.name }));
      cb.onchange = async () => {
        try { await seeMe(g.id, cb.checked, groups); $('grpInfo').textContent = tr(cb.checked ? 'grp.seesOn' : 'grp.seesOff', { name: g.name }); }
        catch (e) { cb.checked = !cb.checked; $('grpInfo').textContent = '⚠️ ' + errMsg(e); }
      };
      li.querySelector('button').onclick = async () => {
        if (!confirm(tr('grp.leaveConfirm', { name: g.name }))) return;
        try { await api.leaveGroup(g.id); $('grpInfo').textContent = tr('grp.left', { name: g.name }); await refreshGroups(); if ($('grpSearch').value.trim()) searchGroups(); }
        catch (e) { $('grpInfo').textContent = '⚠️ ' + errMsg(e); }
      };
      ul.appendChild(li);
    }
    box.classList.remove('hidden');
  } catch (e) { $('grpInfo').textContent = '⚠️ ' + errMsg(e); }
}
function pickObject(id) {
  dispObj = objectInfo(id).id;
  const box = $('objPick'); let sel = null;
  for (const b of box.children) { b.classList.toggle('sel', b.dataset.obj === dispObj); if (b.dataset.obj === dispObj) sel = b; }
  if (sel && box.clientHeight) {   // ~44 objects: keep the chosen one visible inside the scrolling grid (not the page)
    const r = sel.getBoundingClientRect(), br = box.getBoundingClientRect();
    if (r.top < br.top) box.scrollTop += r.top - br.top - 4; else if (r.bottom > br.bottom) box.scrollTop += r.bottom - br.bottom + 4;
  }
  updatePreview();
}

// «Τι βλέπουν οι άλλοι»: 0.4.0 = 1-2 of name/message1/message2/object3d (+ sizes); 0.10.1 = up to 3;
// 0.3.0 = the name always + exactly one of the other three; 0.2.0 = message only.
function itemBoxes() { return [...document.querySelectorAll('.dispItem')]; }
function activeBoxes() { return itemBoxes().filter((b) => dispMulti || b.value !== 'name'); }
const selItems = () => activeBoxes().filter((b) => b.checked).map((b) => b.value);
const itemMax = () => (dispMulti && hasCap('combo3') ? 3 : 2);
function syncItems(changed = null) {
  const boxes = activeBoxes();
  let warn = '';
  const max = itemMax();
  if (!dispMulti) {
    if (changed && changed.checked) for (const b of boxes) if (b !== changed) b.checked = false;
    if (!boxes.some((b) => b.checked)) { (changed || boxes[0]).checked = true; if (changed) warn = tr('disp.warnOne'); }
    for (const b of boxes) b.disabled = false;
  } else {
    if (changed && changed.checked && boxes.filter((b) => b.checked).length > max) { changed.checked = false; warn = tr(max >= 3 ? 'disp.warnMax3' : 'disp.warnMax'); }
    if (!boxes.some((b) => b.checked)) { (changed || boxes[0]).checked = true; warn = tr('disp.warnMin'); }
    const n = boxes.filter((b) => b.checked).length;
    for (const b of boxes) b.disabled = !b.checked && n >= max;
  }
  const n = selItems().length;
  $('dispHint').textContent = dispMulti ? tr(max >= 3 ? 'disp.hintThree' : 'disp.hintTwo', { n, warn }) : tr('disp.hintOne', { warn });
  $('dispHint2').textContent = $('dispHint').textContent;   // v29: same hint next to the 3D object («Εμφάνιση»)
  updatePreview();
}
function autoPick(item) {   // typing a message / tapping an object ticks it, if there is room
  const b = activeBoxes().find((x) => x.value === item);
  if (!b || b.checked || (dispMulti && selItems().length >= itemMax())) return;
  b.checked = true; dispDirty = true; syncItems(b);
}
function setItems(items) { for (const b of itemBoxes()) b.checked = items.includes(b.value); syncItems(); }
function showSize(id) { const el = $(id); el.nextElementSibling.textContent = '×' + (+el.value).toFixed(1); }
function setSizes(sz = {}) {
  for (const [id, k] of [['szName', 'name'], ['szText', 'text'], ['szObj', 'object']]) { $(id).value = Math.min(2, Math.max(0.5, +sz[k] || 1)); showSize(id); }
}
async function refreshServer(verbose = false) {
  const info = $('srvInfo'), advInfo = $('srvAdvInfo');
  advInfo.textContent = '';
  if (!cfg.url) {
    setText(info, tr('srv.offlineHere'));
    if (adv) advInfo.textContent = tr('srv.noServerAdv');
    return;
  }
  if (verbose) setText(info, tr('srv.checking'));
  try {
    const h = noteHealth(await api.health());
    srvOpen = !!h.open_enrollment; applyOpenEnrollment();
    if (adv) advInfo.textContent = tr('srv.healthOk', { v: h.version || '?', n: h.people }) + (hasCap('display') ? '' : tr('srv.healthOld'));
    if (!cfg.token) {
      $('srvMe').classList.add('hidden');
      infoWithEnroll(tr('srv.connNoProfile') + (srvOpen ? '' : tr('srv.needKeyNote')) + (adv ? tr('srv.orToken') : '.'));
      return;
    }
    let me;
    try { me = await api.me(); } catch (e) { e.fromMe = true; throw e; }
    cfg.personId = me.id; cfg.name = me.name; server.saveCfg(cfg);
    if (account) { account.noteMe(me); account.maybeHint(); }
    if (onboard && me.enrollment && me.enrollment.active) onboard.markDone();   // v38: already set up -> never sent through the guide
    consentSync(me);
    const { people } = await api.people();
    const e = me.enrollment;
    setText(info, tr('srv.connAs', { name: me.name }) + (e.active ? tr('srv.profileReady')
      : tr('srv.missingShots', { miss: server.posesEl(e.missing_poses) || e.frames_still_needed })));
    if (adv) advInfo.textContent += tr('srv.profileInfo', { id: me.id, n: e.frames });
    $('srvMe').classList.remove('hidden');
    // «Τι βλέπουν οι άλλοι»: 0.4.0 two items + sizes; 0.10.1 three items; 0.3.0 one item; older servers: the one message only
    const disp = hasCap('display');
    dispMulti = disp && hasCap('combo');
    for (const el of document.querySelectorAll('#people .disp-only')) el.classList.toggle('hidden', !disp);
    for (const el of document.querySelectorAll('#people .combo-only')) el.classList.toggle('hidden', !dispMulti);
    for (const el of document.querySelectorAll('#people .sizes-only')) el.classList.toggle('hidden', !(disp && hasCap('sizes')));
    for (const el of document.querySelectorAll('#people .styles-only')) el.classList.toggle('hidden', !(disp && hasCap('styles')));
    for (const el of document.querySelectorAll('#people .pings-only')) el.classList.toggle('hidden', !hasCap('pings'));
    if (hasCap('pings')) { ping.accept = me.accept_pings !== false; $('srvPings').checked = ping.accept; }
    if (v34) { try { v34.fillEmergency(me); v34.syncV34Ui(); } catch (_) {} }
    if (nearby) { try { nearby.sync(); } catch (_) {} }   // v50
    if (gender) { try { gender.own = me.gender || ''; if (me.gender) gender.markAsked(); gender.renderPage(); } catch (_) {} }
    try { maybeJoinEventCode(); } catch (_) {}
    $('srvDispOld').classList.toggle('hidden', dispMulti);
    $('srvDispOld').dataset.i18n = disp ? 'srv.old04Combo' : 'srv.old04'; $('srvDispOld').textContent = tr($('srvDispOld').dataset.i18n);
    $('dispTitle').dataset.i18n = disp ? 'disp.title' : 'disp.titleOld'; $('dispTitle').textContent = tr($('dispTitle').dataset.i18n);
    const editing = [$('srvMsg'), $('srvMsg2')].includes(document.activeElement);
    if (!editing && !dispDirty) {
      $('srvMsg').value = me.message || '';
      $('srvMsg2').value = me.message2 || '';
      if (disp) {
        setItems(Array.isArray(me.display_items) && dispMulti ? me.display_items : ['name', ITEM_OF_MODE[me.display_mode] || 'message1']);
        setSizes(me.sizes);
        pickStyle(me.text_style || 'bold');
        pickObject(me.object_id || DEFAULT_OBJECT);
        pickFilt(me.name_filter || (me.display && me.display.filter) || '');
      }
    }
    refreshGroups(me);   // 0.5.0 only; hidden on older servers
    const fam = me.visibility === 'family';
    $('srvFamily').checked = fam;
    const allowed = new Set(me.allowed_viewers.map((v) => (typeof v === 'object' ? v.id : v)));
    const ul = $('srvMembers'); ul.innerHTML = '';
    // normal users: only people online now + those you already allowed (no full member list)
    const others = people.filter((p) => p.id !== me.id && (adv || p.online === true || allowed.has(p.id)));
    $('srvMembersNote').dataset.i18n = adv ? 'srv.membersNoteAdv' : 'srv.membersNote'; $('srvMembersNote').textContent = tr($('srvMembersNote').dataset.i18n);
    if (!others.length) ul.innerHTML = `<li class="small">${escapeHtml(tr(adv ? 'srv.noMembersAdv' : 'srv.noneOnline'))}</li>`;
    for (const p of others) {
      const li = document.createElement('li');
      li.innerHTML = '<label class="setting check"><input type="checkbox"> <span></span></label>';
      const cb = li.querySelector('input');
      li.querySelector('span').textContent = p.name + (p.online ? ' 🟢' : '') + (adv && !p.active ? tr('srv.notEnrolled') : '');
      cb.checked = fam || allowed.has(p.id); cb.disabled = fam; cb.dataset.id = p.id;
      cb.onchange = async () => {
        try { cb.checked ? await api.grant(me.id, p.id) : await api.revoke(me.id, p.id); setText(info, tr('srv.grantsSaved')); }
        catch (err) { cb.checked = !cb.checked; info.textContent = '⚠️ ' + errMsg(err); }
      };
      ul.appendChild(li);
    }
    syncServerUi();
  } catch (e) {
    $('srvMe').classList.add('hidden');
    if (isDeadToken(e, e.fromMe)) { forgetServerProfile(); infoWithEnroll(tr('srv.profileGone')); }
    else if (e.code === 'account_disabled') setText(info, lt('srv.disabledAcc'));
    else if (e.status === 401) info.textContent = adv ? '⚠️ ' + server.errEl(e) : tr('srv.profileGone');
    else setText(info, tr('srv.offlineRetry'));
    if (adv) advInfo.textContent = '⚠️ ' + server.errEl(e) + (e.code === 'offline' ? tr('srv.checkAddr') : '');
  }
}

// ---------- v21/v22: screenshot («Στιγμιότυπο») ----------
// One PNG of what the camera screen shows: the video frame the labels were drawn for (mirrored like on screen),
// the three.js overlay (3D names / objects), the message bubbles and (advanced) «why» hints. No UI chrome.
// The WebGL canvas has no preserveDrawingBuffer (keeps every frame fast): the scene is re-rendered and copied
// synchronously in the same task, so its drawing buffer is still valid.
let shotBusy = false;
function cameraVisible() {
  return ready && mode === 'scan' && !!video.videoWidth && ['people', 'enroll', 'start', 'tokSheet', 'pingSheet', ...V32_SHEETS].every((id) => $(id).classList.contains('hidden'));
}
function syncShot() { $('btnShot').classList.toggle('hidden', !cameraVisible() || !flagOn('screenshot')); }
function roundRect(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
// draw an HTML overlay element (bubble / why) onto the 2D context at its on-screen place and look
function drawHtmlLabel(g, el) {
  const r = orient.rectV(el.getBoundingClientRect()); if (!r.width || !r.height) return;
  const cs = getComputedStyle(el), pl = parseFloat(cs.paddingLeft) || 0, pt = parseFloat(cs.paddingTop) || 0;
  const fs = parseFloat(cs.fontSize) || 16, lh = parseFloat(cs.lineHeight) || fs * 1.3, rad = parseFloat(cs.borderTopLeftRadius) || 0;
  g.save();
  if (el.classList.contains('bubble')) { g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 10; g.shadowOffsetY = 2; }
  g.fillStyle = cs.backgroundColor; roundRect(g, r.left, r.top, r.width, r.height, rad); g.fill();
  g.restore();
  g.save();
  g.fillStyle = cs.color; g.font = `${cs.fontWeight} ${fs}px ${cs.fontFamily}`; g.textBaseline = 'middle';
  const center = cs.textAlign === 'center', maxW = r.width - 2 * pl + 1;
  const lines = [];
  for (const para of (el.textContent || '').split('\n')) {   // wrap like the browser (word by word)
    let cur = '';
    for (const w of para.split(/(\s+)/)) {
      const t = cur + w;
      if (cur && g.measureText(t.trimEnd()).width > maxW) { lines.push(cur.trimEnd()); cur = w.trimStart(); } else cur = t;
    }
    lines.push(cur.trimEnd());
  }
  g.textAlign = center ? 'center' : 'left';
  const x = center ? r.left + r.width / 2 : r.left + pl, y0 = r.top + pt + lh / 2;
  lines.forEach((ln, i) => g.fillText(ln, x, y0 + i * lh));
  g.restore();
}
function composeShot() {
  const { W, H } = viewSize(), dpr = Math.min(window.devicePixelRatio || 1, 2);   // v56: upright, as the person held the phone
  const c = document.createElement('canvas'); c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  // the frame the current labels belong to (frameCanvas), else the live video; object-fit: cover
  const { vw, vh } = frameDims();
  let src = frameCanvas;
  if (!(frameCanvas.width === vw && frameCanvas.height === vh)) { const t = document.createElement('canvas'); t.width = vw; t.height = vh; drawFrame(t.getContext('2d'), vw, vh); src = t; }
  const sc = Math.max(W / vw, H / vh), dw = vw * sc, dh = vh * sc;
  g.save(); if (labels.mirror) { g.translate(W, 0); g.scale(-1, 1); }   // like #video.mirror (CSS scaleX(-1))
  g.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh); g.restore();
  // three.js overlay: render now and copy in the same task (no preserveDrawingBuffer needed)
  try { labels.renderer.render(labels.scene, labels.camera); g.drawImage(overlay, 0, 0, W, H); } catch (e) { console.warn(e); }
  for (const el of $('bubbles').children) drawHtmlLabel(g, el);
  return c;
}
const pad2 = (n) => String(n).padStart(2, '0');
function shotName(d = new Date()) {
  return `noera-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}.png`;
}
let toastT = 0;
function toast(t) {
  const n = $('toast'); n.textContent = t; n.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => n.classList.remove('show'), 2200);
}
function download(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function takeShot() {
  if (shotBusy || !cameraVisible()) return null;
  shotBusy = true;
  const b = $('btnShot'); b.classList.add('press'); setTimeout(() => b.classList.remove('press'), 160);
  try {
    const c = composeShot();
    const fl = $('flash'); fl.classList.remove('on'); void fl.offsetWidth; fl.classList.add('on');
    if (settings.sound !== false) playShutter();
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (!blob) throw new Error('toBlob');
    const name = shotName();
    window.__ar.lastShot = { blob, name, width: c.width, height: c.height, size: blob.size, type: blob.type, via: '' };
    // v26 iOS: a blob download ends up in Files, not in Photos -> the share sheet with the image file
    // («Αποθήκευση εικόνας» puts it in Photos). Elsewhere (Android/desktop) unchanged: download.
    const file = typeof File === 'function' ? new File([blob], name, { type: 'image/png' }) : null;
    if (IOS && file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
      try { await shareShot(file); return window.__ar.lastShot; }
      catch (e) {
        if (e && e.name === 'NotAllowedError') {   // the tap's user activation expired while the image was encoded
          pendingShot = file; window.__ar.lastShot.via = 'share-pending';
          $('shotSave').classList.remove('hidden'); clearTimeout(shotSaveT); shotSaveT = setTimeout(hideShotSave, 15000);
          return window.__ar.lastShot;
        }
        console.warn('share failed, download fallback', e);
      }
    }
    // v22: save straight away like a normal screenshot (blob download → Downloads/gallery), on mobile too.
    // Web Share only as a fallback when the download attempt itself throws.
    try {
      if (window.__ar.failDownload) throw new Error('download (test)');
      download(blob, name); window.__ar.lastShot.via = 'download'; toast(tr('shot.saved'));
    } catch (de) {
      console.warn('download failed, share fallback', de);
      if (!(file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] }))) throw de;
      try { await navigator.share({ files: [file], title: 'Noera' }); window.__ar.lastShot.via = 'share'; toast(tr('shot.saved')); }
      catch (e) { if (e && e.name === 'AbortError') window.__ar.lastShot.via = 'share-cancel'; else throw e; }
    }
    return window.__ar.lastShot;
  } catch (e) {
    console.warn(e); toast(tr('shot.failed')); return null;
  } finally { shotBusy = false; }
}
let pendingShot = null, shotSaveT = 0;
function hideShotSave() { pendingShot = null; $('shotSave').classList.add('hidden'); }
async function shareShot(file) {
  try {
    await navigator.share({ files: [file] });
    window.__ar.lastShot.via = 'share'; toast(tr('shot.shared'));
  } catch (e) { if (e && e.name === 'AbortError') { window.__ar.lastShot.via = 'share-cancel'; return; } throw e; }
}
$('shotSave').onclick = async () => {
  const f = pendingShot; hideShotSave(); if (!f) return;
  try { await shareShot(f); } catch (e) { console.warn(e); try { download(f, f.name); window.__ar.lastShot.via = 'download'; toast(tr('shot.saved')); } catch (_) { toast(tr('shot.failed')); } }
};
$('btnShot').onclick = () => { takeShot(); };
window.__ar.shot = takeShot; window.__ar.shotName = shotName; window.__ar.composeShot = composeShot;



// ---------- v24 (server 0.6.0 'pings'): tap a recognised person -> ❤️ / 👋 / short text; received = top card ----------
// Only in server mode, for people the server recognised (it re-checks permission: a person you can't see = not found).
// Hidden on-device only and on older servers (no 'pings' in /health features).
const ping = { target: null, busy: false, accept: null, polls: 0, pollErr: 0, lastPoll: 0, sent: [], received: [], hinted: false };
const PING_HINT_KEY = 'ar-names-ping-hint';
try { ping.hinted = !!localStorage.getItem(PING_HINT_KEY); } catch (e) { /* private mode */ }
const pingsOn = () => serverOn() && !srv.offline && hasCap('pings');
// on-screen rectangle of a recognised face + its 3D name (the name sits above the head)
function pingRect(t) {
  const { vw, vh } = frameDims(); if (!vw || !t.box) return null;
  const W = labels.W, H = labels.H, sc = Math.max(W / vw, H / vh), ox = (W - vw * sc) / 2, oy = (H - vh * sc) / 2;
  let x0 = t.box.x0 * vw * sc + ox, x1 = t.box.x1 * vw * sc + ox; const y0 = t.box.y0 * vh * sc + oy, y1 = t.box.y1 * vh * sc + oy;
  if (labels.mirror) [x0, x1] = [W - x1, W - x0];
  const rec = labels.meshes.get(t.id), cx = (x0 + x1) / 2, half = Math.max((x1 - x0) / 2, 70);
  const top = rec && Number.isFinite(rec.top) ? Math.min(y0, rec.top) : y0 - (y1 - y0) * 0.8;
  return { l: cx - half - 12, r: cx + half + 12, t: top - 12, b: y1 + 12, cx, cy: (y0 + y1) / 2 };
}
const pingable = (t) => t.srv && t.personId && t.label && t.missed <= 3;
function pingHit(x, y) {
  let best = null, bd = Infinity;
  for (const t of tracker.tracks) {
    if (!pingable(t)) continue;
    const r = pingRect(t); if (!r || x < r.l || x > r.r || y < r.t || y > r.b) continue;
    const d = Math.hypot(x - r.cx, y - r.cy); if (d < bd) { bd = d; best = t; }
  }
  return best;
}
function openPing(personId, name) {
  const canWait = !!(v34 && hasCap('waiting') && cfg.token);
  const t = tracker.tracks.find((x) => x.personId === personId);
  if (!pingsOn() && !canWait && !(t && t.emergencyText)) return false;
  ping.target = { personId, name, gender: t && t.gender || '' };
  $('pingTitle').textContent = sendTitle(name, t && t.gender);
  $('pingInfo').textContent = ''; $('pingInfo').classList.remove('bad');
  $('pingText').value = '';
  $('pingMod').classList.toggle('hidden', !canMod());
  if ($('pingWait')) $('pingWait').classList.toggle('hidden', !canWait);
  if ($('pingEm')) $('pingEm').classList.toggle('hidden', !(t && t.emergencyText));
  $('pingSheet').classList.remove('hidden'); syncShot();
  return true;
}
function closePing() { ping.target = null; $('pingSheet').classList.add('hidden'); $('pingText').blur(); syncShot(); }
$('stage').addEventListener('click', (ev) => {
  if (mode !== 'scan' || !ready) return;
  if (!['people', 'enroll', 'start', 'tokSheet', ...V32_SHEETS].every((id) => $(id).classList.contains('hidden'))) return;
  const [px, py] = orient.toV(ev.clientX, ev.clientY);   // v56: the screen may be turned by us
  const t = pingHit(px, py);
  if (!t) { if (ping.target && !$('pingText').value.trim()) closePing(); return; }
  if (t.missing) return;
  if (t.isSelf) { toast(tr('ping.self')); return; }
  const canWait = !!(v34 && hasCap('waiting') && cfg.token);
  if (!pingsOn() && !canWait && !t.emergencyText) return;
  if (pingsOn() && t.acceptsPings === false && !canWait && !t.emergencyText) { toast(tr('ping.noAccept', { name: t.label })); return; }
  openPing(t.personId, t.label);
});
async function sendPing(kind, content) {
  const tg = ping.target; if (!tg || ping.busy) return null;
  if (kind === 'text') {
    content = content.replace(/\s+/g, ' ').trim();
    if (!content) { $('pingText').focus(); return null; }
    if ([...content].length > PING_TEXT_MAX) { $('pingInfo').textContent = tr('ping.max', { n: PING_TEXT_MAX }); $('pingInfo').classList.add('bad'); return null; }
  }
  ping.busy = true; for (const b of $('pingSheet').querySelectorAll('button:not(#pingClose)')) b.disabled = true;
  $('pingInfo').classList.remove('bad'); $('pingInfo').textContent = tr('ping.sending');
  const rec = { to: tg.personId, kind, content, at: Date.now(), ok: false, code: '' };
  ping.sent.push(rec); if (ping.sent.length > 50) ping.sent.shift();
  try {
    await api.sendPing(tg.personId, kind, content);
    rec.ok = true;
    if (kind === 'emoji') {
      try { labels && labels.addHeadFx(tg.personId, content); } catch (_) {}
      if (GREET_EMOJI.has(content)) achievements.noteGreet(content);
    }
    closePing(); toast(kind === 'emoji' ? tr('ping.sentEmoji', { em: content }) : tr('ping.sent'));
  } catch (e) {
    rec.code = e.code || String(e.status);
    const msg = e.code === 'not_found' ? tr('ping.errNotFound')
      : e.code === 'pings_off' ? tr('ping.errOff', { name: tg.name })
      : e.status === 429 ? tr('ping.errFast')
      : e.code === 'offline' || e.code === 'timeout' ? tr('ping.errOffline')
      : tr('ping.errOther', { e: errMsg(e) });
    $('pingInfo').textContent = '⚠️ ' + msg; $('pingInfo').classList.add('bad');
  } finally {
    ping.busy = false; for (const b of $('pingSheet').querySelectorAll('button')) b.disabled = false;
  }
  return rec;
}
for (const em of PING_EMOJI) {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = em; b.setAttribute('aria-label', tr('ping.sendEmoji', { em })); b.dataset.em = em;
  b.onclick = () => sendPing('emoji', em); $('pingEmojis').appendChild(b);
}
$('pingSend').onclick = () => sendPing('text', $('pingText').value);
$('pingText').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); sendPing('text', $('pingText').value); } };
$('pingClose').onclick = closePing;
$('srvPings').onchange = async () => {
  const on = $('srvPings').checked;
  try { await api.patchMe(cfg.personId, { accept_pings: on }); ping.accept = on; toast(tr(on ? 'ping.acceptOn' : 'ping.acceptOff')); }
  catch (e) { $('srvPings').checked = !on; $('srvInfo').textContent = '⚠️ ' + errMsg(e); toast('⚠️ ' + errMsg(e)); }
};

// received: one card at a time (~5 s), a floating emoji (a heart floats up for ❤️), soft sound + vibration
function floatFx(em, n = 7) {
  const fx = $('pingFx'), W = viewSize().W;
  for (let i = 0; i < n; i++) {
    const s = document.createElement('span'); s.className = 'ping-float'; s.textContent = em;
    s.style.left = Math.round(W * (0.2 + 0.6 * Math.random())) + 'px';
    s.style.setProperty('--dx', Math.round((Math.random() - 0.5) * 120) + 'px');
    s.style.animationDelay = (i * 0.14).toFixed(2) + 's'; s.style.fontSize = (34 + Math.random() * 24).toFixed(0) + 'px';
    fx.appendChild(s); setTimeout(() => s.remove(), 3200 + i * 140);
  }
}
const cards = new CardQueue((p, ms, done) => {
  const c = document.createElement('div'); c.className = 'ping-card'; c.setAttribute('role', 'status');
  const from = document.createElement('span'); from.className = 'pc-from'; from.textContent = `💌 ${p.from_name}:`;
  const body = document.createElement('span'); body.className = p.kind === 'emoji' ? 'pc-emo' : 'pc-text'; body.textContent = p.content;
  c.append(from, body); $('pingCards').appendChild(c);
  floatFx(p.kind === 'emoji' ? p.content : '💌', p.kind === 'emoji' ? 7 : 3);
  if (p.kind === 'emoji' && p.from_id) { try { labels && labels.addHeadFx(p.from_id, p.content); } catch (_) {} }
  if (settings.sound !== false) playPing();
  try { navigator.vibrate && navigator.vibrate([60, 40, 60]); } catch (e) { /* not supported */ }
  let gone = false;
  const end = () => { if (gone) return; gone = true; c.classList.add('out'); setTimeout(() => { c.remove(); done(); }, 300); };
  c.onclick = end; setTimeout(end, ms);
});
async function pollPings() {
  if (ping.polling || document.hidden || !pingsOn() || ping.accept === false) return;
  ping.polling = true; ping.lastPoll = Date.now();
  try {
    const r = await api.pings(); ping.polls++; ping.pollErr = 0;
    for (const p of (r && r.pings) || []) { ping.received.push(p); if (ping.received.length > 50) ping.received.shift(); cards.push(p); }
  } catch (e) { ping.pollErr++; }
  finally { ping.polling = false; }
}
setInterval(() => {
  // the sheet only makes sense over the live camera
  if (ping.target && (!pingsOn() || mode !== 'scan' || !['people', 'enroll', 'start', 'tokSheet', ...V32_SHEETS].every((id) => $(id).classList.contains('hidden')))) closePing();
  // one-time hint the first time someone you can message is on screen
  if (!ping.hinted && pingsOn() && mode === 'scan' && cameraVisible() && tracker.tracks.some((t) => pingable(t) && !t.isSelf && t.acceptsPings !== false)) {
    ping.hinted = true; try { localStorage.setItem(PING_HINT_KEY, '1'); } catch (e) { /* ignore */ }
    toast(tr('ping.hint'));
  }
  // 2 s while the camera runs; slower when idle or after errors
  const every = ready ? (ping.pollErr ? 10000 : 2000) : 15000;
  if (Date.now() - ping.lastPoll >= every - 100) pollPings();
}, 1000);
Object.assign(window.__ar, {
  ping, cards, openPing, closePing, sendPing: (k, c) => sendPing(k, c), pollPings, pingHit,
  pingSpot: (trackId) => { const t = tracker.tracks.find((x) => x.id === trackId); return t ? pingRect(t) : null; },
  pingsOn,
});

// ======================= v32: privacy, consent, delete, report / block, invites =======================
function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
function lsDel(k) { try { localStorage.removeItem(k); } catch (_) {} }
const canMod = () => !!(cfg.url && cfg.token && hasCap('reports'));
function enrollMode() { const h = srvHealth; return h ? (h.enroll_mode || (h.open_enrollment ? 'open' : 'closed')) : (srvOpen === true ? 'open' : 'closed'); }
// --- device id (per-device enrolment limit on the server) and invite code (?invite=CODE link / QR) ---
function deviceId() {
  let d = lsGet(DEVICE_KEY);
  if (!d || !/^[A-Za-z0-9_-]{8,64}$/.test(d)) {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    d = 'd' + Array.from(a, (x) => x.toString(16).padStart(2, '0')).join(''); lsSet(DEVICE_KEY, d);
  }
  return d;
}
const cleanInvite = (v) => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);
const inviteGet = () => cleanInvite(lsGet(INVITE_KEY));
function inviteClear() { lsDel(INVITE_KEY); }
(function takeInviteFromUrl() {
  try {
    const u = new URL(location.href), c = cleanInvite(u.searchParams.get('invite'));
    if (!u.searchParams.has('invite')) return;
    if (c) { lsSet(INVITE_KEY, c); setTimeout(() => toast(tr('en.inviteGot')), 1500); }
    u.searchParams.delete('invite'); history.replaceState(null, '', u.pathname + u.search + u.hash);
  } catch (_) {}
})();
// --- consent ---
const consentVersion = () => String((srvHealth && srvHealth.consent_version) || '1');
function consentGet() { try { const c = JSON.parse(lsGet(CONSENT_KEY) || 'null'); return c && c.v ? c : null; } catch (_) { return null; } }
const consentOk = () => { const c = consentGet(); return !!c && String(c.v) === consentVersion(); };
function consentStore(v, at) { lsSet(CONSENT_KEY, JSON.stringify({ v: String(v), at: at || Date.now() })); }
const fmtDate = (ms) => { try { return new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }); } catch (_) { return new Date(ms).toISOString().slice(0, 10); } };
let consentP = null;
function askConsent(update) {
  if (consentP) return consentP;
  const sh = $('consentSheet');
  setText($('csTitle'), lt(update ? 'cs.titleUpd' : 'cs.title'));
  setText($('csBody'), lt(update ? 'cs.bodyUpd' : 'cs.body'));
  setText($('csNo'), lt(update ? 'cs.later' : 'cs.cancel'));
  $('csCheck').checked = false; $('csInfo').textContent = '';
  sh.classList.remove('hidden'); syncShot();
  setTimeout(() => { try { $('csCheck').focus(); } catch (_) {} }, 50);
  consentP = new Promise((resolve) => {
    const done = (ok) => { sh.classList.add('hidden'); consentP = null; $('csYes').onclick = $('csNo').onclick = null; syncShot(); resolve(ok); };
    $('csNo').onclick = () => done(false);
    $('csYes').onclick = async () => {
      if (!$('csCheck').checked) { setText($('csInfo'), lt('cs.needCheck')); $('csCheck').focus(); return; }
      const v = consentVersion(); consentStore(v);
      if (cfg.url && cfg.token && hasCap('consent')) { try { await api.consent(v); } catch (e) { console.warn('consent', e); } }
      toast(tr('cs.saved')); done(true);
      if (setPage === 'privacy' && !$('people').classList.contains('hidden')) renderPrivacy();
    };
  });
  return consentP;
}
$('csRead').onclick = () => openPriv();
// once, on the next open, for people enrolled before v32 (before the camera starts; «Αργότερα» = not again)
async function consentUpdateMaybe() {
  try {
    if (lsGet(CONSENT_ASKED_KEY)) return;
    if (cfg.url && !srvHealth) { try { noteHealth(await api.health(3000)); } catch (_) {} }
    if (consentOk()) return;
    let hasLocal = false; try { hasLocal = (await db.allPeople()).length > 0; } catch (_) {}
    if (!(cfg.url && cfg.token) && !hasLocal) return;
    if (cfg.url && cfg.token) {
      try {
        const me = await Promise.race([api.me(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
        if (me && me.consent && me.consent.given && String(me.consent.version) === consentVersion()) { consentStore(me.consent.version, (me.consent.at || 0) * 1000 || Date.now()); return; }
      } catch (_) { /* offline: ask anyway, it is only local */ }
    }
    lsSet(CONSENT_ASKED_KEY, '1');
    await askConsent(true);
  } catch (e) { console.warn('consentUpdate', e); }
}
// both ways: the server knows it -> remember it here; we agreed here (e.g. offline) -> tell the server
function consentSync(me) {
  if (!me || !me.consent) return;
  const c = me.consent;
  if (c.given && String(c.version) === consentVersion()) { if (!consentOk()) consentStore(c.version, (c.at || 0) * 1000 || Date.now()); }
  else if (consentOk() && hasCap('consent')) api.consent(consentGet().v).catch(() => {});
}
// --- privacy policy (sheet) ---
function renderPolicy(box) {
  box.textContent = '';
  for (let i = 1; i <= 6; i++) {
    const h = document.createElement('h3'); h.textContent = tr(`pv.s${i}t`);
    const p = document.createElement('p'); p.textContent = tr(`pv.s${i}`);
    box.append(h, p);
  }
  const v = document.createElement('p'); v.className = 'pv-ver'; v.textContent = tr('pv.ver', { v: consentVersion() }); box.appendChild(v);
  const web = document.createElement('p');
  const a = document.createElement('a'); a.href = 'privacy.html'; a.target = '_blank'; a.rel = 'noopener'; a.textContent = tr('pv.webLink');
  web.appendChild(a); box.appendChild(web);
}
function openPriv() {
  setText($('pvTitle'), lt('pv.title')); renderPolicy($('pvBody'));
  $('privSheet').classList.remove('hidden'); $('pvBody').scrollTop = 0; syncShot();
  setTimeout(() => { try { $('pvClose').focus(); } catch (_) {} }, 50);
}
function closePriv() { $('privSheet').classList.add('hidden'); syncShot(); }
$('pvClose').onclick = closePriv; $('pvOk').onclick = closePriv;
$('prPolicy').onclick = openPriv;
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('privSheet').classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); closePriv(); }
  else if (!$('delSheet').classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); closeDelete(); }
  else if (!$('modSheet').classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); closeMod(); }
}, true);
// --- Settings → Απόρρητο ---
async function renderPrivacy() {
  const c = consentGet();
  if (c && consentOk()) { setText($('prConsent'), lt('cs.given', { d: fmtDate(c.at) })); $('prAgree').classList.add('hidden'); }
  else { setText($('prConsent'), lt('cs.not')); $('prAgree').classList.remove('hidden'); }
  const ul = $('prBlocks');
  if (!(cfg.url && cfg.token)) { ul.textContent = ''; return; }
  if (!hasCap('blocks')) { ul.innerHTML = `<li class="small">${escapeHtml(tr('pr.blocksOff'))}</li>`; return; }
  try {
    const { blocks } = await api.blocks();
    ul.textContent = '';
    if (!blocks || !blocks.length) { ul.innerHTML = `<li class="small">${escapeHtml(tr('pr.blocksNone'))}</li>`; return; }
    for (const b of blocks) {
      const li = document.createElement('li'), sp = document.createElement('span'), bt = document.createElement('button');
      sp.textContent = b.name; bt.type = 'button'; bt.className = 'ghost'; bt.textContent = tr('pr.unblock');
      bt.onclick = async () => {
        bt.disabled = true;
        try { await api.unblock(b.id); toast(tr('pr.unblocked', { name: b.name })); refreshFamily(); renderPrivacy(); }
        catch (e) { bt.disabled = false; toast('⚠️ ' + errMsg(e)); }
      };
      li.append(sp, bt); ul.appendChild(li);
    }
  } catch (e) { ul.innerHTML = `<li class="small">⚠️ ${escapeHtml(errMsg(e))}</li>`; }
}
$('prAgree').onclick = () => askConsent(false);
$('prDel').onclick = () => openDelete();
// --- one-tap delete of everything (server profile + this device), with a confirmation ---
function openDelete() {
  const srvOn = !!(cfg.url && cfg.token);
  setText($('delTitle'), lt('del.title')); setText($('delBody'), lt(srvOn ? 'del.body' : 'del.bodyLocal'));
  $('delInfo').textContent = ''; $('delYes').disabled = false; $('delNo').disabled = false;
  $('delSheet').classList.remove('hidden'); syncShot();
  setTimeout(() => { try { $('delNo').focus(); } catch (_) {} }, 50);
}
function closeDelete() { $('delSheet').classList.add('hidden'); syncShot(); }
$('delNo').onclick = closeDelete;
$('delYes').onclick = () => deleteEverything();
async function deleteEverything() {
  $('delYes').disabled = true; $('delNo').disabled = true; setText($('delInfo'), lt('del.busy'));
  if (cfg.url && cfg.token) {
    try {
      if (!caps && cfg.url) { try { noteHealth(await api.health(4000)); } catch (_) {} }
      if (hasCap('delete_me')) await api.deleteMe(); else if (cfg.personId) await api.deletePerson(cfg.personId);
    } catch (e) {
      if (!(isDeadToken(e, true) || e.status === 404)) {   // keep everything if the server could not delete it
        setText($('delInfo'), () => tr('del.fail', { e: errMsg(e) })); $('delYes').disabled = false; $('delNo').disabled = false; return false;
      }
    }
  }
  try { await db.clearAll(); } catch (e) { console.warn('clearAll', e); }
  const keepUrl = cfg.customUrl;   // the user's own server choice ('' = off) survives; the default needs nothing
  try {
    const ks = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('ar-names-')) ks.push(k); }
    for (const k of ks) if (!['ar-names-lang', DEVICE_KEY, 'ar-names-welcomed'].includes(k)) localStorage.removeItem(k);
  } catch (_) {}
  Object.assign(cfg, { token: '', personId: null, name: '', enabled: false });
  if (keepUrl !== null && keepUrl !== undefined) server.saveCfg(cfg);
  toast(tr('del.done')); setText($('delInfo'), lt('del.done'));
  window.__ar.deleted = true;
  if (!window.__ar.noReload) setTimeout(() => location.reload(), 1600);
  return true;
}
// --- report / block (people list ⋯, or the ping card) ---
const mod = { pid: null, name: '' };
function openMod(pid, name) {
  if (!pid) return;
  mod.pid = pid; mod.name = name || '';
  if (!$('pingSheet').classList.contains('hidden')) closePing();
  setText($('modTitle'), lt('mod.title', { name: mod.name }));
  for (const r of document.querySelectorAll('input[name=modReason]')) r.checked = r.value === 'other';
  $('modNote').value = ''; $('modAlsoBlock').checked = false; $('modInfo').textContent = '';
  $('modSheet').classList.remove('hidden'); syncShot();
}
function closeMod() { mod.pid = null; $('modSheet').classList.add('hidden'); $('modNote').blur(); syncShot(); }
$('modClose').onclick = closeMod;
$('pingMod').onclick = () => { const t = ping.target; if (t) openMod(t.personId, t.name); };
function forgetTracksOf(pid) {
  for (const t of tracker.tracks) if (t.personId === pid) { t.srv = false; t.label = null; t.message = ''; t.objectId = ''; t.personId = null; t.showName = true; t.sizes = null; t.style = null; }
  tracker.relabel();
}
function modBusy(b) { for (const id of ['modBlock', 'modSend', 'modClose']) $(id).disabled = b; }
$('modBlock').onclick = async () => {
  const pid = mod.pid, name = mod.name; if (!pid) return;
  modBusy(true);
  try { await api.block(pid); forgetTracksOf(pid); toast(tr('mod.blocked', { name })); closeMod(); refreshFamily(); if (!$('people').classList.contains('hidden')) renderPeople(); }
  catch (e) { $('modInfo').textContent = '⚠️ ' + errMsg(e); }
  finally { modBusy(false); }
};
$('modSend').onclick = async () => {
  const pid = mod.pid, name = mod.name; if (!pid) return;
  const r = document.querySelector('input[name=modReason]:checked'), also = $('modAlsoBlock').checked;
  modBusy(true);
  try {
    await api.report(pid, r ? r.value : 'other', $('modNote').value.trim().slice(0, 300), also);
    if (also) forgetTracksOf(pid);
    toast(tr(also ? 'mod.reportedBlocked' : 'mod.reported', { name })); closeMod();
    if (also) { refreshFamily(); if (!$('people').classList.contains('hidden')) renderPeople(); }
  } catch (e) { $('modInfo').textContent = '⚠️ ' + errMsg(e); }
  finally { modBusy(false); }
};
window.__ar.v32 = { askConsent, consentOk, consentGet, openMod, openPriv, openDelete, deleteEverything, enrollMode, deviceId, inviteGet, renderPrivacy, get health() { return srvHealth; } };


// ======================= v33: greetings FX, achievements, filters, meet, events, help =======================
const MEET_KEY = 'ar-names-met';
function metLoad() { try { return new Set(JSON.parse(localStorage.getItem(MEET_KEY) || '[]')); } catch (_) { return new Set(); } }
function metSave(s) { try { localStorage.setItem(MEET_KEY, JSON.stringify([...s])); } catch (_) {} }
let metIds = metLoad();
let meetQ = [];
let meetTimer = 0;
const MEET_SHOW_MS = 3000;
const MEET_FADE_MS = 350;
function meetVisible() { const el = $('meetCard'); return el && !el.classList.contains('hidden'); }
function maybeFirstMeet(pid, name, g) {
  const id = String(pid);
  if (v34) try { v34.maybeRememberMeet(pid, name); } catch (_) {}
  if (!id || metIds.has(id)) { achievements.noteMet(id); return; }
  metIds.add(id); metSave(metIds);
  achievements.noteMet(id);
  const mine = cfg.name || tr('meet.you');
  meetQ.push({ id, name: name || '?', mine, g: g || '', at: Date.now() });
  if (!meetVisible()) showMeet(meetQ.shift());
}
function showMeet(m) {
  if (!m) return;
  const el = $('meetCard');
  if (!el) return;
  clearTimeout(meetTimer);
  el.classList.remove('out');
  if ($('meetTitle')) $('meetTitle').textContent = tr('meet.title');
  $('meetNames').textContent = tr('meet.with', { n: m.name, g: m.g || '' });
  try {
    const d = new Date(m.at);
    $('meetDate').textContent = tr('meet.date', { d: d.toLocaleDateString(locale(), { year: 'numeric', month: 'long', day: 'numeric' }) });
  } catch (_) { $('meetDate').textContent = ''; }
  el.dataset.pid = m.id; el.dataset.name = m.name;
  el.classList.remove('hidden');
  meetTimer = setTimeout(() => closeMeet(), MEET_SHOW_MS);
}
function closeMeet() {
  const el = $('meetCard');
  if (!el) return;
  clearTimeout(meetTimer);
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finish = () => {
    el.classList.add('hidden');
    el.classList.remove('out');
    if (meetQ.length) showMeet(meetQ.shift());
  };
  if (el.classList.contains('hidden')) { if (meetQ.length) showMeet(meetQ.shift()); return; }
  if (el.classList.contains('out') || reduced) { finish(); return; }
  el.classList.add('out');
  meetTimer = setTimeout(finish, MEET_FADE_MS);
}
$('meetCard').onclick = closeMeet;

// achievements UI + toast
achievements.onUnlock((b) => { if (flagOn('achievements')) showAchToast(b); });
let achToastTimer = 0;
function showAchToast(b) {
  const el = $('achToast');
  $('achToastIco').textContent = b.icon;
  $('achToastTitle').textContent = tr('ach.unlock') + ' ' + tr(b.key + '.t');
  $('achToastHint').textContent = tr(b.key + '.h');
  el.classList.remove('hidden', 'out');
  clearTimeout(achToastTimer);
  achToastTimer = setTimeout(() => { el.classList.add('out'); setTimeout(() => el.classList.add('hidden'), 350); }, 4200);
  if (setPage === 'ach') renderAch();
}
function renderAch() {
  const st = achievements.stats();
  $('achStats').textContent = tr('ach.stats', { met: st.met, greets: st.greets, n: st.unlocked });
  const ul = $('achList'); ul.innerHTML = '';
  for (const b of achievements.list()) {
    const li = document.createElement('li'); if (!b.unlocked) li.classList.add('lock');
    li.innerHTML = `<span class="ach-ico" aria-hidden="true">${b.icon}</span><span><b></b><small></small></span>`;
    li.querySelector('b').textContent = b.title + (b.new ? ' •' : '');
    li.querySelector('small').textContent = b.hint;
    ul.appendChild(li);
  }
  achievements.markSeen();
}

// help sheet
const HELP_CATS = ['photo', 'account', 'names', 'greet', 'events', 'invite', 'privacy', 'report', 'ach', 'filt', 'lang', 'install', 'safety', 'emergency', 'waiting', 'a11y', 'near', 'bday', 'rotate', 'tutorial'];
// v53: a help section disappears when its feature is switched off by the administrator
const HELP_FLAG = { near: 'nearby', bday: 'birthdays', filt: 'filters', ach: 'achievements', safety: 'safety', emergency: 'emergency', waiting: 'waiting', greet: 'pings', tutorial: 'tutorials', events: 'events' };
const HELP_FAQ = ['see', 'phone', 'cam', 'del', 'greet', 'lost', 'update'];
function buildHelp(q) {
  const qq = (q || '').trim().toLowerCase();
  const cats = $('helpCats'); cats.innerHTML = '';
  for (const id of HELP_CATS) {
    if (HELP_FLAG[id] && !flagOn(HELP_FLAG[id])) continue;
    const title = tr('help.cat.' + id), body = tr('help.body.' + id);
    if (qq && !(title + body).toLowerCase().includes(qq)) continue;
    const d = document.createElement('div'); d.className = 'help-cat';
    const btn = document.createElement('button'); btn.type = 'button';
    btn.innerHTML = `<span></span><span class="chev" aria-hidden="true">›</span>`;
    btn.querySelector('span').textContent = title;
    const bodyEl = document.createElement('div'); bodyEl.className = 'help-body-cat';
    bodyEl.innerHTML = body.split('\n').map((line) => `<p>${escapeHtml(line)}</p>`).join('');
    if (id === 'privacy') {
      const p = document.createElement('p');
      const a = document.createElement('a'); a.href = 'privacy.html'; a.target = '_blank'; a.rel = 'noopener'; a.textContent = tr('pv.webLink');
      p.appendChild(a); bodyEl.appendChild(p);
    }
    btn.onclick = () => d.classList.toggle('open');
    d.append(btn, bodyEl); cats.appendChild(d);
  }
  const faq = $('helpFaq'); faq.className = 'help-faq'; faq.innerHTML = '';
  for (const id of HELP_FAQ) {
    const qk = tr('help.faq.' + id + '.q'), ak = tr('help.faq.' + id + '.a');
    if (qq && !(qk + ak).toLowerCase().includes(qq)) continue;
    const det = document.createElement('details');
    const sum = document.createElement('summary'); sum.textContent = qk;
    const p = document.createElement('p'); p.textContent = ak;
    det.append(sum, p); faq.appendChild(det);
  }
}
$('helpClose').onclick = closeHelpSheet;
$('helpTour').onclick = () => { closeHelpSheet(); if (cfg.token) onboard.open({ prefill: true }); else welcomeAfter('enroll'); };   // v38: the quick tour = the guided basics (or the photo setup when there is no profile yet)
$('helpSearch').oninput = () => buildHelp($('helpSearch').value);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('helpSheet').classList.contains('hidden')) { e.preventDefault(); closeHelpSheet(); }
  if (e.key === 'Escape' && v34 && !$('tutSheet').classList.contains('hidden')) { e.preventDefault(); v34.closeTutorial(); }
  if (e.key === 'Escape' && !$('meetCard').classList.contains('hidden')) { e.preventDefault(); closeMeet(); }
});

// events / leaderboard
let evtShare = null;
function eventsOn() { return !!(cfg.url && cfg.token && flagOn('events') && (hasCap('events') || hasCap('groups'))); }
async function refreshEvents() {
  const on = eventsOn();
  $('evtBox').classList.toggle('hidden', !on);
  $('evtNeed').classList.toggle('hidden', on);
  if (!on) return;
  try {
    const { groups } = await api.myGroups();
    if (v34) v34.setEvents(groups || []);
    const events = (groups || []).filter((g) => (g.kind || 'group') === 'event' || g.join_code);
    const ul = $('evtMine'); ul.innerHTML = '';
    const sel = $('evtLbGroup'); const cur = sel.value; sel.innerHTML = '';
    for (const g of events) {
      const li = document.createElement('li');
      const name = document.createElement('span'); name.className = 'gname'; name.textContent = g.name;
      const meta = document.createElement('span'); meta.className = 'small'; meta.textContent = tr('evt.members', { n: g.members || (g.member_names || []).length || 0 });
      const share = document.createElement('button'); share.type = 'button'; share.textContent = tr('evt.shareAgain');
      share.onclick = () => showEvtShare(g);
      const leave = document.createElement('button'); leave.type = 'button'; leave.textContent = tr('evt.leave');
      leave.onclick = async () => {
        try { await api.leaveGroup(g.id); $('evtInfo').textContent = ''; refreshEvents(); }
        catch (e) { $('evtInfo').textContent = '⚠️ ' + errMsg(e); }
      };
      li.append(name, meta, share, leave); ul.appendChild(li);
      const o = document.createElement('option'); o.value = g.id; o.textContent = g.name; sel.appendChild(o);
    }
    if (!events.length) ul.innerHTML = `<li class="small">${escapeHtml(tr('grp.noGroups'))}</li>`;
    if (cur) sel.value = cur;
    // leaderboard opt-in mirror
    try {
      const me = await api.me();
      $('evtLbOpt').checked = !!me.leaderboard_opt_in;
      $('evtLbBox').classList.toggle('hidden', !$('evtLbOpt').checked);
      if ($('evtLbOpt').checked) loadLeaderboard();
    } catch (_) {}
  } catch (e) { $('evtInfo').textContent = '⚠️ ' + errMsg(e); }
}
function showEvtShare(g, extra) {
  evtShare = { ...g, ...(extra || {}) };
  $('evtShare').classList.remove('hidden');
  $('evtShareTitle').textContent = g.name;
  const code = evtShare.code || evtShare.join_code || '';
  $('evtShareCode').textContent = code ? tr('evt.codeLabel', { code }) : '';
  const img = $('evtQr');
  if (evtShare.qr) { img.src = evtShare.qr; img.classList.remove('hidden'); }
  else img.classList.add('hidden');
}
$('evtCreate').onclick = async () => {
  const name = $('evtName').value.trim().replace(/\s+/g, ' ');
  if (name.length < 2) return void ($('evtInfo').textContent = tr('evt.short'));
  try {
    const r = await api.createGroup(name, 'event');
    $('evtName').value = '';
    achievements.noteEvent();
    showEvtShare(r.group, { code: r.group.join_code, link: r.link, qr: r.qr });
    $('evtInfo').textContent = tr('evt.created', { name: r.group.name });
    toast(tr('evt.created', { name: r.group.name }));
    refreshEvents();
  } catch (e) { $('evtInfo').textContent = '⚠️ ' + errMsg(e); }
};
$('evtJoin').onclick = async () => {
  const code = $('evtCode').value.trim();
  if (!code) return void ($('evtInfo').textContent = tr('evt.noCode'));
  try {
    const r = await api.joinByCode(code);
    achievements.noteEvent();
    $('evtCode').value = '';
    $('evtInfo').textContent = tr('evt.joined', { name: r.group.name });
    toast(tr('evt.joined', { name: r.group.name }));
    refreshEvents();
  } catch (e) { $('evtInfo').textContent = '⚠️ ' + errMsg(e); }
};
$('evtCopy').onclick = async () => {
  const link = (evtShare && (evtShare.link || (evtShare.code && (location.origin + location.pathname + '?event=' + evtShare.code)))) || '';
  if (!link) return;
  try { await navigator.clipboard.writeText(link); toast(tr('evt.copied')); } catch (_) { toast(link); }
};
$('evtShareBtn').onclick = async () => {
  if (!evtShare) return;
  const code = evtShare.code || evtShare.join_code || '';
  const link = evtShare.link || (code && (location.origin + location.pathname + '?event=' + code)) || '';
  const text = (evtShare.name || '') + (code ? '\n' + code : '') + (link ? '\n' + link : '');
  try {
    if (navigator.share) await navigator.share({ title: evtShare.name || 'Noera', text, url: link || undefined });
    else await navigator.clipboard.writeText(text);
    toast(tr('evt.shared'));
  } catch (e) { if (!(e && e.name === 'AbortError')) $('evtInfo').textContent = '⚠️ ' + errMsg(e); }
};
// QR scan: BarcodeDetector when available; else fall back to typing
let evtScanOn = false;
$('evtScan').onclick = async () => {
  if (evtScanOn) return;
  if (!('BarcodeDetector' in window)) { toast(tr('evt.scanFail')); $('evtCode').focus(); return; }
  evtScanOn = true; toast(tr('evt.scanStart'));
  try {
    const det = new BarcodeDetector({ formats: ['qr_code'] });
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && evtScanOn) {
      if (video && video.videoWidth) {
        const bmp = await createImageBitmap(video);
        const codes = await det.detect(bmp); bmp.close && bmp.close();
        for (const c of codes) {
          let v = (c.rawValue || '').trim();
          const m = v.match(/[?&](?:event|invite|code)=([A-Za-z0-9_-]+)/) || v.match(/\b([A-Z0-9]{4,12})\b/i);
          if (m) { $('evtCode').value = (m[1] || m[0]).toUpperCase(); evtScanOn = false; $('evtJoin').click(); return; }
        }
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    toast(tr('evt.scanFail'));
  } catch (_) { toast(tr('evt.scanFail')); }
  finally { evtScanOn = false; }
};
$('evtLbOpt').onchange = async () => {
  const on = $('evtLbOpt').checked;
  try {
    await api.patchMe(cfg.personId, { leaderboard_opt_in: on });
    toast(tr(on ? 'evt.lbOn' : 'evt.lbOffToast'));
    $('evtLbBox').classList.toggle('hidden', !on);
    if (on) loadLeaderboard();
  } catch (e) { $('evtLbOpt').checked = !on; $('evtInfo').textContent = '⚠️ ' + errMsg(e); }
};
$('evtLbGroup').onchange = () => loadLeaderboard();
async function loadLeaderboard() {
  const gid = +$('evtLbGroup').value; if (!gid || !$('evtLbOpt').checked) return;
  const ul = $('evtLbList'); ul.innerHTML = `<li class="small">${escapeHtml(tr('evt.lbTitle'))}</li>`;
  try {
    const r = await api.leaderboard(gid);
    if (!r.opt_in) { ul.innerHTML = `<li class="small">${escapeHtml(tr('evt.lbOff'))}</li>`; return; }
    if (!(r.entries || []).length) { ul.innerHTML = `<li class="small">${escapeHtml(tr('evt.lbEmpty'))}</li>`; return; }
    ul.innerHTML = '';
    r.entries.forEach((e, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="gname"></span><span class="small"></span>`;
      li.querySelector('.gname').textContent = `${i + 1}. ${e.name}`;
      li.querySelector('.small').textContent = '👋 ' + e.sent;
      ul.appendChild(li);
    });
  } catch (e) { ul.innerHTML = `<li class="small">⚠️ ${escapeHtml(errMsg(e))}</li>`; }
}

// deep link ?event=CODE
(function evtDeepLink() {
  try {
    const u = new URL(location.href);
    const code = u.searchParams.get('event') || u.searchParams.get('join');
    if (code) { sessionStorage.setItem('ar-names-event-code', code); u.searchParams.delete('event'); u.searchParams.delete('join'); history.replaceState({}, '', u.pathname + u.search + u.hash); }
  } catch (_) {}
})();
async function maybeJoinEventCode() {
  const code = sessionStorage.getItem('ar-names-event-code');
  if (!code || !eventsOn()) return;
  sessionStorage.removeItem('ar-names-event-code');
  try {
    const r = await api.joinByCode(code);
    achievements.noteEvent();
    toast(tr('evt.joined', { name: r.group.name }));
  } catch (e) { toast('⚠️ ' + errMsg(e)); }
}

window.addEventListener('langchange', () => { try { renderFiltPick(); } catch (_) {} if (setPage === 'ach') try { renderAch(); } catch (_) {} if (!$('helpSheet').classList.contains('hidden')) buildHelp($('helpSearch').value); if (v34 && !$('tutSheet').classList.contains('hidden')) v34.openTutorial(); });

window.__ar.v33 = {
  achievements, FILTERS, maybeFirstMeet, showMeet, closeMeet, openHelpSheet, closeHelpSheet,
  renderAch, refreshEvents, pickFilt: (id) => pickFilt(id), get filter() { return dispFilt; },
};
v34 = initV34({
  api, cfg, hasCap, toast, errMsg, labels,
  get mode() { return mode; },
  closePeople, closeHelpSheet, syncShot,
  openSafetyEnroll: (id, name) => openEnrollNow(null, { safetyId: id, name }),
});
window.__ar.v34 = v34;
// v50: «Κοντινά μέλη» — a tap on the badge opens the camera (start card) or just says where to look (camera already open)
nearby = initNearby({
  $, api, cfg, hasCap, serverOn, tr, toast,
  onBadgeTap: () => {
    if (!$('start').classList.contains('hidden')) { const b = $('btnStart'); if (!b.disabled) b.click(); else toast(tr('near.wait')); }
    else toast(tr('near.tap'));
  },
  syncShot, loadHealth: async () => noteHealth(await api.health()),
});
window.__ar.nearby = nearby;
try { nearby.sync(); } catch (_) {}
// v53: «Γενέθλια» (opt-in; day + month; a card at the bottom of the screen)
birthday = initBirthday({
  $, api, cfg, hasCap, flagOn, serverOn, tr, toast, locale, syncShot,
  loadHealth: async () => noteHealth(await api.health()),
  nearbyPending: () => !!(nearby && serverOn() && hasCap('nearby') && flagOn('nearby') && !nearby.asked),
});
window.__ar.birthday = birthday;
try { birthday.sync(); } catch (_) {}
gender = initGender({
  $, api, cfg, serverOn, tr, toast, syncShot,
  loadHealth: async () => noteHealth(await api.health()),
  earlierPending: () => !!(
    (nearby && serverOn() && hasCap('nearby') && flagOn('nearby') && !nearby.asked) ||
    (birthday && birthday.available && birthday.available() && !birthday.asked)
  ),
});
window.__ar.gender = gender;
try { gender.sync(); } catch (_) {}
applyFlags();
// v51 + v53: the one-time questions, one at a time and never on the same open: nearby first, the birthday one next time
async function runAsks() {
  const hadN = !!(nearby && nearby.asked);
  if (nearby) { try { await nearby.maybeAsk(); } catch (_) {} }
  if (nearby && !hadN && nearby.asked) return;   // one question per open: leave the next for the next time
  const hadB = !!(birthday && birthday.asked);
  if (birthday) { try { await birthday.maybeAsk(); } catch (_) {} }
  if (birthday && !hadB && birthday.asked) return;
  if (gender) { try { await gender.maybeAsk(); } catch (_) {} }
}
function closePingExtras() { /* wired below */ }
if ($('pingWait')) $('pingWait').onclick = () => { const t = ping.target; if (t && v34) { closePing(); v34.openWaitForm(t.personId, t.name); } };
if ($('pingMet')) $('pingMet').onclick = () => { const t = ping.target; if (t && v34) { closePing(); v34.openMetNote(t.personId, t.name); } };
if ($('pingEm')) $('pingEm').onclick = () => { const t = ping.target; const trk = t && tracker.tracks.find((x) => x.personId === t.personId); if (trk && trk.emergencyText) v34.openEmCard(trk.emergencyText); };

// join event after server ready
const _refreshServer = typeof refreshServer === 'function' ? refreshServer : null;
