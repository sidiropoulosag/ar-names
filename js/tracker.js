// Multi-face tracking + recognition scheduling.
// v48: a name is shown only while a face is detected and verified.
// Short anti-flicker keeps a track for a few missed frames; it must not
// hand a name to a different face. Unrecognised / small / low-quality
// faces stay «?» — never another member's name. Wrong name is worse than none.
import { iou, l2norm } from './geometry.js';

export class Gallery {
  constructor() { this.people = []; this.mat = new Float32Array(0); this.owner = new Int32Array(0); this.dim = 128; }
  set(people) {
    this.people = people;
    let n = 0; for (const p of people) n += p.embeddings.length;
    this.mat = new Float32Array(n * this.dim); this.owner = new Int32Array(n);
    let k = 0;
    people.forEach((p, pi) => { for (const e of p.embeddings) { this.mat.set(e, k * this.dim); this.owner[k++] = pi; } });
  }
  // returns per-person best cosine similarity, sorted desc: [{pi, sim}]
  match(e) {
    const best = new Float32Array(this.people.length).fill(-1);
    const d = this.dim, m = this.mat;
    for (let k = 0; k < this.owner.length; k++) {
      let s = 0; const o = k * d;
      for (let i = 0; i < d; i++) s += m[o + i] * e[i];
      if (s > best[this.owner[k]]) best[this.owner[k]] = s;
    }
    const out = [];
    for (let i = 0; i < best.length; i++) out.push({ pi: i, sim: best[i] });
    out.sort((a, b) => b.sim - a.sim);
    return out;
  }
}

let nextId = 1;
const REVERIFY_FRAMES = 12;   // re-check a labelled face every ~12 frames
const RETRY_FRAMES = 2;       // retry an unknown face every 2 frames
const MAX_MISSED = 6;         // keep a track alive for 6 frames without detection (anti-flicker)
const IOU_MIN = 0.15;         // associate a detection with a track
const IOU_KEEP = 0.35;        // below this, a reappearing face does not inherit the name
const MISS_REVERIFY = 3;      // after this many missed frames, drop the name and require a new match
const SIZE_JUMP = 2.0;        // area ratio beyond this → treat as a different face (e.g. adult vs child)

// Floors: even if a saved slider is looser, do not accept a weaker match.
export const THR_FLOOR = 0.50;
export const MARGIN_FLOOR = 0.08;
export const IDENT_MIN_PX = 56;     // smaller faces (children, far away) stay «?»
export const IDENT_MIN_SCORE = 0.65;
export const IDENT_MAX_YAW = 50;
export const IDENT_MAX_PITCH = 35;
const CONFIRM_FRAMES = 2;     // always need this many agreeing embeddings before a name
// v58: a far face gives a noisy embedding. The last few embeddings of the SAME track (same face, no jump) are averaged
// (normalised) before matching, so evidence adds up. Thresholds, margin and the 2-embedding confirmation are unchanged.
export const AVG = { n: 5 };

// v59: «?» on a face nobody recognised is shown only after UNK.delay ms of CONTINUOUS non-recognition (a new track starts the count
// again; so does a name that was lost). A recognised face shows its name at once. Until then: nothing at all on the face.
export const UNK = { delay: 5000 };
export function unrecMs(t, now = performance.now()) {
  if (!t) return 0;
  if (t.label) { t._unSince = 0; return 0; }
  if (t._unSince === undefined) t._unSince = t.born != null ? t.born : now;
  else if (!t._unSince) t._unSince = now;
  return now - t._unSince;
}

export function identQuality(t) {
  if (!t || t.missed > 0) return false;
  if (!(t.wpx >= IDENT_MIN_PX)) return false;
  if (t.score != null && t.score < IDENT_MIN_SCORE) return false;
  const yaw = Math.abs(t.pose && t.pose.yaw || 0);
  const pitch = Math.abs(t.pose && t.pose.pitch || 0);
  if (yaw > IDENT_MAX_YAW || pitch > IDENT_MAX_PITCH) return false;
  return true;
}

export function clearIdentity(t) {
  if (!t) return;
  t.label = null; t.pi = -1; t.personId = null; t.sim = 0;
  t.srv = false; t.message = ''; t.objectId = ''; t.filterId = '';
  t.isSelf = false; t.showName = true; t.sizes = null; t.style = null;
  t._pendId = null; t._pendHits = 0; t._pendFace = null;
  t.recognisedAt = 0; t._unSince = 0;
  if (t.scores && t.scores.clear) t.scores.clear();
}

function boxArea(b) {
  if (!b) return 0;
  return Math.max(0, (b.x1 - b.x0) * (b.y1 - b.y0));
}

function sameFace(prevBox, missed, det) {
  // A name may stay only if this is clearly the same face continuing (short flicker).
  if (!prevBox || missed >= MISS_REVERIFY) return false;
  const v = iou(prevBox, det.box);
  if (v < IOU_KEEP) return false;
  const a0 = boxArea(prevBox), a1 = boxArea(det.box);
  if (a0 > 0 && a1 > 0) {
    const ratio = a0 > a1 ? a0 / a1 : a1 / a0;
    if (ratio > SIZE_JUMP) return false;
  }
  return true;
}

