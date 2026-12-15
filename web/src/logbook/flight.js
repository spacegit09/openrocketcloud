// Flight video (logbook/flight-video.js): the flight's data as the video needs it. Plain
// JavaScript without the page, so the tests run it in Node:
//   - series: each column of the logbook's data sets on the logbook's timeline (time shifts
//     added), in the units the video shows, with their value at any moment;
//   - flight events found in the data: liftoff, burnout, apogee, ejection, landing;
//   - the video's clock mapped onto the data's (sync): liftoff in the video and in the data, and
//     the video's speed (slow motion) or a second moment seen in both;
//   - the rocket's orientation, from gyro rates (integrated from the pad) or from angles;
//   - where a loud, lasting sound starts in the video's audio: the motor lighting.
import { OR_TYPES, QUANTITIES, TIME_UNITS } from './data.js';

const DEG = Math.PI / 180;
const G = 9.80665;

// ------------------------------------------------------------------ what a column holds

// Units people type for their own columns, as [kind, factor to SI].
const UNIT_KINDS = {
  'deg/s': ['rate', DEG], 'rad/s': ['rate', 1], rpm: ['rate', Math.PI / 30], 'rev/s': ['rate', 2 * Math.PI], 'r/s': ['rate', 2 * Math.PI],
  deg: ['angle', DEG], rad: ['angle', 1],
  'm/s²': ['acceleration', 1], 'ft/s²': ['acceleration', 0.3048], g: ['acceleration', G],
  'm/s': ['velocity', 1], 'ft/s': ['velocity', 0.3048], 'km/h': ['velocity', 1 / 3.6], mph: ['velocity', 0.44704],
  m: ['length', 1], ft: ['length', 0.3048], km: ['length', 1000],
};

/** A unit as typed ("°/s", "dps", "m/s^2", "degrees") in the form UNIT_KINDS knows. */
export function normalUnit(unit) {
  return String(unit ?? '').trim().toLowerCase()
    .replace(/\s+/g, '')
    .replace(/^\[(.*)\]$|^\((.*)\)$/, '$1$2')
    .replace(/°|degrees?|degs?/g, 'deg')
    .replace(/^dps$/, 'deg/s')
    .replace(/radians?/g, 'rad')
    .replace(/\/sec$|\/second$|ps$/, '/s')
    .replace(/(\/s)(\^?2|²)$/, '/s²')
    .replace(/^gs?$|^gee$/, 'g')
    .replace(/^meters?$|^metres?$/, 'm')
    .replace(/^feet$|^foot$/, 'ft');
}

/**
 * What a data set's column holds: { kind: altitude | velocity | acceleration | rate | angle |
 * length | other, si: factor to SI units (null for other) }. Columns people made themselves are
 * read from their unit and name ("Gyro X" in °/s is a rotation rate); OpenRocket's columns
 * brought in before rates and angles had units of their own, from their names.
 */
export function kindOf(column, source = null) {
  const q = QUANTITIES[column.q];
  if (q && q.units[column.unit] !== undefined) return { kind: column.q, si: q.units[column.unit] };
  let unit = normalUnit(column.unit);
  if (!unit && source === 'openrocket' && OR_TYPES[column.name]) unit = OR_TYPES[column.name][1];
  const known = UNIT_KINDS[unit];
  if (!known) return { kind: 'other', si: null };
  const [kind, si] = known;
  if (kind === 'length' && /alt|height|agl|asl|apogee/i.test(column.name ?? '')) return { kind: 'altitude', si };
  return { kind, si };
}

// The units the video shows each kind in, by unit system.
const SHOWN = {
  altitude: { metric: ['m', 1], imperial: ['ft', 0.3048] },
  length: { metric: ['m', 1], imperial: ['ft', 0.3048] },
  velocity: { metric: ['m/s', 1], imperial: ['ft/s', 0.3048] },
  acceleration: { metric: ['m/s²', 1], imperial: ['ft/s²', 0.3048] },
  rate: { metric: ['deg/s', DEG], imperial: ['deg/s', DEG] },
  angle: { metric: ['°', DEG], imperial: ['°', DEG] },
};

/** Acceleration also readable in g: an acceleration's peak in g, for readouts. */
export const toG = (si) => si / G;

// ------------------------------------------------------------------ series

const timeFactor = (ds) => TIME_UNITS[ds.time ?? 's'] ?? 1;
const PREDICTED = new Set(['openrocket', 'planner']);
export const isPrediction = (ds) => PREDICTED.has(ds?.source);

/** A column's values on the logbook's timeline (seconds, shifts added), in SI where known. */
function columnSI(ds, j, si = 1) {
  const tf = timeFactor(ds);
  const off = Number(ds.offset) || 0;
  const t = [];
  const v = [];
  for (const r of ds.rows ?? []) {
    const x = r[j + 1];
    const tt = r[0];
    if (!Number.isFinite(x) || !Number.isFinite(tt)) continue;
    const time = tt * tf + off;
    if (t.length && time < t[t.length - 1]) continue; // out of order: skipped
    if (t.length && time === t[t.length - 1]) {
      v[v.length - 1] = x * si; // the same moment twice: the later value
      continue;
    }
    t.push(time);
    v.push(x * si);
  }
  return { t: Float64Array.from(t), v: Float64Array.from(v) };
}

