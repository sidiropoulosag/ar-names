// v56: how is the phone really held?  Works even when the system's auto-rotate is off.
// Uses the motion sensors (DeviceOrientation beta/gamma -> the direction of gravity; DeviceMotion as a fallback).
// Result: rot = 0 (nothing to do), 90 or 270 = the picture must be turned by that much (clockwise) to look upright
// to the person, relative to what the screen is doing.  If the system already rotated the screen, rot stays 0.
// iOS 13+ needs a permission, asked from a tap (request()).  Denied / no sensor -> only the system rotation (v55).
const D2R = Math.PI / 180;
const DEBOUNCE = 300;          // ms the new position must stay the same
const SETTLE = 700;            // ms the phone must still disagree with the screen before we turn the picture ourselves
const FLAT = 0.82;             // |gravity on the screen normal| above this = lying flat, ignore
const ENTER = 32, LEAVE = 52;  // degrees: hysteresis around the 4 axes

const norm = (a) => ((Math.round(a) % 360) + 360) % 360;
export function screenAngle() {
  try {
    if (screen.orientation && typeof screen.orientation.angle === 'number') return norm(screen.orientation.angle);
    if (typeof window.orientation === 'number') return norm(-window.orientation);   // old iOS: opposite sign
  } catch (_) { /* ignore */ }
  return 0;
}
// SIGN CONVENTIONS (W3C DeviceOrientation, same on Android Chrome and iOS Safari for beta/gamma):
//   x = to the right edge, y = to the top edge, z = out of the screen.  beta = tilt about x (upright portrait = 90),
//   gamma = tilt about y: POSITIVE when the right edge goes DOWN, NEGATIVE when the left edge goes down.
//   Phone turned counter-clockwise (top edge to the left = landscape-primary, screen.orientation.angle 90): the RIGHT edge is UP,
//   the LEFT edge is DOWN -> gamma about -90 -> "down" points to -x -> a = -90 -> phys 90.   (v56 had this backwards.)
//   accelerationIncludingGravity (Android, spec): at rest it points UP (reaction), so  down = -acc.  iOS Safari reports the
//   opposite sign (acc = down); it is only used when no deviceorientation events arrive.
// angle of "down" inside the screen plane, from DeviceOrientation (degrees) -> {a (-180..180, 0 = upright), flat}
export function tiltFromOrientation(beta, gamma) {
  const b = beta * D2R, g = gamma * D2R;
  const dx = Math.sin(g) * Math.cos(b), dy = -Math.sin(b), dz = -Math.cos(g) * Math.cos(b);
  return { a: Math.atan2(dx, -dy) / D2R, flat: Math.abs(dz) > FLAT };
}
// same from the accelerometer (includes gravity; at rest it points UP, i.e. opposite to "down")
export function tiltFromMotion(ax, ay, az, iosSign = false) {
  const k = iosSign ? 1 : -1;   // iOS: the reading already points down
  const n = Math.hypot(ax, ay, az) || 1, dx = k * ax / n, dy = k * ay / n, dz = k * az / n;
  return { a: Math.atan2(dx, -dy) / D2R, flat: Math.abs(dz) > FLAT };
}
// device-top-to-the-left (counter-clockwise, right edge up, "down" = -x) = 90; top to the right (clockwise) = 270 — same meaning as screen.orientation.angle
export const physFromTilt = (a) => (a < 0 ? 90 : 270);

const IOSLIKE = () => /iP(hone|ad|od)/.test(navigator.platform || '') || /iP(hone|ad|od)/.test(navigator.userAgent || '') || ((navigator.platform || '') === 'MacIntel' && navigator.maxTouchPoints > 1);