export class Tracker {
  constructor(gallery, settings) {
    this.gallery = gallery; this.settings = settings;
    this.tracks = []; this.frame = 0;
  }
  update(result, vw, vh) {
    this.frame++;
    const dets = (result.faces || []).map((f) => ({ kps: f.kps, box: f.box, pose: f.pose, wpx: f.wpx, score: f.score, det: f }));
    // greedy IoU matching (one detection per track, one track per detection)
    const pairs = [];
    this.tracks.forEach((t, ti) => dets.forEach((d, di) => {
      const v = iou(t.box, d.box); if (v > IOU_MIN) pairs.push([v, ti, di]);
    }));
    pairs.sort((a, b) => b[0] - a[0]);
    const usedT = new Set(), usedD = new Set();
    for (const [, ti, di] of pairs) {
      if (usedT.has(ti) || usedD.has(di)) continue;
      usedT.add(ti); usedD.add(di);
      const t = this.tracks[ti], d = dets[di];
      const same = sameFace(t.box, t.missed, d);
      const keep = t.label && same;
      if (!same) t.embBuf = null;   // v58: possibly another face now -> start the average again
      Object.assign(t, d, { missed: 0, seen: t.seen + 1 });
      if (t.label && !keep) clearIdentity(t);
    }
    this.tracks.forEach((t, ti) => { if (!usedT.has(ti)) t.missed++; });
    dets.forEach((d, di) => {
      if (usedD.has(di)) return;
      this.tracks.push({ id: nextId++, ...d, missed: 0, seen: 1, label: null, pi: -1, sim: 0, scores: new Map(),
        lastEmbed: -999, embeds: 0, born: performance.now(), recognisedAt: 0, smooth: null,
        personId: null, _pendId: null, _pendHits: 0 });
    });
    this._uniquePeople();
    this.tracks = this.tracks.filter((t) => t.missed <= MAX_MISSED);
    return this.tracks;
  }
  _uniquePeople() {
    const by = new Map();
    for (const t of this.tracks) {
      if (!t.label || t.personId == null) continue;
      const k = 'p' + t.personId;
      const cur = by.get(k);
      if (!cur) { by.set(k, t); continue; }
      const better = (t.missed - cur.missed) || ((cur.recognisedAt || 0) - (t.recognisedAt || 0));
      const drop = better < 0 ? cur : t;
      const keep = drop === t ? cur : t;
      by.set(k, keep);
      clearIdentity(drop);
    }
  }
  // choose which visible track should get an embedding this frame (or null)
  pick(filter = null) {
    if (!this.gallery.people.length) return null;
    let best = null, bestPri = -Infinity;
    for (const t of this.tracks) {
      if (filter && !filter(t)) continue;
      if (t.missed > 0 || t.wpx < 36 || Math.abs(t.pose.yaw) > 75) continue;
      const age = this.frame - t.lastEmbed;
      let pri;
      if (!t.label) { if (age < (t.embeds < 5 ? RETRY_FRAMES : 8)) continue; pri = 1000 - t.embeds * 10 + age; }
      else { if (age < REVERIFY_FRAMES) continue; pri = age; }
      if (pri > bestPri) { bestPri = pri; best = t; }
    }
    return best;
  }
  _thr() { return Math.max(this.settings.threshold, THR_FLOOR); }
  _margin() { return Math.max(this.settings.margin, MARGIN_FLOOR); }
  // feed an embedding result for track t
  // v58: add this frame's embedding to the track and return the normalised average of the last AVG.n
  average(t, e) {
    if (AVG.n <= 1) return e;
    const b = t.embBuf || (t.embBuf = []);
    if (b.length && b[b.length - 1].f === this.frame) b.pop();   // one per frame
    b.push({ f: this.frame, e }); while (b.length > AVG.n) b.shift();
    if (b.length === 1) return e;
    const m = new Float32Array(e.length);
    for (const { e: x } of b) for (let i = 0; i < m.length; i++) m[i] += x[i];
    return l2norm(m);
  }
  onEmbedding(t, e) {
    t.lastEmbed = this.frame; t.embeds++;
    const ranked = this.gallery.match(this.average(t, e));
    const thr = this._thr(), margin = this._margin();
    const quality = identQuality(t);
    for (const { pi, sim } of ranked.slice(0, 5)) {
      const prev = t.scores.get(pi);
      t.scores.set(pi, prev === undefined ? sim : 0.5 * prev + 0.5 * sim);
    }
    // decay people that were not in top-5
    for (const [pi, s] of t.scores) if (!ranked.slice(0, 5).some((r) => r.pi === pi)) t.scores.set(pi, s * 0.7);
    const sc = [...t.scores.entries()].sort((a, b) => b[1] - a[1]);
    const [bpi, bs] = sc[0] || [-1, -1];
    const second = sc[1] ? sc[1][1] : -1;
    const raw = ranked[0];
    t.lastRaw = raw ? raw.sim : 0;
    const confident = quality && bpi >= 0 && bs >= thr && bs - second >= margin;
    if (!t.label) {
      // always need CONFIRM_FRAMES agreeing embeddings; never name a poor-quality face
      if (confident && t.embeds >= CONFIRM_FRAMES) this.setLabel(t, bpi, bs);
    } else if (bpi !== t.pi && confident && bs > (t.scores.get(t.pi) || 0) + margin) {
      this.setLabel(t, bpi, bs); // switch identity only on a confident better match
    } else {
      const own = t.scores.get(t.pi) || 0;
      t.sim = own;
      // drop the name as soon as a usable view no longer supports it
      if (quality && own < thr) clearIdentity(t);
    }
  }
  setLabel(t, pi, sim) {
    const p = this.gallery.people[pi];
    if (!p) return;
    // one person → one track
    for (const o of this.tracks) if (o !== t && o.personId === p.id) clearIdentity(o);
    t.pi = pi; t.label = p.name; t.personId = p.id; t.sim = sim;
    t._pendId = null; t._pendHits = 0;
    if (!t.recognisedAt) t.recognisedAt = performance.now();
  }
  relabel() { // after gallery change
    for (const t of this.tracks) {
      clearIdentity(t);
      t.embeds = 0; t.lastEmbed = -999; t.embBuf = null;
    }
  }
}