function median(a) {
  if (!a.length) return NaN;
  const s = Float64Array.from(a).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The longest step between samples that is still drawn and read across (a gap beyond it is not). */
function gapLimit(t) {
  const steps = [];
  for (let i = 1; i < t.length; i++) steps.push(t[i] - t[i - 1]);
  return Math.max(2, 25 * (median(steps) || 0));
}

/** A series from times and values (as seriesOf makes them): peaks, range and gap worked out. */
export function makeSeries(fields, t, v) {
  const s = { ...fields, t, v, span: t.length ? [t[0], t[t.length - 1]] : [0, 0], gap: gapLimit(t) };
  // The largest value so far at each sample, for gauges' and readouts' "max" marks.
  const peak = new Float64Array(v.length);
  let m = -Infinity;
  for (let i = 0; i < v.length; i++) peak[i] = m = Math.max(m, v[i]);
  s.peak = peak;
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of v) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  s.range = v.length ? [lo, hi] : [0, 1];
  return s;
}

/**
 * Every series the video can show from the logbook's data sets: [{ key, ds (id), col, label
 * (data set · column), name (column), kind, unit (shown), predicted, t, v, span, range }], values
 * in the units shown (`system`: metric or imperial). OpenRocket's vertical orientation also gives
 * "Tilt from vertical". Hidden data sets are included: the video has its own choice.
 */
export function seriesOf(datasets, system = 'metric') {
  const out = [];
  for (const ds of datasets ?? []) {
    if (!ds?.rows?.length || !ds.columns?.length) continue;
    ds.columns.forEach((c, j) => {
      const { kind, si } = kindOf(c, ds.source);
      const shown = SHOWN[kind]?.[system];
      const unit = shown ? shown[0] : c.unit ?? '';
      const factor = shown ? si / shown[1] : 1;
      const name = c.name || QUANTITIES[c.q]?.label || 'Data';
      const { t, v } = columnSI(ds, j, factor);
      if (t.length < 2) return;
      const fields = { ds: ds.id, col: j, name, label: `${ds.name} · ${name}`, kind, unit, predicted: isPrediction(ds) };
      out.push(makeSeries({ key: `${ds.id}:${j}`, ...fields }, t, v));
      if (kind === 'angle' && /vertical orientation|zenith|elevation|pitch angle/i.test(name)) {
        // Above the horizon (90° straight up) as tilt from vertical, as flight computers give it.
        const tilt = Float64Array.from(v, (x) => 90 - x);
        out.push(makeSeries({ key: `${ds.id}:tilt`, ...fields, col: j, name: 'Tilt from vertical', label: `${ds.name} · Tilt from vertical`, derived: true }, t, tilt));
      }
    });
  }
  return out;
}

