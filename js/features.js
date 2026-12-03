// v53: feature switches. The administrator can switch optional features on/off for everybody from the dashboard
// (server 0.12.0). The server tells the app in /health: `features_off: ['nearby', ...]`. The app hides the UI of a
// switched-off feature and stops its network calls. Default (server unknown / older server / never heard) = everything ON.
// The last answer is remembered, so an offline start behaves like the last online one.
// Core recognition and names are not a feature and can never be switched off.
const KEY = 'ar-features-off';
export const FEATURES = ['nearby', 'birthdays', 'filters', 'objects3d', 'text_styles', 'pings', 'waiting', 'chime', 'meet',
  'achievements', 'events', 'tutorials', 'screenshot', 'safety', 'emergency'];

let off = new Set();
try { off = new Set((JSON.parse(localStorage.getItem(KEY) || '[]') || []).filter((x) => FEATURES.includes(x))); } catch (_) { off = new Set(); }

export const flagOn = (id) => !off.has(id);
export const flagsOff = () => [...off];

// Elements with data-ff="id" (one or more ids, space separated) disappear while that feature is off.
export function applyFlags() {
  for (const el of document.querySelectorAll('[data-ff]')) {
    el.classList.toggle('ff-hide', el.dataset.ff.split(/\s+/).some((id) => off.has(id)));
  }
  for (const id of FEATURES) document.body.classList.toggle('ff-off-' + id, off.has(id));
}

// Called with every /health answer. Returns true when something changed.
export function noteFlags(h) {
  if (!h || typeof h !== 'object') return false;
  const next = new Set((Array.isArray(h.features_off) ? h.features_off : []).filter((x) => FEATURES.includes(x)));   // an older server has no switches: all on
  const changed = next.size !== off.size || [...next].some((x) => !off.has(x));
  off = next;
  try { localStorage.setItem(KEY, JSON.stringify([...off])); } catch (_) {}
  applyFlags();
  return changed;
}
