// Flight video (logbook/flight-video.js): the gauges, graphs and the rocket's orientation drawn
// over the video on a canvas. The preview and each frame of the MP4 are drawn by the same code
// (drawOverlay), at whatever size the canvas has: widgets are placed and sized as fractions of
// the frame. A widget's still parts (a graph's axes and curves) are drawn once and kept.
import { formatNumber, thin, ticks } from './data.js';
import { bestPrediction, missionClock, orientationAt, peakAt, qRotate, spinAt, tiltOf, valueAt } from './flight.js';

/** The kinds of widget: name, width per height, default height (fraction of the frame's shorter side). */
export const WIDGETS = {
  clock: { name: 'Flight clock', aspect: 2.6, size: 0.13 },
  readout: { name: 'Number', aspect: 1.9, size: 0.16 },
  gauge: { name: 'Gauge', aspect: 1, size: 0.3 },
  bar: { name: 'Bar', aspect: 0.46, size: 0.42 },
  graph: { name: 'Graph', aspect: 2.0, size: 0.3 },
  compare: { name: 'Prediction vs reality', aspect: 2.0, size: 0.36 },
  attitude: { name: 'Orientation', aspect: 0.78, size: 0.4 },
};

export const COLORS = {
  altitude: '#38bdf8', length: '#38bdf8', velocity: '#34d399', acceleration: '#f472b6', rate: '#a78bfa', angle: '#fb923c', other: '#e2e8f0',
};
const PREDICTED = '#fbbf24';
// The overlay's typeface: Inter, bundled (flight-video.js loads it as "Flight Overlay"), so the MP4
// looks the same made on any computer; the system's own until it has loaded.
export const FONT_NAME = 'Flight Overlay';
const FONT = `"${FONT_NAME}", Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
// Text is white and greys; colour is kept for the data's lines, arcs and bars.
const INK = '#f8fafc';
const INK_SOFT = 'rgba(226, 232, 240, 0.7)';
const INK_FAINT = 'rgba(226, 232, 240, 0.5)';
const DEG = Math.PI / 180;
const newId = () => Math.random().toString(36).slice(2, 10);

/** A widget's box in a frame W × H: { x, y, w, h } in pixels, kept inside the frame. */
export function widgetRect(cfg, W, H) {
  const kind = WIDGETS[cfg.type] ?? WIDGETS.readout;
  const base = Math.min(W, H);
  let h = Math.max(24, (Number(cfg.size) || kind.size) * base);
  let w = h * kind.aspect;
  if (w > W) [w, h] = [W, W / kind.aspect];
  if (h > H) [w, h] = [H * kind.aspect, H];
  const x = Math.min(Math.max(0, (Number(cfg.x) || 0) * W), W - w);
  const y = Math.min(Math.max(0, (Number(cfg.y) || 0) * H), H - h);
  return { x, y, w, h };
}

/**
 * Widgets laid out for a frame of `aspect` (width / height) from the data there is: the clock,
 * altitude (against the prediction if there is one), velocity, acceleration and orientation.
 */
export function suggestWidgets(series, tracks, aspect = 16 / 9) {
  const W = aspect >= 1 ? aspect : 1;
  const H = aspect >= 1 ? 1 : 1 / aspect;
  const m = 0.035;
  const place = (type, size, corner, below = 0) => {
    const w = size * WIDGETS[type].aspect;
    const x = corner.endsWith('l') ? m : W - m - w;
    const y = corner.startsWith('t') ? m + below : corner.startsWith('b') ? H - m - size - below : (H - size) / 2;
    return { id: newId(), type, x: x / W, y: y / H, size, title: '', series: null, pred: null, window: 'video', src: null };
  };
  const measured = (kind) => series.find((s) => !s.predicted && !s.derived && s.kind === kind) ?? null;
  const any = (kind) => measured(kind) ?? series.find((s) => s.kind === kind && !s.derived) ?? null;
  const out = [place('clock', 0.13, 'tl')];
  const alt = any('altitude');
  const pred = alt && !alt.predicted ? bestPrediction(alt, series) : null;
  const graph = alt && pred ? 'compare' : 'graph';
  // A narrow (portrait) frame: the graph across it, the gauge above.
  const graphSize = Math.min(graph === 'compare' ? 0.36 : 0.3, (W - 2 * m) / WIDGETS[graph].aspect);
  if (alt) out.push({ ...place(graph, graphSize, 'bl'), series: alt.key, pred: pred?.key ?? null });
  const vel = any('velocity');
  let rightFree = H - m; // how far down the right side is free, from the top
  if (vel) {
    const gw = 0.28 * WIDGETS.gauge.aspect;
    const meets = alt && m + graphSize * WIDGETS[graph].aspect + m > W - m - gw;
    const below = meets ? graphSize + m : 0;
    out.push({ ...place('gauge', 0.28, 'br', below), series: vel.key });
    rightFree = H - m - 0.28 - below - m;
  }
  const acc = measured('acceleration');
  if (acc) out.push({ ...place('readout', 0.15, 'tl', 0.13 + m), series: acc.key });
  const track = [...tracks.values()].find((t) => !t.predicted) ?? [...tracks.values()][0];
  // The orientation at the top right, above the gauge (smaller in a square frame).
  if (track) out.push({ ...place('attitude', Math.max(0.16, Math.min(aspect >= 1 ? 0.4 : 0.34, rightFree - m)), 'tr'), src: track.ds });
  if (out.length === 1 && series.length) out.push({ ...place('graph', 0.3, 'bl'), series: series[0].key });
  return out;
}

const font = (ctx, px, weight = 500) => { ctx.font = `${weight} ${Math.max(6, Math.round(px))}px ${FONT}`; };

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function panel(ctx, { x, y, w, h }) {
  roundRect(ctx, x, y, w, h, Math.max(1, Math.min(w, h) * 0.015));
  ctx.fillStyle = 'rgba(9, 12, 18, 0.66)';
  ctx.fill();
  ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.004);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.stroke();
}

/** A number already rounded to text, without a minus sign when it rounded to nothing ("-0"). */
const noNegZero = (text) => (/^-0(\.0*)?$/.test(text) ? text.slice(1) : text);

/** A value as the widgets print it: digits by size, "–" when there is none. */
export function shown(v) {
  if (v == null || !Number.isFinite(v)) return '–';
  const a = Math.abs(v);
  return formatNumber(v, a >= 1000 ? 1 : a >= 100 ? 1 : a >= 10 ? 0.1 : 0.01);
}

// Character widths by font, for numbers drawn with every digit the same width (so a changing value
// does not jiggle: canvas text cannot ask the font for its tabular figures).
const widths = new Map();
/** Forgets measured widths (when the overlay's font has loaded, its widths change). */
export function resetTextCache() {
  widths.clear();
}
function charWidth(ctx, ch) {
  let m = widths.get(ctx.font);
  if (!m) {
    if (widths.size > 300) widths.clear();
    m = new Map();
    widths.set(ctx.font, m);
  }
  let w = m.get(ch);
  if (w == null) {
    if (ch === '#') for (let d = 0, best = 0; d < 10; d++) w = best = Math.max(best, ctx.measureText(String(d)).width); // the digits' cell
    else w = ctx.measureText(ch).width;
    m.set(ch, w);
  }
  return w;
}
const isDigit = (ch) => ch >= '0' && ch <= '9';
function tabularWidth(ctx, text) {
  let w = 0;
  for (const ch of text) w += isDigit(ch) ? charWidth(ctx, '#') : charWidth(ctx, ch);
  return w;
}
function fillTabular(ctx, text, x, y) {
  const cell = charWidth(ctx, '#');
  ctx.textAlign = 'left';
  for (const ch of text) {
    const w = charWidth(ctx, ch);
    if (isDigit(ch)) {
      ctx.fillText(ch, x + (cell - w) / 2, y);
      x += cell;
    } else {
      ctx.fillText(ch, x, y);
      x += w;
    }
  }
}

// Small capitals' spacing (where canvas has letterSpacing).
const spacing = (ctx, px) => { ctx.letterSpacing = px ? `${(px * 0.09).toFixed(2)}px` : '0px'; };

/**
 * Pieces of text on one baseline, side by side: [{ text, px, weight, color, tabular (digits all one
 * width), caps (spaced capitals), lead (space before it) }], aligned at x; shrunk (to 60%) to fit
 * `max`. Returns the width drawn.
 */
function runs(ctx, items, x, y, { align = 'left', max = Infinity } = {}) {
  const live = items.filter((it) => it && it.text != null && it.text !== '');
  const textOf = (it) => (it.caps ? String(it.text).toUpperCase() : String(it.text));
  const widthOf = (it, k) => {
    font(ctx, it.px * k, it.weight ?? 500);
    spacing(ctx, it.caps ? it.px * k : 0);
    return (it.lead ?? 0) * k + (it.tabular ? tabularWidth(ctx, textOf(it)) : ctx.measureText(textOf(it)).width);
  };
  let k = 1;
  let total = live.reduce((a, it) => a + widthOf(it, 1), 0);
  if (total > max) {
    k = Math.max(0.6, max / total);
    total = live.reduce((a, it) => a + widthOf(it, k), 0);
  }
  let at = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
  ctx.textBaseline = 'alphabetic';
  for (const it of live) {
    font(ctx, it.px * k, it.weight ?? 500);
    spacing(ctx, it.caps ? it.px * k : 0);
    ctx.fillStyle = it.color ?? INK;
    at += (it.lead ?? 0) * k;
    const text = textOf(it);
    if (it.tabular) fillTabular(ctx, text, at, y);
    else {
      ctx.textAlign = 'left';
      ctx.fillText(text, at, y);
    }
    at += it.tabular ? tabularWidth(ctx, text) : ctx.measureText(text).width;
  }
  spacing(ctx, 0);
  return total;
}

/** A title in spaced small capitals, fitted to `max` pixels. */
function caps(ctx, text, x, y, px, { color = INK_SOFT, align = 'left', max = Infinity, weight = 600 } = {}) {
  const t = String(text ?? '').toUpperCase();
  if (!t) return;
  spacing(ctx, px);
  const fitted = fitText(ctx, t, max, px, weight);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(fitted, x, y);
  spacing(ctx, 0);
}

/** Text that fits in `max` pixels: shrunk, then cut with an ellipsis. */
function fitText(ctx, text, max, px, weight) {
  font(ctx, px, weight);
  let t = String(text);
  if (ctx.measureText(t).width <= max) return t;
  const smaller = px * Math.max(0.7, max / ctx.measureText(t).width);
  font(ctx, smaller, weight);
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return ctx.measureText(t).width <= max ? t : `${t}…`;
}

// ------------------------------------------------------------------ the widgets

function drawReadout(ctx, r, wd, t) {
  const s = wd.series;
  const v = s ? valueAt(s, t) : null;
  const pad = r.h * 0.13;
  caps(ctx, wd.title, r.x + pad, r.y + pad + r.h * 0.1, r.h * 0.115, { max: r.w - 2 * pad });
  runs(ctx, [
    { text: shown(v), px: r.h * 0.42, weight: 600, tabular: true },
    { text: s?.unit ?? '', px: r.h * 0.16, color: INK_SOFT, lead: r.h * 0.06 },
  ], r.x + r.w - pad, r.y + r.h * 0.68, { align: 'right', max: r.w - 2 * pad });
  const peak = s ? peakAt(s, t) : null;
  if (peak != null && v != null) {
    runs(ctx, [
      { text: 'Max', px: r.h * 0.095, weight: 600, color: INK_FAINT, caps: true },
      { text: shown(peak), px: r.h * 0.125, color: INK_SOFT, tabular: true, lead: r.h * 0.05 },
    ], r.x + r.w - pad, r.y + r.h - pad * 0.95, { align: 'right', max: r.w - 2 * pad });
  }
}

/** A gauge's scale: round values from the data's lowest (or 0) to its highest. */
function scaleOf(s, extra = null) {
  let [lo, hi] = s?.range ?? [0, 1];
  if (extra) [lo, hi] = [Math.min(lo, extra[0]), Math.max(hi, extra[1])];
  if (lo > 0) lo = 0;
  if (hi < 0) hi = 0;
  return ticks(lo, hi, 5);
}

function drawGauge(ctx, r, wd, t) {
  const s = wd.series;
  const color = COLORS[s?.kind] ?? COLORS.other;
  const v = s ? valueAt(s, t) : null;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h * 0.43;
  const rad = r.h * 0.33;
  const A0 = 135 * DEG;
  const A1 = 405 * DEG;
  const sc = wd.scale ??= scaleOf(s);
  const at = (x) => A0 + ((Math.min(sc.hi, Math.max(sc.lo, x)) - sc.lo) / (sc.hi - sc.lo || 1)) * (A1 - A0);
  ctx.lineCap = 'butt';
  ctx.lineWidth = r.h * 0.055;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.beginPath();
  ctx.arc(cx, cy, rad, A0, A1);
  ctx.stroke();
  if (v != null) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    const z = at(Math.max(sc.lo, Math.min(0, sc.hi)));
    const a = at(v);
    ctx.arc(cx, cy, rad, Math.min(z, a), Math.max(z, a) + 1e-6);
    ctx.stroke();
  }
  // Ticks and their values.
  ctx.lineWidth = Math.max(1, r.h * 0.008);
  font(ctx, r.h * 0.06, 500);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const x of sc.values) {
    const a = at(x);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (rad - r.h * 0.045), cy + Math.sin(a) * (rad - r.h * 0.045));
    ctx.lineTo(cx + Math.cos(a) * (rad - r.h * 0.085), cy + Math.sin(a) * (rad - r.h * 0.085));
    ctx.stroke();
    ctx.fillStyle = INK_FAINT;
    ctx.fillText(formatNumber(x, sc.step), cx + Math.cos(a) * (rad - r.h * 0.14), cy + Math.sin(a) * (rad - r.h * 0.14));
  }
  // The highest so far, and the needle.
  const peak = s ? peakAt(s, t) : null;
  if (peak != null) {
    const a = at(peak);
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (rad + r.h * 0.035), cy + Math.sin(a) * (rad + r.h * 0.035));
    ctx.lineTo(cx + Math.cos(a - 0.06) * (rad + r.h * 0.085), cy + Math.sin(a - 0.06) * (rad + r.h * 0.085));
    ctx.lineTo(cx + Math.cos(a + 0.06) * (rad + r.h * 0.085), cy + Math.sin(a + 0.06) * (rad + r.h * 0.085));
    ctx.closePath();
    ctx.fill();
  }
  if (v != null) {
    const a = at(v);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = r.h * 0.018;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(a) * r.h * 0.04, cy - Math.sin(a) * r.h * 0.04);
    ctx.lineTo(cx + Math.cos(a) * (rad - r.h * 0.07), cy + Math.sin(a) * (rad - r.h * 0.07));
    ctx.stroke();
  }
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(cx, cy, r.h * 0.028, 0, 2 * Math.PI);
  ctx.fill();
  // The value in the dial's opening, below its lowest and highest marks.
  runs(ctx, [
    { text: shown(v), px: r.h * 0.13, weight: 600, tabular: true },
    { text: s?.unit ?? '', px: r.h * 0.062, color: INK_SOFT, lead: r.h * 0.025 },
  ], cx, r.y + r.h * 0.84, { align: 'center', max: r.w * 0.9 });
  caps(ctx, wd.title, cx, r.y + r.h * 0.95, r.h * 0.052, { align: 'center', max: r.w * 0.88 });
}

function drawBar(ctx, r, wd, t) {
  const s = wd.series;
  const color = COLORS[s?.kind] ?? COLORS.other;
  const v = s ? valueAt(s, t) : null;
  const sc = wd.scale ??= scaleOf(s);
  const pad = r.w * 0.12;
  const top = r.y + r.h * 0.16;
  const bottom = r.y + r.h * 0.8;
  const bx = r.x + r.w * 0.52;
  const bw = r.w * 0.26;
  const y = (x) => bottom - ((Math.min(sc.hi, Math.max(sc.lo, x)) - sc.lo) / (sc.hi - sc.lo || 1)) * (bottom - top);
  caps(ctx, wd.title, r.x + r.w / 2, r.y + r.h * 0.085, r.w * 0.1, { align: 'center', max: r.w - pad });
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(bx, top, bw, bottom - top);
  if (v != null) {
    const z = y(Math.max(sc.lo, Math.min(0, sc.hi)));
    const yv = y(v);
    ctx.fillStyle = color;
    ctx.fillRect(bx, Math.min(z, yv), bw, Math.abs(z - yv));
  }
  font(ctx, r.w * 0.09, 500);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const x of sc.values) {
    ctx.fillStyle = INK_FAINT;
    ctx.fillText(formatNumber(x, sc.step), bx - r.w * 0.06, y(x));
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.fillRect(bx - r.w * 0.04, y(x) - 0.5, r.w * 0.04, Math.max(1, r.h * 0.004));
  }
  const peak = s ? peakAt(s, t) : null;
  if (peak != null) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(bx - r.w * 0.03, y(peak) - r.h * 0.004, bw + r.w * 0.06, Math.max(1.5, r.h * 0.008));
  }
  runs(ctx, [{ text: shown(v), px: r.w * 0.2, weight: 600, tabular: true }], r.x + r.w / 2, r.y + r.h * 0.9, { align: 'center', max: r.w * 0.92 });
  runs(ctx, [{ text: s?.unit ?? '', px: r.w * 0.09, color: INK_SOFT }], r.x + r.w / 2, r.y + r.h * 0.965, { align: 'center', max: r.w * 0.92 });
}

// ---------- graphs

/**
 * The points of a series between times a and b, thinned for drawing (about `max`): [time, value,
 * whether a line starts here]. The gaps are found in all the samples, before thinning: one
 * logged (or simulated) at longer steps after apogee has none, though its thinned points are far apart.
 */
export function pointsIn(s, a, b, max = 900, shift = 0) {
  const runs = [];
  let n = 0;
  let last = -Infinity;
  for (let i = 0; i < s.t.length; i++) {
    const x = s.t[i] + shift;
    if (x < a || x > b) continue;
    if (x - last > s.gap) runs.push([]);
    runs[runs.length - 1].push([x, s.v[i]]);
    last = x;
    n++;
  }
  return runs.flatMap((run) => thin(run, Math.max(2, Math.round(max * run.length / n))).map(([x, v], i) => [x, v, i === 0]));
}

/** The path of points, broken where the data has a gap. */
function trace(ctx, pts, sx, sy) {
  ctx.beginPath();
  for (const p of pts) {
    const [x, y] = [sx(p[0]), sy(p[1])];
    if (p[2]) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

/** A graph's layout and still parts in a box w × h: axes, grid, labels; the curves' points. */
function graphLayout(wd, w, h) {
  const m = { l: w * 0.13, r: w * 0.04, t: h * (wd.type === 'compare' ? 0.27 : 0.2), b: h * 0.16 };
  const [a, b] = wd.window;
  const lines = [wd.series && { s: wd.series, shift: 0 }, wd.pred && { s: wd.pred, shift: wd.shift ?? 0 }].filter(Boolean)
    .map((l) => ({ ...l, pts: pointsIn(l.s, a, b, 900, l.shift) }));
  let lo = Infinity;
  let hi = -Infinity;
  for (const l of lines) for (const p of l.pts) {
    lo = Math.min(lo, p[1]);
    hi = Math.max(hi, p[1]);
  }
  const Y = ticks(lo, hi, 4);
  const zero = wd.zero ?? a;
  const X = ticks(a - zero, b - zero, 5);
  const pw = w - m.l - m.r;
  const ph = h - m.t - m.b;
  const sx = (x) => m.l + ((x - a) / (b - a || 1)) * pw;
  const sy = (v) => m.t + ph - ((v - Y.lo) / (Y.hi - Y.lo || 1)) * ph;
  return { m, a, b, Y, X, zero, pw, ph, sx, sy, lines };
}

function stillGraph(ctx, L, w, h, wd, bold) {
  const { m, Y, X, zero, pw, ph, sx, sy, lines } = L;
  if (!bold) {
    ctx.lineWidth = Math.max(1, h * 0.004);
    font(ctx, h * 0.056, 500);
    ctx.fillStyle = INK_FAINT;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (const v of Y.values) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.beginPath();
      ctx.moveTo(m.l, sy(v));
      ctx.lineTo(m.l + pw, sy(v));
      ctx.stroke();
      ctx.fillText(formatNumber(v, Y.step), m.l - w * 0.012, sy(v));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const x of X.values) {
      const px = sx(x + zero);
      if (px < m.l - 1 || px > m.l + pw + 1) continue;
      ctx.fillText(`${formatNumber(x, X.step)}${x === X.values[X.values.length - 1] ? ' s' : ''}`, px, m.t + ph + h * 0.03);
    }
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(m.l, m.t - h * 0.02, pw, ph + h * 0.04);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  lines.forEach((l, i) => {
    const predicted = i === 1 || l.s.predicted && !wd.pred;
    ctx.strokeStyle = predicted ? PREDICTED : COLORS[l.s.kind] ?? COLORS.other;
    ctx.globalAlpha = bold ? 1 : predicted ? 0.9 : 0.32;
    ctx.lineWidth = h * (bold ? 0.016 : predicted ? 0.011 : 0.01);
    ctx.setLineDash(predicted ? [h * 0.035, h * 0.025] : []);
    if (bold && predicted) return; // a prediction is drawn whole, once
    trace(ctx, l.pts, sx, sy);
    ctx.stroke();
  });
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.restore();
}

/** An offscreen canvas for a widget's still parts (OffscreenCanvas where there is one). */
function surface(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function drawGraph(ctx, r, wd, t) {
  const compare = wd.type === 'compare';
  const s = wd.series;
  if (wd.window[1] - wd.window[0] <= 0 || (!s && !wd.pred)) {
    caps(ctx, wd.title, r.x + r.h * 0.07, r.y + r.h * 0.14, r.h * 0.06, { max: r.w - r.h * 0.14 });
    runs(ctx, [{ text: 'No data to show', px: r.h * 0.065, color: INK_FAINT }], r.x + r.h * 0.07, r.y + r.h * 0.3);
    return;
  }
  // The window: the whole flight shown (kept), or the last seconds (drawn each frame).
  const scroll = wd.windowMode === 'scroll';
  if (scroll) {
    const span = wd.scrollSpan ?? 10;
    const b = Math.max(t, wd.window[0] + span);
    wd = { ...wd, window: [b - span, b] };
  }
  const w = Math.max(1, Math.round(r.w));
  const h = Math.max(1, Math.round(r.h));
  const key = `${w}x${h}`;
  let L;
  if (scroll) L = graphLayout(wd, w, h);
  else {
    if (wd.cache?.key !== key) {
      L = graphLayout(wd, w, h);
      const faint = surface(w, h);
      const bold = surface(w, h);
      stillGraph(faint.getContext('2d'), L, w, h, wd, false);
      stillGraph(bold.getContext('2d'), L, w, h, wd, true);
      wd.cache = { key, L, faint, bold };
    }
    L = wd.cache.L;
  }
  const { m, sx, sy, ph, pw } = L;
  const cx = Math.min(m.l + pw, Math.max(m.l, sx(t)));
  ctx.save();
  ctx.translate(r.x, r.y);
  if (scroll) {
    const off = surface(w, h);
    stillGraph(off.getContext('2d'), L, w, h, wd, false);
    ctx.drawImage(off, 0, 0);
    ctx.beginPath();
    ctx.rect(0, 0, cx, h);
    ctx.clip();
    stillGraph(ctx, L, w, h, wd, true);
  } else {
    ctx.drawImage(wd.cache.faint, 0, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, cx, h);
    ctx.clip();
    ctx.drawImage(wd.cache.bold, 0, 0);
    ctx.restore();
  }
  ctx.restore();
  // The moment: a line and a dot on each curve.
  const inside = t >= L.a && t <= L.b;
  if (inside) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = Math.max(1, r.h * 0.006);
    ctx.beginPath();
    ctx.moveTo(r.x + cx, r.y + m.t);
    ctx.lineTo(r.x + cx, r.y + m.t + ph);
    ctx.stroke();
  }
  const vm = s ? valueAt(s, t) : null;
  const vp = wd.pred ? valueAt(wd.pred, t - (wd.shift ?? 0)) : null;
  for (const [v, c] of [[vp, PREDICTED], [vm, COLORS[s?.kind] ?? COLORS.other]]) {
    if (v == null || !inside) continue;
    ctx.fillStyle = c;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(1, r.h * 0.008);
    ctx.beginPath();
    ctx.arc(r.x + cx, r.y + Math.min(m.t + ph, Math.max(m.t, sy(v))), r.h * 0.022, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
  // Title and values.
  const unit = (s ?? wd.pred)?.unit ?? '';
  const pad = r.h * 0.06;
  if (!compare) {
    const vw = runs(ctx, [
      { text: shown(vm), px: r.h * 0.1, weight: 600, tabular: true },
      { text: unit, px: r.h * 0.058, color: INK_SOFT, lead: r.h * 0.02 },
    ], r.x + r.w - pad, r.y + r.h * 0.13, { align: 'right', max: r.w * 0.5 });
    caps(ctx, wd.title, r.x + pad, r.y + r.h * 0.125, r.h * 0.06, { max: r.w - vw - 3 * pad });
    return;
  }
  // Prediction vs reality: both values and how far apart.
  let dw = 0;
  if (vm != null && vp != null) {
    const d = vm - vp;
    // A percentage only away from zero (at liftoff, 1 m against 0.2 m is no news).
    const big = Math.max(Math.abs(wd.pred.range[0]), Math.abs(wd.pred.range[1]));
    const pct = Math.abs(vp) > 1e-9 && Math.abs(vp) >= 0.1 * big ? `${d >= 0 ? '+' : '−'}${Math.abs((d / vp) * 100).toFixed(0)}%` : '';
    dw = runs(ctx, [
      { text: `${d >= 0 ? '+' : '−'}${shown(Math.abs(d))}`, px: r.h * 0.072, weight: 600, tabular: true },
      { text: unit, px: r.h * 0.048, color: INK_SOFT, lead: r.h * 0.016 },
      { text: pct, px: r.h * 0.056, color: INK_SOFT, tabular: true, lead: r.h * 0.035 },
    ], r.x + r.w - pad, r.y + r.h * 0.1, { align: 'right', max: r.w * 0.45 });
  }
  caps(ctx, wd.title, r.x + pad, r.y + r.h * 0.095, r.h * 0.054, { max: r.w - dw - 3 * pad });
  const items = [
    [COLORS[s?.kind] ?? COLORS.other, 'Flight', vm, false],
    [PREDICTED, 'Predicted', vp, true],
  ];
  let x = r.x + pad;
  const y = r.y + r.h * 0.185;
  for (const [c, name, v, dashed] of items) {
    ctx.strokeStyle = c;
    ctx.lineWidth = r.h * 0.012;
    ctx.lineCap = 'butt';
    ctx.setLineDash(dashed ? [r.h * 0.022, r.h * 0.016] : []);
    ctx.beginPath();
    ctx.moveTo(x, y - r.h * 0.02);
    ctx.lineTo(x + r.h * 0.065, y - r.h * 0.02);
    ctx.stroke();
    ctx.setLineDash([]);
    x += r.h * 0.085;
    x += runs(ctx, [
      { text: name, px: r.h * 0.055, color: INK_SOFT },
      { text: shown(v), px: r.h * 0.064, weight: 600, tabular: true, lead: r.h * 0.022 },
      { text: unit, px: r.h * 0.046, color: INK_SOFT, lead: r.h * 0.012 },
    ], x, y) + r.h * 0.07;
  }
}

// ---------- the rocket's orientation

const ROCKET = (() => {
  // In the rocket's own frame: z along it to the nose; unit length.
  const R = 0.055;
  const N = 18;
  const GREY = [172, 172, 172]; // the nose and the fins, against the white body
  const faces = [];
  const ring = (z, r) => Array.from({ length: N }, (_, k) => {
    const a = (k / N) * 2 * Math.PI;
    return [r * Math.cos(a), r * Math.sin(a), z];
  });
  const body = [ring(-0.5, R), ring(0.2, R)];
  const nose = [ring(0.2, R), ring(0.32, R * 0.86), ring(0.42, R * 0.55), ring(0.48, R * 0.22)];
  for (let k = 0; k < N; k++) {
    const k2 = (k + 1) % N;
    const a = ((k + 0.5) / N) * 2 * Math.PI;
    faces.push({ pts: [body[0][k], body[0][k2], body[1][k2], body[1][k]], n: [Math.cos(a), Math.sin(a), 0], color: [250, 250, 250], cull: true });
    for (let j = 0; j < nose.length - 1; j++) {
      faces.push({ pts: [nose[j][k], nose[j][k2], nose[j + 1][k2], nose[j + 1][k]], n: [Math.cos(a), Math.sin(a), 0.35 + j * 0.35], color: GREY, cull: true });
    }
    faces.push({ pts: [nose[nose.length - 1][k], nose[nose.length - 1][k2], [0, 0, 0.5]], n: [Math.cos(a) * 0.4, Math.sin(a) * 0.4, 1], color: GREY, cull: true });
  }
  faces.push({ pts: body[0].slice().reverse(), n: [0, 0, -1], color: [105, 105, 105], cull: true });
  for (let f = 0; f < 4; f++) {
    const a = (f / 4) * 2 * Math.PI + Math.PI / 4;
    const d = [Math.cos(a), Math.sin(a)];
    const at = (r, z) => [d[0] * r, d[1] * r, z];
    faces.push({ pts: [at(R, -0.5), at(R, -0.27), at(R + 0.13, -0.43), at(R + 0.13, -0.53)], n: [-d[1], d[0], 0], color: GREY, cull: false });
  }
  // A band near the nose, to see it spin.
  faces.push({ pts: [[R * 1.01, -0.03, 0.05], [R * 1.01, 0.03, 0.05], [R * 1.01, 0.03, 0.17], [R * 1.01, -0.03, 0.17]], n: [1, 0, 0], color: [48, 48, 48], cull: true });
  return faces;
})();

/** The rocket at orientation q, seen from the side a little from above, centred at (cx, cy). */
export function drawRocket(ctx, cx, cy, scale, q) {
  const e = 18 * DEG;
  const fwd = [0, Math.cos(e), -Math.sin(e)];
  const up = [0, Math.sin(e), Math.cos(e)];
  const light = (() => {
    const l = [-0.45, -0.7, 0.55];
    const n = Math.hypot(...l);
    return l.map((x) => x / n);
  })();
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const project = (p) => [cx + scale * p[0], cy - scale * dot(p, up)];
  // The ground below, for depth.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = Math.max(1, scale * 0.006);
  ctx.beginPath();
  ctx.ellipse(cx, cy + scale * 0.62 * Math.cos(e), scale * 0.32, scale * 0.32 * Math.sin(e), 0, 0, 2 * Math.PI);
  ctx.stroke();
  // Straight up, for reference.
  ctx.setLineDash([scale * 0.03, scale * 0.03]);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.beginPath();
  ctx.moveTo(cx, cy + scale * 0.62 * Math.cos(e));
  ctx.lineTo(cx, cy - scale * 0.62);
  ctx.stroke();
  ctx.setLineDash([]);
  const drawn = [];
  for (const f of ROCKET) {
    const n = qRotate(q, f.n);
    if (f.cull && dot(n, fwd) > 0.02) continue;
    const pts = f.pts.map((p) => qRotate(q, p));
    const depth = pts.reduce((a, p) => a + dot(p, fwd), 0) / pts.length;
    const nn = Math.hypot(...n) || 1;
    const lit = f.cull ? Math.max(0, dot(n, light) / nn) : Math.abs(dot(n, light) / nn);
    drawn.push({ pts, depth, shade: 0.58 + 0.42 * lit, color: f.color });
  }
  drawn.sort((a, b) => b.depth - a.depth);
  ctx.lineJoin = 'round';
  for (const d of drawn) {
    ctx.beginPath();
    d.pts.forEach((p, i) => {
      const [x, y] = project(p);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.closePath();
    const [r, g, b] = d.color.map((c) => Math.round(c * d.shade));
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = Math.max(0.5, scale * 0.002);
    ctx.fill();
    ctx.stroke();
  }
}

function drawAttitude(ctx, r, wd, t) {
  const pad = r.w * 0.07;
  caps(ctx, wd.title, r.x + pad, r.y + r.w * 0.12, r.w * 0.068, { max: r.w - 2 * pad });
  const q = wd.track ? orientationAt(wd.track, t) : null;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h * 0.43;
  if (!q) {
    runs(ctx, [{ text: wd.track ? 'No data now' : 'Choose its data', px: r.w * 0.07, color: INK_FAINT }], cx, cy, { align: 'center', max: r.w * 0.9 });
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y + r.w * 0.16, r.w, r.h - r.w * 0.16);
  ctx.clip();
  drawRocket(ctx, cx, cy, Math.min(r.w * 0.9, r.h * 0.54), q); // its ground ring clear of the text below
  ctx.restore();
  const { tilt } = tiltOf(q);
  runs(ctx, [
    { text: 'Tilt', px: r.w * 0.058, weight: 600, color: INK_SOFT, caps: true },
    { text: `${noNegZero(tilt.toFixed(tilt < 10 ? 1 : 0))}°`, px: r.w * 0.12, weight: 600, tabular: true, lead: r.w * 0.035 },
  ], cx, r.y + r.h * 0.885, { align: 'center', max: r.w * 0.9 });
  const spin = spinAt(wd.track, t);
  if (spin != null) {
    // Rounded first, so a tiny negative rate does not read as "-0".
    const a = Math.abs(spin);
    const text = a >= 360 ? `${noNegZero((spin / 360).toFixed(1))} rev/s` : `${noNegZero(spin.toFixed(0))}°/s`;
    runs(ctx, [
      { text: 'Spin', px: r.w * 0.048, weight: 600, color: INK_FAINT, caps: true },
      { text, px: r.w * 0.066, color: INK_SOFT, tabular: true, lead: r.w * 0.025 },
    ], cx, r.y + r.h * 0.955, { align: 'center', max: r.w * 0.9 });
  }
}

// ---------- the flight clock

function drawClock(ctx, r, wd, t, scene) {
  const T = scene.liftoff == null ? null : t - scene.liftoff;
  const pad = r.h * 0.18;
  // "T+" quieter than the time, whose digits keep their places as it counts.
  const [, sign, time] = /^(T\S)\s+(.*)$/.exec(missionClock(T)) ?? [null, 'T', '–'];
  runs(ctx, [
    { text: sign, px: r.h * 0.26, color: INK_SOFT },
    { text: time, px: r.h * 0.38, weight: 600, tabular: true, lead: r.h * 0.07 },
  ], r.x + pad, r.y + r.h * 0.53, { max: r.w - 2 * pad });
  // The latest event, for a few seconds.
  let ev = null;
  for (const e of scene.events ?? []) if (t >= e.t && t - e.t < 3) ev = e;
  const text = ev ? ev.label : scene.phase?.(t) ?? '';
  if (text) caps(ctx, text, r.x + pad, r.y + r.h * 0.83, r.h * 0.15, { color: ev ? INK : INK_FAINT, max: r.w - 2 * pad });
}

const DRAW = { readout: drawReadout, gauge: drawGauge, bar: drawBar, graph: drawGraph, compare: drawGraph, attitude: drawAttitude, clock: drawClock };

/**
 * Draws the scene's widgets over a frame W × H for video time `videoTime`. `scene`: { clock
 * (flight.js clockOf), liftoff (on the timeline, or null), events: [{ t, label }], widgets:
 * [{ id, type, x, y, size, title, series, pred, shift, window, track }] }. `selected`: the id of
 * the widget to outline (the editor's).
 */
export function drawOverlay(ctx, W, H, videoTime, scene, { selected = null } = {}) {
  const t = scene.clock.toFlight(videoTime);
  for (const wd of scene.widgets) {
    const draw = DRAW[wd.type];
    if (!draw) continue;
    const r = widgetRect(wd, W, H);
    ctx.save();
    panel(ctx, r);
    try {
      draw(ctx, r, wd, t, scene);
    } catch (e) {
      // A widget that cannot be drawn leaves the others be.
      if (typeof console !== 'undefined') console.warn('widget', wd.type, e);
    }
    ctx.restore();
    if (wd.id === selected) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#60a5fa';
      ctx.strokeRect(r.x - 3, r.y - 3, r.w + 6, r.h + 6);
      ctx.restore();
    }
  }
}