export class Orient {
  constructor() {
    this.enabled = true;       // the user's switch (Settings)
    this.rot = 0;              // what is applied now
    this.phys = null;          // 0 / 90 / 270 from the sensor (null = no sensor data)
    // only iOS 13+ asks (and only from a tap); other browsers deliver the sensor events without any question
    this.needsPermission = IOSLIKE() && typeof window.DeviceOrientationEvent !== 'undefined' && typeof window.DeviceOrientationEvent.requestPermission === 'function';
    this.perm = this.needsPermission ? 'default' : 'granted';   // 'default' | 'granted' | 'denied'  (events simply do not arrive before it is granted)
    this.listeners = []; this.lastSensor = 0; this.lastOri = -1e9; this.cand = null; this.candAt = 0; this.timer = 0; this.settleT = 0; this.started = false;
    this.cb = null;
    this.flip = false;         // this device's sensors / frames are the other way round (found by itself or set by the user)
    try { this.flip = localStorage.getItem('ar-orient-flip') === '1'; } catch (_) {}
  }
  onChange(cb) { this.cb = cb; }
  active() { return this.enabled && this.perm !== 'denied' && this.phys !== null && performance.now() - this.lastSensor < 4000; }
  start() {
    if (this.started) return;
    this.started = true;
    window.addEventListener('deviceorientation', (e) => this.feedOrientation(e.beta, e.gamma), true);
    window.addEventListener('devicemotion', (e) => {
      if (performance.now() - this.lastOri < 1500) return;   // the orientation events do the job
      const a = e.accelerationIncludingGravity; if (a && a.x != null && a.y != null && a.z != null) this.feed(tiltFromMotion(a.x, a.y, a.z, IOSLIKE()));
    }, true);
    window.addEventListener('resize', () => this.refresh());
    try { if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', () => this.refresh()); } catch (_) {}
  }
  // must be called from a tap on iOS 13+
  async request() {
    if (!this.needsPermission) { this.start(); return this.perm; }
    this.start();
    if (this.perm === 'granted') return 'granted';
    if (this.perm === 'denied') return 'denied';
    try {
      const r = await window.DeviceOrientationEvent.requestPermission();
      this.perm = r === 'granted' ? 'granted' : 'denied';
    } catch (_) { this.perm = 'denied'; }
    this.refresh();
    return this.perm;
  }
  feedOrientation(beta, gamma) {
    if (beta == null || gamma == null) return;
    this.lastOri = performance.now();
    this.feed(tiltFromOrientation(beta, gamma));
  }
  feed(t) {
    this.lastSensor = performance.now();
    if (t.flat) return;                         // lying on a table: keep what we have
    const cur = this.phys === null ? null : (this.phys === 0 ? 0 : this.phys === 90 ? -90 : 90);   // phys 90 <-> down = -x (a = -90)
    // nearest axis (0, 90, -90, 180)
    const axes = [0, 90, -90, 180];
    let best = axes[0], bd = 999;
    for (const x of axes) { const d = Math.abs(((t.a - x + 540) % 360) - 180); if (d < bd) { bd = d; best = x; } }
    if (best === 180) return;                   // upside down: ignored
    // hysteresis: leave the current axis only after clearly moving away; enter a new one only when clearly on it
    if (cur !== null && best !== cur) {
      const dcur = Math.abs(((t.a - cur + 540) % 360) - 180);
      if (dcur < LEAVE || bd > ENTER) return;
    } else if (cur === null && bd > LEAVE) return;
    const phys = best === 0 ? 0 : physFromTilt(best);
    if (this.phys === null) { this.phys = phys; this.compute(true); return; }
    if (phys === this.phys) { this.cand = null; return; }
    if (this.cand !== phys) { this.cand = phys; this.candAt = performance.now(); clearTimeout(this.timer); this.timer = setTimeout(() => this.commitPhys(), DEBOUNCE + 20); }
  }
  commitPhys() {
    if (this.cand === null) return;
    if (performance.now() - this.candAt < DEBOUNCE) { this.timer = setTimeout(() => this.commitPhys(), DEBOUNCE); return; }
    this.phys = this.cand; this.cand = null; this.compute(false);
  }
  refresh() { this.compute(false); }
  // what has to be applied on top of the screen
  target() {
    if (!this.active()) return 0;
    const ph = this.flip && this.phys ? 360 - this.phys : this.phys;
    const r = norm(ph - screenAngle());
    return r === 90 || r === 270 ? r : 0;
  }
  compute(first) {
    const t = this.target();
    clearTimeout(this.settleT);
    if (t === this.rot) return;
    // turning the picture ourselves: wait a little, the system may be about to rotate the screen anyway
    if (t !== 0 && !first) this.settleT = setTimeout(() => { if (this.target() === t) this.apply(t); }, SETTLE);
    else this.apply(t);
  }
  apply(t) { if (t === this.rot) return; const old = this.rot; this.rot = t; if (this.cb) this.cb(t, old); }
  setFlip(v) { this.flip = !!v; try { if (this.flip) localStorage.setItem('ar-orient-flip', '1'); else localStorage.removeItem('ar-orient-flip'); } catch (_) {} this.compute(true); }
  toggleFlip() { this.setFlip(!this.flip); return this.flip; }
  setEnabled(on) { this.enabled = !!on; this.compute(false); }
  // virtual (what the person sees) size and conversions
  size() { const W = window.innerWidth, H = window.innerHeight; return this.rot ? { W: H, H: W, sw: W, sh: H } : { W, H, sw: W, sh: H }; }
  // a point of the real screen (event clientX/Y) -> the virtual, upright coordinates
  toV(x, y) {
    const { sw, sh } = this.size();
    if (this.rot === 90) return [y, sw - x];
    if (this.rot === 270) return [sh - y, x];
    return [x, y];
  }
  // a DOMRect from getBoundingClientRect() -> {left, top, right, bottom} in virtual coordinates
  rectV(r) {
    if (!this.rot) return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    const a = this.toV(r.left, r.top), b = this.toV(r.right, r.bottom);
    const left = Math.min(a[0], b[0]), right = Math.max(a[0], b[0]), top = Math.min(a[1], b[1]), bottom = Math.max(a[1], b[1]);
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }
}
export const orient = new Orient();