/** A series' value at time `t` (linear between samples), or null outside it or across a gap. */
export function valueAt(s, t) {
  const { t: ts, v } = s;
  const n = ts.length;
  if (!n || !Number.isFinite(t)) return null;
  const tol = Math.min(0.05, s.gap / 25);
  if (t < ts[0] - tol || t > ts[n - 1] + tol) return null;
  if (t <= ts[0]) return v[0];
  if (t >= ts[n - 1]) return v[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  const dt = ts[hi] - ts[lo];
  if (dt > s.gap) return null;
  const f = dt > 0 ? (t - ts[lo]) / dt : 0;
  return v[lo] + (v[hi] - v[lo]) * f;
}

/** The largest value of a series up to time `t` (null before it starts). */
export function peakAt(s, t) {
  const { t: ts } = s;
  if (!ts.length || t < ts[0]) return null;
  let lo = 0;
  let hi = ts.length - 1;
  if (t >= ts[hi]) return s.peak[hi];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  return Math.max(s.peak[lo], valueAt(s, t) ?? -Infinity);
}

/** The index of the last sample at or before `t` (-1 before the first). */
export function indexAt(ts, t) {
  if (!ts.length || t < ts[0]) return -1;
  let lo = 0;
  let hi = ts.length - 1;
  if (t >= ts[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

// ------------------------------------------------------------------ flight events

const firstColumn = (ds, kind) => ds.columns.findIndex((c) => kindOf(c, ds.source).kind === kind);

/** The data set's column of `kind` with the biggest swing from its start (a 3-axis sensor's long axis). */
function liveliest(ds, kind) {
  let best = -1;
  let swing = -1;
  ds.columns.forEach((c, j) => {
    const k = kindOf(c, ds.source);
    if (k.kind !== kind) return;
    const { v } = columnSI(ds, j, k.si);
    if (v.length < 2) return;
    const b = median(v.subarray(0, Math.max(3, Math.min(v.length, 10))));
    let m = 0;
    for (const x of v) m = Math.max(m, Math.abs(x - b));
    // Named the vertical or long axis: preferred when nearly as lively.
    const named = /vert|axial|long|total|^acceleration$/i.test(c.name ?? '') ? 1.5 : 1;
    if (m * named > swing) [best, swing] = [j, m * named];
  });
  return best;
}

/**
 * When a quantity leaves its value on the pad and keeps away from it: the moment it starts to
 * (in the series' time), or null. `floor`: the least change that counts (SI); `hold`: how long
 * it must last (s). { t, pad, onPad (false: it was already away from the pad when the data begins) }
 */
function leavesPad(t, v, { floor, hold, quietFloor, rest = null, up = 0 }) {
  const n = t.length;
  if (n < 4) return null;
  // The pad: the first half second (at least 3 samples, at most a tenth of the data).
  let k = 0;
  while (k < n && t[k] - t[0] < 0.5) k++;
  k = Math.max(3, Math.min(k, Math.ceil(n / 10)));
  let head = Array.from(v.subarray(0, k));
  let pad = median(head);
  // A value no rocket at rest reads (10 g of thrust, 50 m/s): a logger that keeps only a moment
  // before launch (its first samples), else data that begins in flight.
  if (rest && !rest(pad)) {
    head = Array.from(v.subarray(0, 3));
    pad = median(head);
    if (!rest(pad)) return { t: t[0], pad, onPad: false };
  }
  const noise = Math.sqrt(head.reduce((a, x) => a + (x - pad) ** 2, 0) / head.length);
  // Away from the pad from the start (the data begins in flight): compared with where it ends,
  // at rest on the ground again.
  const tail = median(Array.from(v.subarray(Math.floor(n * 0.8))));
  const startsAway = Math.abs(pad - tail) > floor;
  // A rocket handled on the pad is noisy: that raises the bar, but not beyond reach.
  const thr = Math.max(floor, Math.min(6 * noise, 3 * floor));
  for (let i = 1; i < n; i++) {
    if (Math.abs(v[i] - pad) <= thr) continue;
    // Away from the pad for `hold` seconds (most samples), and the same way.
    const sign = Math.sign(v[i] - pad);
    // The wrong way for a launch (an altitude falling): from the sky, if it ends lower; else noise.
    if (up && sign !== up) {
      if (startsAway) return { t: t[0], pad, onPad: false };
      continue;
    }
    let j = i;
    let away = 0;
    let all = 0;
    while (j < n && t[j] - t[i] <= hold) {
      all++;
      if (Math.sign(v[j] - pad) === sign && Math.abs(v[j] - pad) > thr * 0.5) away++;
      j++;
    }
    if (j >= n && t[n - 1] - t[i] < hold) return null; // the data ends first
    if (away < Math.max(2, all * 0.8)) continue;
    // Back to the last quiet sample before it, and where between that and the next it crossed.
    const quiet = Math.max(quietFloor, Math.min(4 * noise, floor * 0.5));
    let o = i - 1;
    while (o > 0 && Math.abs(v[o] - pad) > quiet) o--;
    const d0 = Math.abs(v[o] - pad);
    const d1 = Math.abs(v[o + 1] - pad);
    const f = d1 > d0 ? Math.min(1, Math.max(0, (quiet - d0) / (d1 - d0))) : 0;
    const at = t[o] + f * (t[o + 1] - t[o]);
    if (startsAway && o === 0) return { t: t[0], pad, onPad: false };
    return { t: at, pad, onPad: !(startsAway && i <= 1) };
  }
  return startsAway ? { t: t[0], pad, onPad: false } : null;
}

// At rest an accelerometer reads gravity (1 g, or 0 with it taken off).
const ACC_PAD = { floor: 1.5 * G, hold: 0.12, quietFloor: 0.25 * G, rest: (x) => Math.abs(x) < 2 * G };

/**
 * The flight's events in a data set, on the logbook's timeline (seconds, the data set's shift
 * added): { liftoff: { t, by, onPad } | null, burnout, apogee: { t, value (m above the pad) },
 * ejection, landing } (each null when not found). Liftoff is read from the acceleration (where
 * thrust begins), else the velocity, else the altitude; a prediction's starts with its data.
 */
export function flightEvents(ds) {
  const ev = { liftoff: null, burnout: null, apogee: null, ejection: null, landing: null };
  if (!ds?.rows?.length || ds.rows.length < 2) return ev;
  const ja = liveliest(ds, 'acceleration');
  const jv = firstColumn(ds, 'velocity');
  const jh = firstColumn(ds, 'altitude');
  const series = (j, kind) => (j < 0 ? null : columnSI(ds, j, kindOf(ds.columns[j], ds.source).si ?? 1));
  const acc = series(ja, 'acceleration');
  const vel = series(jv, 'velocity');
  const alt = series(jh, 'altitude');

  if (isPrediction(ds)) {
    // A simulation starts at launch.
    const t0 = (ds.rows[0][0] ?? 0) * timeFactor(ds) + (Number(ds.offset) || 0);
    ev.liftoff = { t: t0, by: 'start', onPad: true };
  } else {
    const tries = [
      [acc, 'acceleration', ACC_PAD],
      // At rest a velocity is nothing; an altitude climbs at launch.
      [vel, 'velocity', { floor: 3, hold: 0.3, quietFloor: 0.4, rest: (x) => Math.abs(x) < 3 }],
      [alt, 'altitude', { floor: 3, hold: 0.5, quietFloor: 0.4, up: 1 }],
    ];
    for (const [s, by, opts] of tries) {
      if (!s || s.t.length < 4) continue;
      const found = leavesPad(s.t, s.v, opts);
      if (found) {
        ev.liftoff = { t: found.t, by, onPad: found.onPad };
        break;
      }
    }
  }
  const L = ev.liftoff?.t ?? -Infinity;

  // Apogee: the highest altitude after liftoff; else where the velocity turns down.
  if (alt && alt.t.length) {
    const pad = median(Array.from(alt.v.subarray(0, Math.min(alt.v.length, 5))));
    let best = -1;
    for (let i = 0; i < alt.t.length; i++) if (alt.t[i] >= L && (best < 0 || alt.v[i] > alt.v[best])) best = i;
    if (best > 0 && alt.v[best] - pad > 1) ev.apogee = { t: alt.t[best], value: alt.v[best] - pad };
  } else if (vel && vel.t.length) {
    let peak = -1;
    for (let i = 0; i < vel.t.length; i++) if (vel.t[i] >= L && (peak < 0 || vel.v[i] > vel.v[peak])) peak = i;
    for (let i = Math.max(1, peak); peak >= 0 && i < vel.t.length; i++) {
      if (vel.v[i - 1] > 0 && vel.v[i] <= 0) {
        const f = vel.v[i - 1] / (vel.v[i - 1] - vel.v[i]);
        ev.apogee = { t: vel.t[i - 1] + f * (vel.t[i] - vel.t[i - 1]), value: null };
        break;
      }
    }
  }

  // Burnout: the acceleration, pushed one way by the motor, falls back past its value on the pad
  // (the rocket slows: drag); else the fastest moment.
  if (acc && ev.liftoff) {
    // Its value on the pad; nothing for a simulation (no gravity in it) or data that begins in
    // flight (the pad unseen: thrust pushes one way, drag the other).
    let pad = 0;
    if (!isPrediction(ds)) {
      const lp = leavesPad(acc.t, acc.v, ACC_PAD);
      const p = lp?.pad ?? median(Array.from(acc.v.subarray(0, 5)));
      pad = lp?.onPad === false || !ACC_PAD.rest(p) ? 0 : p;
    }
    let i = 0;
    while (i < acc.t.length && (acc.t[i] < L || Math.abs(acc.v[i] - pad) <= 1.5 * G)) i++;
    const sign = i < acc.t.length ? Math.sign(acc.v[i] - pad) : 0;
    for (let k = i + 1; sign && k < acc.t.length; k++) {
      if (sign * (acc.v[k] - pad) < 0) {
        ev.burnout = { t: acc.t[k] };
        break;
      }
    }
    // Ejection: the sharpest jolt from burnout to well after apogee (a charge firing).
    const from = (ev.burnout?.t ?? L) + 0.5;
    const to = ev.apogee ? ev.apogee.t + 15 : Infinity;
    let best = -1;
    let jolt = 3 * G;
    for (let k = 2; k < acc.t.length - 2; k++) {
      if (acc.t[k] < from || acc.t[k] > to) continue;
      const local = median([acc.v[k - 2], acc.v[k - 1], acc.v[k + 1], acc.v[k + 2]]);
      const d = Math.abs(acc.v[k] - local);
      if (d > jolt) [best, jolt] = [k, d];
    }
    if (best >= 0) ev.ejection = { t: acc.t[best] };
  }
  if (!ev.burnout && vel && ev.liftoff) {
    let p = -1;
    for (let k = 0; k < vel.t.length; k++) if (vel.t[k] >= L && (p < 0 || vel.v[k] > vel.v[p])) p = k;
    if (p > 0) ev.burnout = { t: vel.t[p] };
  }

  // Landing: back near the pad's altitude, and staying there.
  if (alt && ev.apogee) {
    const pad = median(Array.from(alt.v.subarray(0, Math.min(alt.v.length, 5))));
    const near = Math.max(2, 0.03 * (ev.apogee.value ?? 0));
    for (let i = 0; i < alt.t.length; i++) {
      if (alt.t[i] <= ev.apogee.t || alt.v[i] - pad > near) continue;
      let j = i;
      let ok = true;
      while (j < alt.t.length && alt.t[j] - alt.t[i] < 2) if (alt.v[j++] - pad > near * 2) ok = false;
      if (ok) {
        ev.landing = { t: alt.t[i] };
        break;
      }
    }
  }
  return ev;
}

export const EVENT_NAMES = { liftoff: 'Liftoff', burnout: 'Burnout', apogee: 'Apogee', ejection: 'Ejection', landing: 'Landing' };

// ------------------------------------------------------------------ the video's clock

/**
 * The video's clock on the logbook's timeline. `sync`: { video (liftoff in the video, s), flight
 * (liftoff on the timeline, s), speed (data seconds per video second: 1, or ¼ for slow motion
 * filmed at 120 fps and played at 30), second: { video, flight } (a second moment seen in both,
 * which sets the speed instead) }. Returns { toFlight(v), toVideo(f), speed }.
 */
export function clockOf(sync) {
  const v0 = Number.isFinite(sync?.video) ? sync.video : 0;
  const f0 = Number.isFinite(sync?.flight) ? sync.flight : 0;
  let speed = Number(sync?.speed) > 0 ? Number(sync.speed) : 1;
  const two = sync?.second;
  if (two && Number.isFinite(two.video) && Number.isFinite(two.flight) && Math.abs(two.video - v0) >= 0.2) {
    const s = (two.flight - f0) / (two.video - v0);
    if (s > 0.01 && s < 100) speed = s;
  }
  return {
    speed,
    toFlight: (v) => f0 + (v - v0) * speed,
    toVideo: (f) => v0 + (f - f0) / speed,
  };
}

/** "T+ 0:03.2" / "T− 0:05.0" for flight time `t` (s after liftoff). */
export function missionClock(t) {
  if (!Number.isFinite(t)) return 'T  –';
  const sign = t < -0.05 ? '−' : '+';
  // Rounded to tenths first, so 59.96 s reads 1:00.0, not 0:60.0.
  const tenths = Math.round(Math.abs(t) * 10);
  const m = Math.floor(tenths / 600);
  const s = (tenths - m * 600) / 10;
  return `T${sign} ${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

/** "1:02.35": minutes, seconds, hundredths. */
export function clockText(s) {
  if (!Number.isFinite(s)) return '–';
  const hundredths = Math.round(Math.abs(s) * 100);
  const neg = s < 0 && hundredths > 0;
  const m = Math.floor(hundredths / 6000);
  const r = (hundredths - m * 6000) / 100;
  return `${neg ? '−' : ''}${m}:${r < 10 ? '0' : ''}${r.toFixed(2)}`;
}

/** Seconds from "1:02.35", "62.35" or "62,35"; null if it is not a time. */
export function parseClock(text) {
  const t = String(text ?? '').trim().replace(',', '.');
  const m = t.match(/^(-|−)?(?:(\d+):)?(\d+(?:\.\d*)?)$/);
  if (!m) return null;
  const v = (Number(m[2] ?? 0) * 60) + Number(m[3]);
  return m[1] ? -v : v;
}

/** The best prediction to set against a measured series: same kind, the closest name. */
export function bestPrediction(s, all) {
  if (!s) return null;
  const same = all.filter((p) => p.predicted && p.kind === s.kind && p.unit === s.unit);
  if (!same.length) return null;
  const name = s.name.toLowerCase();
  const score = (p) => {
    const n = p.name.toLowerCase();
    if (n === name) return 6;
    if (s.kind === 'altitude') return /sea level/.test(n) ? 1 : 4;
    if (s.kind === 'velocity') return /vertical/.test(n) ? 4 : /total/.test(n) ? 3 : 1;
    if (s.kind === 'acceleration') return /vertical/.test(name) ? (/vertical/.test(n) ? 4 : 1) : /total/.test(n) ? 4 : /vertical/.test(n) ? 3 : 1;
    if (s.kind === 'angle') return /tilt/.test(name) && /tilt/.test(n) ? 5 : /attack/.test(name) && /attack/.test(n) ? 5 : 1;
    if (s.kind === 'rate') return /spin|roll/.test(name) && /roll/.test(n) ? 5 : /pitch/.test(name) && /pitch/.test(n) ? 4 : /yaw/.test(name) && /yaw/.test(n) ? 4 : 1;
    return 1;
  };
  return same.slice().sort((a, b) => score(b) - score(a))[0];
}

/** The angle columns of a data set that make an orientation: tilt (or elevation), heading, roll. */
export function guessAngles(ds) {
  let tilt = -1;
  let heading = -1;
  let roll = -1;
  let elevation = false;
  ds.columns.forEach((c, j) => {
    if (kindOf(c, ds.source).kind !== 'angle') return;
    const n = c.name ?? '';
    if (tilt < 0 && /zenith|vertical orientation|elevation/i.test(n)) [tilt, elevation] = [j, true];
    else if (tilt < 0 && /tilt|inclination|off.?vertical/i.test(n)) tilt = j;
    else if (heading < 0 && /azimuth|heading|lateral orientation|direction|bearing/i.test(n)) heading = j;
    else if (roll < 0 && /roll/i.test(n)) roll = j;
  });
  return tilt >= 0 ? { tilt, heading, roll, elevation } : null;
}

// ------------------------------------------------------------------ orientation

// Quaternions [w, x, y, z]: body to world. World: x, y level, z up.
export function qMul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}

export function qAxis(x, y, z, angle) {
  const n = Math.hypot(x, y, z) || 1;
  const s = Math.sin(angle / 2) / n;
  return [Math.cos(angle / 2), x * s, y * s, z * s];
}

export function qRotate(q, [x, y, z]) {
  const [w, a, b, c] = q;
  // v + 2w(u×v) + 2u×(u×v)
  const tx = 2 * (b * z - c * y);
  const ty = 2 * (c * x - a * z);
  const tz = 2 * (a * y - b * x);
  return [x + w * tx + (b * tz - c * ty), y + w * ty + (c * tx - a * tz), z + w * tz + (a * ty - b * tx)];
}

function qNorm(q) {
  const n = Math.hypot(...q) || 1;
  return q.map((x) => x / n);
}

/** Tilt from vertical (°) and the way it leans (° from the world's x axis) of orientation `q`. */
export function tiltOf(q) {
  const [x, y, z] = qRotate(q, [0, 0, 1]);
  return { tilt: Math.acos(Math.max(-1, Math.min(1, z))) / DEG, heading: Math.atan2(y, x) / DEG };
}

/** The data set's gyro columns, guessed: { cols: [x, y, z] column indexes (-1: none), roll, nose, tilt }. */
export function guessGyro(ds) {
  const rates = [];
  ds.columns.forEach((c, j) => {
    if (kindOf(c, ds.source).kind === 'rate') rates.push(j);
  });
  if (!rates.length) return null;
  const name = (j) => ds.columns[j].name ?? '';
  const axisOf = (j) => {
    const n = name(j);
    for (const [a, re] of [[0, /(^|[^a-z])x([^a-z]|$)|(gyro|rate|w)_?x$|roll/i], [1, /(^|[^a-z])y([^a-z]|$)|(gyro|rate|w)_?y$|pitch/i], [2, /(^|[^a-z])z([^a-z]|$)|(gyro|rate|w)_?z$|yaw/i]]) {
      if (re.test(n)) return a;
    }
    return -1;
  };
  const cols = [-1, -1, -1];
  for (const j of rates) {
    const a = axisOf(j);
    if (a >= 0 && cols[a] < 0) cols[a] = j;
  }
  for (const j of rates) {
    if (cols.includes(j)) continue;
    const free = cols.indexOf(-1);
    if (free >= 0) cols[free] = j;
  }
  // The axis along the rocket: one named so; else the accelerometer axis that read 1 g on the pad
  // (gravity holds a standing rocket along its length; its sign says which way the nose is); else
  // the gyro that turned through more than half a turn when the others did not (a rocket spins
  // about its length, but can only pitch over less than 90°); else z.
  let roll = 2;
  let nose = 1;
  const named = cols.findIndex((j) => j >= 0 && /roll|axial|long|spin/i.test(name(j)));
  const accel = [-1, -1, -1];
  ds.columns.forEach((c, j) => {
    if (kindOf(c, ds.source).kind !== 'acceleration') return;
    const n = c.name ?? '';
    const a = /(^|[^a-z])x([^a-z]|$)|_x$/i.test(n) ? 0 : /(^|[^a-z])y([^a-z]|$)|_y$/i.test(n) ? 1 : /(^|[^a-z])z([^a-z]|$)|_z$/i.test(n) ? 2 : -1;
    if (a >= 0 && accel[a] < 0) accel[a] = j;
  });
  const turned = cols.map((j) => {
    if (j < 0) return 0;
    const { t, v } = columnSI(ds, j, kindOf(ds.columns[j], ds.source).si);
    const bias = median(Array.from(v.subarray(0, Math.max(3, Math.floor(v.length / 10)))));
    let angle = 0;
    let most = 0;
    for (let i = 1; i < t.length; i++) {
      angle += ((v[i] + v[i - 1]) / 2 - bias) * Math.min(1, t[i] - t[i - 1]);
      most = Math.max(most, Math.abs(angle));
    }
    return most / DEG;
  });
  if (named >= 0) roll = named;
  else if (accel.filter((j) => j >= 0).length >= 2) {
    const pad = accel.map((j) => {
      if (j < 0) return 0;
      const { t, v } = columnSI(ds, j, kindOf(ds.columns[j], ds.source).si);
      let k = 0;
      while (k < t.length && t[k] - t[0] < 0.5) k++;
      return median(Array.from(v.subarray(0, Math.max(3, k))));
    });
    const best = pad.reduce((b, x, a) => (Math.abs(x) > Math.abs(pad[b]) ? a : b), 0);
    if (Math.abs(pad[best]) > 0.6 * G) [roll, nose] = [best, Math.sign(pad[best]) || 1];
  } else {
    const spun = turned.map((x, a) => [x, a]).filter(([x]) => x > 180);
    if (spun.length === 1 && turned.every((x, a) => a === spun[0][1] || x < 120)) roll = spun[0][1];
  }
  return { cols, roll, nose, tilt: 0 };
}

/**
 * The rocket's orientation through the flight from gyro rates: integrated from the pad, where it
 * stands `cfg.tilt` degrees from vertical, with the gyros' drift (their reading on the pad
 * before liftoff) taken off. `cfg`: { cols: [x, y, z] column indexes (-1: none), roll: which of
 * the three runs along the rocket, nose: 1 if that axis points to the nose, -1 if to the tail,
 * tilt, unit (for columns whose unit says nothing) }. `liftoff`: on the timeline.
 * Returns { t, q (4 per sample), spin (roll rate, °/s), bias, notes }.
 */
export function gyroTrack(ds, cfg, liftoff) {
  const notes = [];
  const cols = (cfg?.cols ?? []).slice(0, 3);
  while (cols.length < 3) cols.push(-1);
  const r = [0, 1, 2].includes(cfg?.roll) ? cfg.roll : 2;
  const nose = cfg?.nose === -1 ? -1 : 1;
  if (cols[r] < 0) notes.push('No gyro along the rocket: its spin is not shown.');
  if (cols.filter((j) => j >= 0 && j !== cols[r]).length < 2) notes.push('One gyro across the rocket is missing: it leans only one way here.');
  const fallback = QUANTITIES.rate.units[cfg?.unit] ?? DEG;
  const per = cols.map((j) => {
    if (j < 0 || !ds.columns[j]) return null;
    const k = kindOf(ds.columns[j], ds.source);
    return columnSI(ds, j, k.kind === 'rate' ? k.si : fallback);
  });
  const base = per.find(Boolean);
  if (!base || base.t.length < 2) return null;
  // One timeline for the three: the first gyro's (the others read at its times).
  const t = base.t;
  const at = (s, time) => (s ? valueAt({ ...s, gap: Infinity }, time) ?? 0 : 0);
  const w = [0, 1, 2].map((a) => Float64Array.from(t, (time) => at(per[a], time)));
  // Drift: the median reading on the pad, from 2 s to 0.15 s before liftoff.
  const L = Number.isFinite(liftoff) ? liftoff : t[0];
  const bias = [0, 0, 0];
  const pad = [];
  for (let i = 0; i < t.length; i++) if (t[i] >= L - 2 && t[i] <= L - 0.15) pad.push(i);
  if (pad.length >= 5 && t[pad[pad.length - 1]] - t[pad[0]] >= 0.2) {
    for (let a = 0; a < 3; a++) bias[a] = median(pad.map((i) => w[a][i]));
  } else if (Number.isFinite(liftoff)) {
    notes.push('Little data on the pad before liftoff: the gyros\' drift is not taken off.');
  }
  // Sensor axes to the rocket's: z along it to the nose, x and y across (right-handed).
  const a1 = (r + 1) % 3;
  const a2 = (r + 2) % 3;
  const body = (i) => [w[a1][i] - bias[a1], nose * (w[a2][i] - bias[a2]), nose * (w[r][i] - bias[r])];
  const q0 = qAxis(0, 1, 0, (Number(cfg?.tilt) || 0) * DEG);
  const q = new Float64Array(t.length * 4);
  const spin = new Float64Array(t.length);
  let cur = q0;
  const start = Math.max(0, indexAt(t, L - 0.1));
  for (let i = 0; i < t.length; i++) {
    const b = body(i);
    spin[i] = b[2] / DEG;
    if (i > start) {
      const p = body(i - 1);
      const dt = Math.min(t[i] - t[i - 1], 1);
      const m = [(b[0] + p[0]) / 2, (b[1] + p[1]) / 2, (b[2] + p[2]) / 2];
      const angle = Math.hypot(...m) * dt;
      if (angle > 0) cur = qNorm(qMul(cur, qAxis(m[0], m[1], m[2], angle)));
    }
    q.set(cur, i * 4);
  }
  return { t, q, spin, bias: bias.map((b) => b / DEG), notes };
}

/**
 * The rocket's orientation from angles a flight computer worked out: tilt from vertical, and if
 * there, the way it leans (heading) and its roll. `cfg`: { tilt, heading, roll } column indexes
 * (-1: none), or tilt as OpenRocket's angle above the horizon (`elevation`: true).
 */
export function angleTrack(ds, cfg) {
  const col = (j) => {
    if (!(j >= 0) || !ds.columns[j]) return null;
    const k = kindOf(ds.columns[j], ds.source);
    return columnSI(ds, j, k.kind === 'angle' ? k.si : DEG);
  };
  const tilt = col(cfg?.tilt);
  if (!tilt || tilt.t.length < 2) return null;
  const heading = col(cfg?.heading);
  const roll = col(cfg?.roll);
  const t = tilt.t;
  const q = new Float64Array(t.length * 4);
  for (let i = 0; i < t.length; i++) {
    const th = cfg?.elevation ? Math.PI / 2 - tilt.v[i] : tilt.v[i];
    const hd = heading ? valueAt({ ...heading, gap: Infinity }, t[i]) ?? 0 : 0;
    const rl = roll ? valueAt({ ...roll, gap: Infinity }, t[i]) ?? 0 : 0;
    // Lean by `th` toward `heading` (turning the rocket about its length only by `roll`, so a
    // heading that wanders while it stands nearly upright does not spin it); then roll.
    const lean = qMul(qMul(qAxis(0, 0, 1, hd), qAxis(0, 1, 0, th)), qAxis(0, 0, 1, -hd));
    q.set(qMul(lean, qAxis(0, 0, 1, rl)), i * 4);
  }
  return { t, q, spin: null, bias: null, notes: [] };
}

/** The orientation of a track at time `t`, between its samples; null outside it. */
export function orientationAt(track, t) {
  if (!track || !track.t.length || !Number.isFinite(t)) return null;
  const { t: ts, q } = track;
  const n = ts.length;
  if (t <= ts[0]) return Array.from(q.subarray(0, 4));
  if (t >= ts[n - 1]) return t - ts[n - 1] > 2 ? null : Array.from(q.subarray((n - 1) * 4, n * 4));
  const i = indexAt(ts, t);
  const f = (t - ts[i]) / (ts[i + 1] - ts[i] || 1);
  const a = q.subarray(i * 4, i * 4 + 4);
  let b = Array.from(q.subarray(i * 4 + 4, i * 4 + 8));
  if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0) b = b.map((x) => -x);
  return qNorm([0, 1, 2, 3].map((k) => a[k] + (b[k] - a[k]) * f));
}

/** The rocket's spin (°/s, about its length) at `t`, from a gyro track. */
export function spinAt(track, t) {
  if (!track?.spin) return null;
  return valueAt({ t: track.t, v: track.spin, gap: Infinity }, t);
}

// ------------------------------------------------------------------ the motor's sound

/** The loudness of mono samples: root mean square per `bin` seconds. */
export function loudness(samples, sampleRate, bin = 0.01) {
  const per = Math.max(1, Math.round(sampleRate * bin));
  const out = new Float32Array(Math.ceil(samples.length / per));
  for (let b = 0; b < out.length; b++) {
    let sum = 0;
    const end = Math.min(samples.length, (b + 1) * per);
    for (let i = b * per; i < end; i++) sum += samples[i] * samples[i];
    out[b] = Math.sqrt(sum / Math.max(1, end - b * per));
  }
  return out;
}

/**
 * Where loud, lasting sounds begin in a loudness envelope (RMS per `bin` seconds): a motor
 * lighting is much louder than the second and a half before it and stays loud for half a second
 * or more, unlike a clap, a click or a voice. The best first: [{ t, score, rise (dB) }].
 */
export function soundStarts(env, bin = 0.01, { max = 4 } = {}) {
  const n = env.length;
  const e = Float64Array.from(env, (x) => x * x);
  const sorted = Float64Array.from(e).sort();
  const floor = Math.max(sorted[Math.floor(n * 0.5)] ?? 0, 1e-12) * 1e-3 + 1e-12;
  const B = Math.round(1.5 / bin);
  const gapBins = Math.round(0.1 / bin);
  const A = Math.round(0.5 / bin);
  const S = Math.round(0.6 / bin);
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + e[i];
  const mean = (a, b) => (b > a ? (cum[Math.min(b, n)] - cum[Math.max(0, a)]) / (Math.min(b, n) - Math.max(0, a)) : 0);
  const p90 = sorted[Math.floor(n * 0.9)] ?? 0;
  const found = [];
  for (let i = Math.round(0.2 / bin); i < n - Math.round(0.25 / bin); i++) {
    const before = mean(i - B, i - gapBins) + floor;
    const after = mean(i, i + A) + floor;
    const rise = 10 * Math.log10(after / before);
    if (rise < 10) continue;
    let loud = 0;
    let all = 0;
    for (let j = i; j < Math.min(n, i + S); j++, all++) if (e[j] > before * 6) loud++;
    const lasting = loud / Math.max(1, all);
    if (lasting < 0.5) continue;
    // Among the loudest parts of the video, and lasting: the motor rather than a pop.
    const level = Math.max(0, Math.min(1.5, 1 + Math.log10((after + 1e-12) / (p90 + 1e-12)) / 2));
    found.push({ i, score: rise * lasting * level, rise, before });
  }
  // The best of each neighbourhood (two seconds), then where exactly it begins.
  found.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of found) {
    if (picked.length >= max) break;
    if (picked.some((p) => Math.abs(p.i - c.i) < 2 / bin)) continue;
    picked.push(c);
  }
  return picked.map((c) => {
    let j = Math.max(0, c.i - Math.round(0.3 / bin));
    while (j < n - 1 && e[j] <= c.before * 4) j++;
    return { t: j * bin, score: Math.round(c.score * 10) / 10, rise: Math.round(c.rise) };
  });
}

export const SPEED_OF_SOUND = 343; // m/s, at 20 °C
