// Flight video: the logbook's flight data drawn over one of its videos, in time with it, and an
// MP4 of it made in the browser. Opened from a video in the logbook (logbook.js), full screen:
//   - the video with the gauges and graphs on top (logbook/overlay.js), dragged into place;
//   - Sync: liftoff in the data (found in it, logbook/flight.js) and in the video (stepped to by
//     frame, or heard: the motor's roar in the video's sound), a strip of the sound and the data
//     side by side to check and drag, and the video's speed (slow motion) or a second moment;
//   - Gauges and graphs: numbers, gauges, bars, graphs, prediction vs reality (the flight against
//     OpenRocket's simulation or the Launch Planner's prediction), the rocket's orientation (from
//     gyro rates or angles) and a flight clock with the flight's events;
//   - Export: the part of the video and its size; the MP4 (logbook/video-export.js, Mediabunny),
//     downloaded or added to the logbook.
// The settings are kept with the video in the logbook (logbooks.js cleanFlight).
import './flight-video.css';
import { h, icon, toast, confirmDialog } from '../common.js';
import { formatNumber } from './data.js';
import {
  EVENT_NAMES, SPEED_OF_SOUND, angleTrack, bestPrediction, clockOf, clockText, flightEvents, guessAngles, guessGyro, gyroTrack, kindOf, makeSeries,
  missionClock, parseClock, seriesOf, soundStarts, tiltOf, orientationAt, valueAt,
} from './flight.js';
import { COLORS, FONT_NAME, WIDGETS, drawOverlay, resetTextCache, shown, suggestWidgets, widgetRect } from './overlay.js';
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';

const blobs = new Map(); // media id -> the video's file, while the page is open
const MAX_LOGBOOK_VIDEO = 100e6;
const SPEEDS = [[1, 'Normal speed'], [0.5, 'Slow motion ×2 (e.g. 60 fps played at 30)'], [0.25, 'Slow motion ×4 (120 fps at 30)'], [0.125, 'Slow motion ×8 (240 fps at 30)'], ['two', 'Set by a second moment']];
const SIZES = [[3840, '4K (3840 px)'], [1920, 'Full HD (1920 px)'], [1280, 'HD (1280 px)'], [854, 'Small (854 px)']];
const newId = () => Math.random().toString(36).slice(2, 10);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** The settings with everything filled in (as logbooks.js cleanFlight keeps them). */
function withDefaults(f, units) {
  return {
    v: 1,
    ref: f?.ref ?? null,
    sync: { video: f?.sync?.video ?? null, flight: f?.sync?.flight ?? null, speed: f?.sync?.speed ?? 1, second: f?.sync?.second ?? null },
    distance: f?.distance ?? 0,
    align: f?.align !== false,
    units: f?.units ?? units ?? 'metric',
    gyro: { ...(f?.gyro ?? {}) },
    angles: { ...(f?.angles ?? {}) },
    widgets: (f?.widgets ?? []).map((w) => ({ ...w })),
    trim: { start: f?.trim?.start ?? null, end: f?.trim?.end ?? null },
    size: f?.size ?? 1920,
  };
}

// The overlay's typeface (Inter, OFL-1.1), loaded once: the preview is drawn again when it is in,
// and an MP4 waits for it. Without it (offline, blocked) the system's font is used.
let fontLoad = null;
function overlayFont() {
  fontLoad ??= (async () => {
    try {
      const face = new FontFace(FONT_NAME, `url(${interUrl}) format('woff2')`, { weight: '100 900', display: 'block' });
      document.fonts.add(await face.load());
      resetTextCache();
      return true;
    } catch {
      return false;
    }
  })();
  return fontLoad;
}

async function download(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The video could not be downloaded (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !total) return res.blob();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(got / total);
  }
  return new Blob(chunks, { type: res.headers.get('content-type') || 'video/mp4' });
}

/**
 * Opens the flight video of `media` (a video in `book`). `opts`: { units, canEdit, urlOf(media),
 * save(settings) (keeps them with the video), addVideo(file) (adds a video to the logbook),
 * addOpenRocket() (brings in an OpenRocket simulation) }.
 */
export async function openFlightVideo(book, media, opts) {
  const edit = opts.canEdit;
  const font = overlayFont();
  const S = withDefaults(media.flight, opts.units);
  const fresh = !media.flight;
  const st = {
    blob: null, url: null, info: null, fps: 30, duration: 0, shownTime: 0,
    prep: null, scene: null, selected: null, tab: 'sync', sound: null, soundPick: -1, exporting: null, result: null,
    closed: false,
  };

  // ---------- the frame of the editor
  const getBook = opts.getBook ?? (() => book);
  const video = h('video', { playsinline: true, preload: 'auto' });
  const overlay = h('canvas', { class: 'fv-overlay', 'aria-label': 'Gauges and graphs over the video' });
  const message = h('div', { class: 'fv-message' }, 'Downloading the video…');
  const bar = h('div', { class: 'fv-progress' }, h('i'));
  const stage = h('div', { class: 'fv-stage' }, video, overlay, h('div', { class: 'fv-cover' }, message, bar));
  const play = h('button', { class: 'icon', title: 'Play (space)', 'aria-label': 'Play' }, '▶');
  const back = h('button', { class: 'icon', title: 'One frame back (←)', 'aria-label': 'One frame back' }, '⏮');
  const fwd = h('button', { class: 'icon', title: 'One frame on (→)', 'aria-label': 'One frame on' }, '⏭');
  const seek = h('input', { type: 'range', min: 0, max: 1, step: 0.001, value: 0, class: 'fv-seek', 'aria-label': 'Position in the video' });
  const timeText = h('span', { class: 'fv-time mono' }, '0:00.00');
  const tText = h('span', { class: 'fv-t mono' }, '');
  const transport = h('div', { class: 'fv-transport' }, back, play, fwd, seek, timeText, tText);
  const strip = h('canvas', { class: 'fv-strip', 'aria-label': 'The video\'s sound and the flight data, side by side' });
  const stripCursor = h('i', { class: 'fv-strip-cursor' });
  const stripHint = h('div', { class: 'fv-strip-hint hint' });
  const side = h('aside', { class: 'fv-side' });
  const saveState = h('span', { class: 'hint fv-save' }, edit ? '' : 'View only: changes are not kept');
  const close = h('button', {}, icon('x'), 'Close');
  const tabs = h('div', { class: 'fv-tabs', role: 'tablist' });
  const dialog = h('dialog', { class: 'fv-dialog' },
    h('header', { class: 'fv-head' }, h('b', {}, 'Flight video'), h('span', { class: 'fv-name', title: media.name }, media.caption || media.name), h('span', { class: 'spacer' }), saveState, close),
    h('div', { class: 'fv-body' },
      h('div', { class: 'fv-left' }, stage, transport, h('div', { class: 'fv-strip-wrap' }, h('div', { class: 'fv-strip-box' }, strip, stripCursor), stripHint)),
      h('div', { class: 'fv-right' }, tabs, side)));
  document.body.append(dialog);
  dialog.showModal();

  // ---------- keeping the settings
  let saveTimer = null;
  const saveNow = async () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!edit) return;
    saveState.textContent = 'Saving…';
    try {
      await opts.save(JSON.parse(JSON.stringify(S)));
      saveState.textContent = 'Saved';
    } catch (e) {
      saveState.textContent = `Not saved: ${e.message}`;
    }
  };
  const changed = ({ data = false } = {}) => {
    if (data) st.prep = null;
    rebuild();
    if (edit) {
      saveState.textContent = 'Editing…';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, 900);
    }
  };
  const shut = async () => {
    if (st.exporting && !(await confirmDialog('Stop making the video?', 'The MP4 being made will be lost.', 'Stop', true))) return;
    st.exporting?.abort();
    if (saveTimer) await saveNow();
    st.closed = true;
    video.pause();
    dialog.close();
  };
  close.onclick = shut;
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    shut();
  });
  dialog.addEventListener('close', () => {
    st.closed = true;
    video.removeAttribute('src');
    video.load();
    if (st.url) URL.revokeObjectURL(st.url);
    if (st.result?.url) URL.revokeObjectURL(st.result.url);
    resize.disconnect();
    dialog.remove();
  });

  // ---------- the data, prepared for the video
  /** Data sets, series, flight events, orientation tracks and the video's clock, for the settings. */
  function prepare() {
    const datasets = getBook().datasets ?? [];
    const events = new Map(datasets.map((ds) => [ds.id, flightEvents(ds)]));
    const isMeasured = (ds) => ds.source !== 'openrocket' && ds.source !== 'planner';
    let ref = datasets.find((d) => d.id === S.ref);
    if (!ref) {
      ref = datasets.find((d) => isMeasured(d) && events.get(d.id).liftoff) ?? datasets.find(isMeasured) ?? datasets[0] ?? null;
      S.ref = ref?.id ?? null;
    }
    const found = ref ? events.get(ref.id).liftoff : null;
    const refLift = ref ? (S.sync.flight ?? found?.t ?? null) : null;
    // Every data set lined up at liftoff with the one the video is synced to.
    const shifts = new Map();
    const shifted = datasets.map((ds) => {
      const L = events.get(ds.id).liftoff?.t;
      const shift = S.align && ref && ds.id !== ref.id && refLift != null && L != null ? refLift - L : 0;
      shifts.set(ds.id, shift);
      return shift ? { ...ds, offset: (Number(ds.offset) || 0) + shift } : ds;
    });
    const series = seriesOf(shifted, S.units);
    // The rocket's orientation, from gyros or angles.
    const tracks = new Map();
    for (const ds of shifted) {
      const L = ds.id === ref?.id ? refLift : events.get(ds.id).liftoff ? events.get(ds.id).liftoff.t + shifts.get(ds.id) : null;
      const g = S.gyro[ds.id] ?? guessGyro(ds);
      let track = null;
      let mode = null;
      if (g) {
        track = gyroTrack(ds, g, L);
        mode = 'gyro';
      }
      if (!track) {
        const a = S.angles[ds.id] ?? guessAngles(ds);
        if (a) {
          track = angleTrack(ds, a);
          mode = 'angles';
        }
      }
      if (!track) continue;
      const predicted = ds.source === 'openrocket' || ds.source === 'planner';
      tracks.set(ds.id, { ds: ds.id, name: ds.name, mode, track, predicted, gyro: mode === 'gyro' ? g : null });
      if (mode === 'gyro') {
        // Tilt and spin worked out from the gyros, to graph and to set against OpenRocket's.
        const tilt = Float64Array.from({ length: track.t.length }, (_, i) => tiltOf(Array.from(track.q.subarray(i * 4, i * 4 + 4))).tilt);
        const base = { ds: ds.id, col: -1, kind: 'angle', unit: '°', predicted, derived: true };
        series.push(makeSeries({ ...base, key: `${ds.id}:gyro-tilt`, name: 'Tilt from vertical (gyro)', label: `${ds.name} · Tilt from vertical (from the gyros)` }, track.t, tilt));
        if (g.cols[g.roll] >= 0) {
          series.push(makeSeries({ ...base, key: `${ds.id}:gyro-spin`, kind: 'rate', unit: 'deg/s', name: 'Spin (gyro)', label: `${ds.name} · Spin about its length (from the gyros)` }, track.t, Float64Array.from(track.spin)));
        }
      }
    }
    const byKey = new Map(series.map((s) => [s.key, s]));
    // The flight's events, from the data the video is synced to.
    const ev = ref ? { ...events.get(ref.id) } : {};
    if (ref && S.sync.flight != null) ev.liftoff = { t: S.sync.flight, by: 'you', onPad: true };
    const altUnit = S.units === 'imperial' ? 'ft' : 'm';
    const list = Object.entries(EVENT_NAMES).flatMap(([k, name]) => {
      const e = ev[k];
      if (!e) return [];
      const value = k === 'apogee' && e.value != null ? ` · ${shown(S.units === 'imperial' ? e.value / 0.3048 : e.value)} ${altUnit}` : '';
      return [{ key: k, t: e.t, label: `${name}${value}` }];
    });
    st.prep = { datasets, events, ref, found, refLift, shifts, series, byKey, tracks, ev, list };
    return st.prep;
  }

  /** The video's clock from the settings: { toFlight, toVideo, speed, synced }. */
  function clock(p) {
    const second = S.sync.second;
    const secondFlight = second ? (second.flight ?? p.ev?.[second.event]?.t ?? null) : null;
    const c = clockOf({
      video: S.sync.video ?? 0,
      flight: p.refLift ?? 0,
      speed: Number(S.sync.speed) > 0 ? Number(S.sync.speed) : 1,
      second: second && second.video != null && secondFlight != null ? { video: second.video, flight: secondFlight } : null,
    });
    return { ...c, synced: S.sync.video != null };
  }

  const titleOf = (w, s, p) => {
    if (w.title) return w.title;
    if (w.type === 'attitude') return 'Orientation';
    if (w.type === 'compare') return s ? `${s.name} vs prediction` : 'Prediction vs reality';
    return s?.name ?? WIDGETS[w.type].name;
  };

  /** What the widgets draw (overlay.js drawOverlay's scene), for a preview or an export. */
  function buildScene() {
    const p = st.prep ?? prepare();
    const c = clock(p);
    const start = S.trim.start ?? 0;
    const end = S.trim.end ?? (st.duration || 0);
    const covered = [c.toFlight(start), c.toFlight(end || start + 1)];
    const widgets = S.widgets.map((w) => {
      const s = p.byKey.get(w.series) ?? null;
      const pred = w.type === 'compare' ? p.byKey.get(w.pred) ?? null : null;
      const out = { ...w, title: titleOf(w, s, pred), series: s, pred, shift: 0, zero: p.refLift ?? (c.synced ? c.toFlight(S.sync.video) : null) };
      if (w.type === 'graph' || w.type === 'compare') {
        const spans = [s, pred].filter(Boolean).map((x) => x.span);
        const data = spans.length ? [Math.min(...spans.map((x) => x[0])), Math.max(...spans.map((x) => x[1]))] : [0, 1];
        let win = w.window === 'all' ? data : [Math.max(data[0], covered[0]), Math.min(data[1], covered[1])];
        if (!(win[1] - win[0] > 0.05)) win = data;
        out.window = win;
        out.windowMode = w.window;
      }
      if (w.type === 'attitude') {
        const tr = p.tracks.get(w.src) ?? (w.src ? null : [...p.tracks.values()][0]);
        out.track = tr?.track ?? null;
      }
      return out;
    });
    return {
      clock: c,
      liftoff: p.refLift ?? (c.synced ? c.toFlight(S.sync.video) : null),
      events: p.list,
      widgets,
    };
  }

  // ---------- the preview
  const resize = new ResizeObserver(() => layout());
  resize.observe(stage);
  function layout() {
    const vw = st.info?.width || video.videoWidth || 16;
    const vh = st.info?.height || video.videoHeight || 9;
    const r = stage.getBoundingClientRect();
    const s = Math.min(r.width / vw, r.height / vh) || 1;
    const w = vw * s;
    const hh = vh * s;
    Object.assign(overlay.style, { left: `${(r.width - w) / 2}px`, top: `${(r.height - hh) / 2}px`, width: `${w}px`, height: `${hh}px` });
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    overlay.width = Math.max(1, Math.round(w * dpr));
    overlay.height = Math.max(1, Math.round(hh * dpr));
    for (const wd of st.scene?.widgets ?? []) wd.cache = null;
    draw();
    drawStrip();
  }
  const now = () => (video.paused ? video.currentTime : st.shownTime || video.currentTime);
  function draw(time = now()) {
    if (!st.scene) return;
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    drawOverlay(ctx, overlay.width, overlay.height, time, st.scene, { selected: st.tab === 'widgets' ? st.selected : null });
    timeText.textContent = `${clockText(time)} / ${clockText(st.duration)}`;
    const T = st.scene.liftoff == null ? null : st.scene.clock.toFlight(time) - st.scene.liftoff;
    tText.textContent = st.scene.clock.synced ? missionClock(T) : 'Not synced yet';
    tText.classList.toggle('warn', !st.scene.clock.synced);
    if (document.activeElement !== seek) seek.value = st.duration ? String(time / st.duration) : '0';
    drawStripCursor(time);
  }
  function rebuild() {
    st.scene = buildScene();
    draw();
    drawStrip();
  }
  // The graphs' kept still parts were drawn in the system's font until the overlay's came.
  font.then((ok) => {
    if (ok && !st.closed && st.scene) rebuild();
  });
  // Each frame as it is shown, at its own time (requestVideoFrameCallback), else as it plays.
  const onFrame = (_, meta) => {
    if (st.closed) return;
    st.shownTime = meta.mediaTime;
    draw(meta.mediaTime);
    video.requestVideoFrameCallback(onFrame);
  };
  const loop = () => {
    if (st.closed || video.paused) return;
    draw(video.currentTime);
    requestAnimationFrame(loop);
  };
  video.addEventListener('play', () => {
    play.textContent = '❚❚';
    play.setAttribute('aria-label', 'Pause');
    if (!('requestVideoFrameCallback' in video)) requestAnimationFrame(loop);
  });
  video.addEventListener('pause', () => {
    play.textContent = '▶';
    play.setAttribute('aria-label', 'Play');
    draw();
  });
  video.addEventListener('seeked', () => {
    if (!('requestVideoFrameCallback' in video)) draw(video.currentTime);
  });
  play.onclick = () => (video.paused ? video.play() : video.pause());
  const frame = () => 1 / (st.fps || 30);
  const goTo = (t) => {
    video.pause();
    const v = clamp(t, 0, Math.max(0, st.duration - frame() / 2));
    st.shownTime = v;
    video.currentTime = v;
    draw(v);
  };
  /** One frame back or on: to the middle of the next frame, so that it is the one shown. */
  const step = (n) => {
    const f = frame();
    const k = Math.floor(now() / f + 1e-3);
    goTo((k + n + 0.5) * f);
  };
  back.onclick = () => step(-1);
  fwd.onclick = () => step(1);
  seek.oninput = () => goTo(Number(seek.value) * st.duration);
  dialog.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if ((tag === 'INPUT' && e.target !== seek) || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (tag === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
    if (e.key === ' ') {
      e.preventDefault();
      play.click();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      if (e.shiftKey) goTo(now() + dir);
      else step(dir);
    }
  });

  // Widgets: picked and dragged on the video.
  let drag = null;
  const hit = (e) => {
    const r = overlay.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * overlay.width;
    const y = ((e.clientY - r.top) / r.height) * overlay.height;
    for (let i = S.widgets.length - 1; i >= 0; i--) {
      const b = widgetRect(S.widgets[i], overlay.width, overlay.height);
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return { w: S.widgets[i], x, y, b };
    }
    return null;
  };
  overlay.addEventListener('pointerdown', (e) => {
    const found = hit(e);
    if (!found) {
      if (st.selected) {
        st.selected = null;
        renderSide();
        draw();
      }
      return;
    }
    e.preventDefault();
    overlay.setPointerCapture(e.pointerId);
    st.selected = found.w.id;
    if (st.tab !== 'widgets') st.tab = 'widgets';
    renderSide();
    drag = { id: found.w.id, dx: found.x - found.b.x, dy: found.y - found.b.y, moved: false };
    draw();
  });
  overlay.addEventListener('pointermove', (e) => {
    if (!drag) {
      overlay.style.cursor = hit(e) ? 'move' : '';
      return;
    }
    const r = overlay.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * overlay.width - drag.dx;
    const y = ((e.clientY - r.top) / r.height) * overlay.height - drag.dy;
    const w = S.widgets.find((x2) => x2.id === drag.id);
    const sw = st.scene.widgets.find((x2) => x2.id === drag.id);
    if (!w || !sw) return;
    const b = widgetRect(w, overlay.width, overlay.height);
    w.x = sw.x = clamp(x, 0, overlay.width - b.w) / overlay.width;
    w.y = sw.y = clamp(y, 0, overlay.height - b.h) / overlay.height;
    drag.moved = true;
    draw();
  });
  const drop = () => {
    if (drag?.moved) changed();
    drag = null;
  };
  overlay.addEventListener('pointerup', drop);
  overlay.addEventListener('pointercancel', drop);

  // ---------- the strip: the sound and the data, side by side
  let stripView = null; // [from, to] in video seconds
  function stripRange() {
    if (stripView) return stripView;
    if (S.sync.video != null) return [S.sync.video - 4, S.sync.video + 6];
    return [0, st.duration || 1];
  }
  function drawStrip() {
    const r = strip.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    strip.width = Math.max(1, Math.round(r.width * dpr));
    strip.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = strip.getContext('2d');
    const W = strip.width;
    const H = strip.height;
    ctx.clearRect(0, 0, W, H);
    const [a, b] = stripRange();
    const x = (t) => ((t - a) / (b - a)) * W;
    // Seconds.
    ctx.fillStyle = 'rgba(128, 128, 128, 0.25)';
    const stepS = b - a > 60 ? 10 : b - a > 20 ? 5 : 1;
    ctx.font = `${10 * dpr}px system-ui, sans-serif`;
    for (let s = Math.ceil(a / stepS) * stepS; s <= b; s += stepS) {
      ctx.fillStyle = 'rgba(128, 128, 128, 0.25)';
      ctx.fillRect(x(s), 0, 1, H);
      ctx.fillStyle = 'rgba(203, 213, 225, 0.7)';
      ctx.fillText(clockText(s).replace(/\.\d+$/, ''), x(s) + 3 * dpr, H - 4 * dpr);
    }
    // The sound, as loudness (dB, the quietest 10% to the loudest).
    if (st.sound) {
      const { env, bin } = st.sound;
      const db = (v) => 20 * Math.log10(v + 1e-6);
      const lo = st.sound.lo;
      const hi = st.sound.hi;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let px = 0; px < W; px += 1) {
        const t0 = a + (px / W) * (b - a);
        const t1 = a + ((px + 1) / W) * (b - a);
        let m = 0;
        for (let i = Math.max(0, Math.floor(t0 / bin)); i <= Math.min(env.length - 1, Math.floor(t1 / bin)); i++) m = Math.max(m, env[i]);
        const y = H - clamp((db(m) - lo) / (hi - lo || 1), 0, 1) * H * 0.9;
        ctx.lineTo(px, y);
      }
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fill();
    }
    // The data the video is synced to, on the video's clock.
    const p = st.prep;
    const c = st.scene?.clock;
    if (p?.ref && c) {
      const col = ['acceleration', 'velocity', 'altitude'].map((k) => p.series.find((s) => s.ds === p.ref.id && s.kind === k && !s.derived)).find(Boolean);
      if (col) {
        ctx.strokeStyle = COLORS[col.kind];
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath();
        let first = true;
        const [lo, hi] = col.range;
        for (let px = 0; px < W; px += 2) {
          const v = valueAt(col, c.toFlight(a + (px / W) * (b - a)));
          if (v == null) {
            first = true;
            continue;
          }
          const y = H - 4 * dpr - clamp((v - lo) / (hi - lo || 1), 0, 1) * (H - 8 * dpr);
          if (first) ctx.moveTo(px, y);
          else ctx.lineTo(px, y);
          first = false;
        }
        ctx.stroke();
      }
      // The flight's events, where the data puts them in the video.
      ctx.font = `600 ${10 * dpr}px system-ui, sans-serif`;
      for (const e of p.list) {
        const v = c.toVideo(e.t);
        if (v < a || v > b) continue;
        ctx.fillStyle = e.key === 'liftoff' ? '#16a34a' : 'rgba(217, 119, 6, 0.9)';
        ctx.fillRect(x(v) - dpr, 0, 2 * dpr, H);
        ctx.fillText(EVENT_NAMES[e.key], x(v) + 3 * dpr, 11 * dpr);
      }
    }
    drawStripCursor(now());
  }
  function drawStripCursor(time) {
    const [a, b] = stripRange();
    const f = (time - a) / (b - a);
    stripCursor.hidden = !(f >= 0 && f <= 1);
    stripCursor.style.left = `${f * 100}%`;
  }
  {
    // Click: go there. Drag: move the data against the video (shifts liftoff in the video).
    let sdrag = null;
    strip.addEventListener('pointerdown', (e) => {
      strip.setPointerCapture(e.pointerId);
      sdrag = { x: e.clientX, video: S.sync.video, moved: false };
    });
    strip.addEventListener('pointermove', (e) => {
      if (!sdrag) return;
      const r = strip.getBoundingClientRect();
      const [a, b] = stripRange();
      const dt = ((e.clientX - sdrag.x) / r.width) * (b - a);
      if (Math.abs(e.clientX - sdrag.x) < 3 && !sdrag.moved) return;
      if (sdrag.video == null || !st.prep?.ref) return;
      sdrag.moved = true;
      stripView ??= stripRange();
      S.sync.video = clamp(sdrag.video + dt, 0, st.duration);
      st.soundPick = -1;
      rebuild();
      renderSide();
    });
    strip.addEventListener('pointerup', (e) => {
      if (sdrag && !sdrag.moved) {
        const r = strip.getBoundingClientRect();
        const [a, b] = stripRange();
        goTo(a + ((e.clientX - r.left) / r.width) * (b - a));
      } else if (sdrag?.moved) {
        stripView = null;
        changed();
      }
      sdrag = null;
    });
  }
  const setStripHint = () => {
    stripHint.textContent = st.prep?.ref
      ? `${st.sound ? 'Grey: the video\'s sound. ' : ''}Coloured: ${st.prep.ref.name}'s data where the sync puts it; green: liftoff. Drag it to line it up, or click to go there.`
      : 'Grey: the video\'s sound. Click to go there.';
  };

  // ---------- the side panel
  const TABS = [['sync', 'Sync'], ['widgets', 'Gauges and graphs'], ['export', 'Export']];
  function renderTabs() {
    tabs.replaceChildren(...TABS.map(([k, label]) => {
      const b = h('button', { role: 'tab', class: st.tab === k ? 'on' : '', 'aria-selected': String(st.tab === k) }, label);
      b.onclick = () => {
        st.tab = k;
        renderSide();
        draw();
      };
      return b;
    }));
  }
  function renderSide() {
    renderTabs();
    setStripHint();
    if (!st.info) return side.replaceChildren(h('p', { class: 'hint' }, 'Opening the video…'));
    side.replaceChildren(...(st.tab === 'sync' ? syncPanel() : st.tab === 'widgets' ? widgetsPanel() : exportPanel()));
  }

  const field = (label, ...el) => h('label', { class: 'fv-field' }, h('span', {}, label), ...el);
  const timeInput = (value, onSet, label) => {
    const input = h('input', { class: 'mono fv-timein', value: value == null ? '' : clockText(value), placeholder: 'm:ss.00', 'aria-label': label });
    input.onchange = () => {
      const v = parseClock(input.value);
      if (input.value.trim() && v == null) {
        toast('Enter a time like 0:12.40 or 12.4');
        input.value = value == null ? '' : clockText(value);
        return;
      }
      onSet(v);
    };
    return input;
  };

  function syncPanel() {
    const p = st.prep ?? prepare();
    const out = [];
    // 1. Liftoff in the data.
    const data = h('section', { class: 'fv-sec' }, h('h4', {}, '1. Liftoff in the data'));
    if (!p.datasets.length) {
      data.append(h('p', { class: 'hint' }, 'This logbook has no flight data yet. Add your altimeter\'s data (Flight data, on the logbook\'s page) to show it on the video. Without it, the video can still have a flight clock from the liftoff you mark below.'));
    } else {
      const sel = h('select', { 'aria-label': 'Data the video is synced to' }, p.datasets.map((ds) => h('option', { value: ds.id, selected: ds.id === p.ref?.id }, `${ds.name}${ds.source === 'openrocket' || ds.source === 'planner' ? ' (prediction)' : ''}`)));
      sel.onchange = () => {
        S.ref = sel.value;
        S.sync.flight = null;
        changed({ data: true });
        renderSide();
      };
      data.append(field('Synced to', sel));
      const how = { acceleration: 'where the acceleration rises', velocity: 'where the velocity rises', altitude: 'where the altitude starts to climb', start: 'the start of the simulation' };
      const auto = p.found;
      data.append(h('p', { class: auto ? 'hint' : 'hint warn' }, auto
        ? `Found at ${formatNumber(auto.t, 0.001)} s, ${how[auto.by] ?? ''}${auto.onPad ? '' : ' (the data starts in flight, so liftoff is before it)'}.`
        : 'No liftoff found in this data: enter the time it lifts off in the data.'));
      const lift = h('input', { type: 'number', step: '0.001', value: p.refLift == null ? '' : String(Math.round(p.refLift * 1000) / 1000), class: 'mono', 'aria-label': 'Liftoff in the data (s)' });
      lift.onchange = () => {
        S.sync.flight = lift.value === '' ? null : Number(lift.value);
        changed({ data: true });
        renderSide();
      };
      const reset = h('button', { class: 'ghost', disabled: S.sync.flight == null || !auto }, 'Use the one found');
      reset.onclick = () => {
        S.sync.flight = null;
        changed({ data: true });
        renderSide();
      };
      data.append(field('Liftoff in the data (s)', h('div', { class: 'row' }, lift, reset)));
      const align = h('input', { type: 'checkbox', checked: S.align });
      align.onchange = () => {
        S.align = align.checked;
        changed({ data: true });
        renderSide();
      };
      const others = p.datasets.filter((d) => d.id !== p.ref?.id);
      if (others.length) {
        data.append(h('label', { class: 'check' }, align, 'Line up the other data sets at liftoff too'));
        const moved = others.filter((d) => p.shifts.get(d.id));
        if (S.align && moved.length) data.append(h('p', { class: 'hint' }, moved.map((d) => `${d.name}: ${p.shifts.get(d.id) > 0 ? '+' : ''}${formatNumber(p.shifts.get(d.id), 0.001)} s`).join(' · ')));
      }
    }
    out.push(data);

    // 2. Liftoff in the video.
    const vid = h('section', { class: 'fv-sec' }, h('h4', {}, '2. Liftoff in the video'));
    const here = h('button', { class: 'primary' }, icon('check'), 'Liftoff is here');
    here.title = 'The frame shown is the one where the motor lights';
    here.onclick = () => {
      S.sync.video = now();
      st.soundPick = -1;
      changed();
      renderSide();
    };
    const listen = h('button', {}, icon('power'), st.sound ? 'Listen again' : 'Listen for the motor');
    listen.title = 'Find where a loud, lasting roar begins in the video\'s sound';
    listen.onclick = () => hear(listen);
    vid.append(h('p', { class: 'hint' }, 'Step to the first frame with flame (or the rocket moving) and press Liftoff is here, or let the video\'s sound find the motor lighting.'),
      h('div', { class: 'row wrap' }, here, listen));
    if (st.sound?.starts) {
      if (!st.sound.starts.length) vid.append(h('p', { class: 'hint warn' }, 'No clear motor sound in this video: find liftoff by eye.'));
      else {
        const list = h('div', { class: 'fv-cands' });
        st.sound.starts.forEach((c, i) => {
          const b = h('button', { class: `ghost${st.soundPick === i ? ' on' : ''}` }, `${clockText(c.t)}`, h('small', {}, ` +${c.rise} dB`));
          b.title = i ? 'Another loud sound' : 'The likeliest: the loudest lasting sound';
          b.onclick = () => pickSound(i);
          list.append(b);
        });
        vid.append(h('div', { class: 'fv-field' }, h('span', {}, 'Loud sounds starting at'), list));
      }
    }
    const dist = h('input', { type: 'number', min: 0, max: 20000, step: 1, value: S.distance || '', placeholder: '0', class: 'mono', 'aria-label': 'Camera distance from the pad (m)' });
    dist.onchange = () => {
      S.distance = clamp(Number(dist.value) || 0, 0, 20000);
      if (st.soundPick >= 0) pickSound(st.soundPick, false);
      changed();
      renderSide();
    };
    vid.append(field('Camera\'s distance from the pad (m)', h('div', { class: 'row' }, dist,
      h('span', { class: 'hint' }, S.distance ? `the sound arrives ${formatNumber(S.distance / SPEED_OF_SOUND, 0.01)} s late` : 'for the sound\'s delay'))));
    const t = timeInput(S.sync.video, (v) => {
      S.sync.video = v == null ? null : clamp(v, 0, st.duration);
      st.soundPick = -1;
      changed();
      renderSide();
    }, 'Liftoff in the video');
    const nudge = (d, label, title) => {
      const b = h('button', { class: 'ghost small', title, disabled: S.sync.video == null }, label);
      b.onclick = () => {
        S.sync.video = clamp(S.sync.video + d, 0, st.duration);
        st.soundPick = -1;
        changed();
        renderSide();
        goTo(S.sync.video);
      };
      return b;
    };
    const go = h('button', { class: 'ghost small', disabled: S.sync.video == null, title: 'Show the liftoff frame' }, 'Go');
    go.onclick = () => goTo(S.sync.video);
    vid.append(field('Liftoff in the video', h('div', { class: 'row wrap' }, t, nudge(-frame(), '−1 frame', 'Earlier by one frame'), nudge(frame(), '+1 frame', 'Later by one frame'),
      nudge(-0.1, '−0.1 s', 'Earlier by a tenth of a second'), nudge(0.1, '+0.1 s', 'Later by a tenth of a second'), go)));
    out.push(vid);

    // 3. Speed.
    const sp = h('section', { class: 'fv-sec' }, h('h4', {}, '3. The video\'s speed'));
    const speedSel = h('select', { 'aria-label': 'The video\'s speed' }, SPEEDS.map(([v, label]) => h('option', { value: String(v), selected: String(S.sync.second ? 'two' : S.sync.speed) === String(v) }, label)));
    speedSel.onchange = () => {
      if (speedSel.value === 'two') {
        S.sync.speed = 1;
        S.sync.second ??= { event: p.ev.apogee ? 'apogee' : p.ev.ejection ? 'ejection' : p.ev.landing ? 'landing' : 'burnout', video: null, flight: null };
      } else {
        S.sync.speed = Number(speedSel.value);
        S.sync.second = null;
      }
      changed();
      renderSide();
    };
    sp.append(field('Speed', speedSel));
    if (S.sync.second) {
      const two = S.sync.second;
      const evSel = h('select', { 'aria-label': 'The second moment' }, ['burnout', 'apogee', 'ejection', 'landing'].map((k) => h('option', { value: k, selected: two.event === k },
        `${EVENT_NAMES[k]}${p.ev[k] ? ` (${formatNumber(p.ev[k].t, 0.001)} s in the data)` : ' (not found in the data)'}`)));
      evSel.onchange = () => {
        two.event = evSel.value;
        two.flight = null;
        changed();
        renderSide();
      };
      const there = h('button', {}, 'It is here');
      there.onclick = () => {
        two.video = now();
        changed();
        renderSide();
      };
      const tv = timeInput(two.video, (v) => {
        two.video = v;
        changed();
        renderSide();
      }, 'The second moment in the video');
      const fl = h('input', { type: 'number', step: '0.001', value: two.flight ?? '', placeholder: p.ev[two.event] ? formatNumber(p.ev[two.event].t, 0.001) : 's', class: 'mono', 'aria-label': 'The second moment in the data (s)' });
      fl.onchange = () => {
        two.flight = fl.value === '' ? null : Number(fl.value);
        changed();
        renderSide();
      };
      sp.append(field('Moment', evSel), field('In the data (s)', fl), field('In the video', h('div', { class: 'row' }, tv, there)));
      const c = st.scene?.clock;
      if (c && two.video != null && S.sync.video != null) {
        sp.append(h('p', { class: 'hint' }, `The data runs ${formatNumber(c.speed, 0.001)}× as fast as the video${c.speed < 0.9 ? ' (slow motion)' : ''}.`));
      }
    } else {
      sp.append(h('p', { class: 'hint' }, 'Slow motion: the data runs faster than the video. If you don\'t know by how much, choose Set by a second moment and mark apogee, ejection or landing in the video too.'));
    }
    out.push(sp);
    if (st.info.variable) out.push(h('p', { class: 'hint' }, `This video's frame rate varies (about ${Math.round(st.fps)} fps): stepping by frame is close, not exact.`));
    return out;
  }

  async function hear(button) {
    button.disabled = true;
    const old = button.textContent;
    button.textContent = 'Listening…';
    try {
      if (!st.sound?.env) {
        const { soundOf } = await import('./video-export.js');
        const snd = await soundOf(st.blob, { onProgress: (f) => { button.textContent = `Listening… ${Math.round(f * 100)}%`; } });
        if (!snd) {
          st.sound = { starts: [] };
          toast('This video has no sound that can be read here: find liftoff by eye.');
          renderSide();
          return;
        }
        const sorted = Float32Array.from(snd.env).sort();
        const db = (v) => 20 * Math.log10(v + 1e-6);
        st.sound = { ...snd, lo: db(sorted[Math.floor(sorted.length * 0.1)] ?? 0), hi: db(sorted[sorted.length - 1] ?? 1) };
      }
      st.sound.starts = soundStarts(st.sound.env, st.sound.bin);
      if (st.sound.starts.length) pickSound(0);
      renderSide();
      drawStrip();
    } catch (e) {
      toast(`Could not read the video's sound: ${e.message}`);
    } finally {
      button.disabled = false;
      if (button.isConnected && button.textContent.startsWith('Listening')) button.textContent = old;
    }
  }

  function pickSound(i, show = true) {
    const c = st.sound?.starts?.[i];
    if (!c) return;
    st.soundPick = i;
    S.sync.video = clamp(c.t - (S.distance || 0) / SPEED_OF_SOUND, 0, st.duration);
    stripView = null;
    changed();
    if (show) {
      renderSide();
      goTo(S.sync.video);
    }
  }

  function seriesSelect(value, filter, onPick, label, none = 'Choose…') {
    const p = st.prep ?? prepare();
    const groups = new Map();
    for (const s of p.series.filter(filter)) {
      const ds = p.datasets.find((d) => d.id === s.ds);
      const g = ds ? `${ds.name}${s.predicted ? ' (prediction)' : ''}` : 'Data';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(s);
    }
    const sel = h('select', { 'aria-label': label },
      h('option', { value: '' }, none),
      [...groups].map(([g, list]) => h('optgroup', { label: g }, list.map((s) => h('option', { value: s.key, selected: s.key === value }, `${s.name}${s.unit ? ` (${s.unit})` : ''}`)))));
    sel.onchange = () => onPick(sel.value || null);
    return sel;
  }

  function widgetsPanel() {
    const p = st.prep ?? prepare();
    const out = [];
    const add = h('div', { class: 'fv-add' }, Object.entries(WIDGETS).map(([type, k]) => {
      const b = h('button', { class: 'ghost small', title: `Add a ${k.name.toLowerCase()}` }, icon('plus'), k.name);
      b.onclick = () => addWidget(type);
      return b;
    }));
    const units = h('select', { 'aria-label': 'Units' }, h('option', { value: 'metric', selected: S.units === 'metric' }, 'Metric (m, m/s)'), h('option', { value: 'imperial', selected: S.units === 'imperial' }, 'Imperial (ft, ft/s)'));
    units.onchange = () => {
      S.units = units.value;
      changed({ data: true });
      renderSide();
    };
    const suggest = h('button', { class: 'ghost small', title: 'Replace the widgets with a layout made from the data' }, icon('refresh'), 'Suggested layout');
    suggest.onclick = async () => {
      if (S.widgets.length && !(await confirmDialog('Replace the gauges and graphs?', 'They will be replaced with a layout made from this logbook\'s data.', 'Replace'))) return;
      S.widgets = suggestWidgets(p.series, p.tracks, (st.info.width || 16) / (st.info.height || 9));
      st.selected = null;
      changed();
      renderSide();
    };
    out.push(h('section', { class: 'fv-sec' }, h('h4', {}, 'Add'), add, h('div', { class: 'row wrap' }, field('Units', units), suggest)));
    if (!p.series.length) out.push(h('p', { class: 'hint' }, 'Add flight data to the logbook (from your altimeter, OpenRocket or the Launch Planner) to show it here.'));
    const list = h('div', { class: 'fv-list', role: 'listbox', 'aria-label': 'Gauges and graphs on the video' });
    for (const w of S.widgets) {
      const s = p.byKey.get(w.series);
      const what = titleOf(w, s);
      const row = h('div', { class: `fv-item${w.id === st.selected ? ' on' : ''}`, role: 'option', 'aria-selected': String(w.id === st.selected), tabindex: 0 },
        h('span', { class: 'grow' }, h('b', {}, WIDGETS[w.type].name), what !== WIDGETS[w.type].name ? [' ', h('span', { class: 'hint' }, what)] : null));
      const rm = h('button', { class: 'ghost icon danger', title: 'Remove', 'aria-label': `Remove ${WIDGETS[w.type].name}` }, icon('trash'));
      rm.onclick = (e) => {
        e.stopPropagation();
        S.widgets = S.widgets.filter((x) => x !== w);
        if (st.selected === w.id) st.selected = null;
        changed();
        renderSide();
      };
      row.append(rm);
      row.onclick = () => {
        st.selected = st.selected === w.id ? null : w.id;
        renderSide();
        draw();
      };
      row.onkeydown = (e) => {
        if (e.key === 'Enter') row.click();
      };
      list.append(row);
    }
    out.push(h('section', { class: 'fv-sec' }, h('h4', {}, 'On the video'), S.widgets.length ? list : h('p', { class: 'hint' }, 'Nothing yet: add some above, or use the suggested layout.'),
      S.widgets.length ? h('p', { class: 'hint' }, 'Drag them on the video to place them.') : null));
    const w = S.widgets.find((x) => x.id === st.selected);
    if (w) out.push(widgetSettings(w, p));
    return out;
  }

  function addWidget(type) {
    const p = st.prep ?? prepare();
    const k = WIDGETS[type];
    const w = { id: newId(), type, x: 0.35, y: 0.3, size: k.size, title: '', series: null, pred: null, window: 'video', src: null };
    const measured = p.series.filter((s) => !s.predicted);
    if (type === 'compare') {
      const s = measured.find((x) => bestPrediction(x, p.series));
      w.series = s?.key ?? measured[0]?.key ?? null;
      w.pred = bestPrediction(s, p.series)?.key ?? null;
    } else if (type === 'attitude') {
      w.src = ([...p.tracks.values()].find((t) => !t.predicted) ?? [...p.tracks.values()][0])?.ds ?? null;
    } else if (type !== 'clock') {
      const used = new Set(S.widgets.map((x) => x.series));
      w.series = (measured.find((s) => !used.has(s.key)) ?? p.series.find((s) => !used.has(s.key)) ?? p.series[0])?.key ?? null;
    }
    // Somewhere free, if there is room.
    const W = overlay.width || 1600;
    const H = overlay.height || 900;
    const r0 = widgetRect(w, W, H);
    const spots = [];
    for (let y = 0.03; y < 0.97; y += 0.06) for (let x = 0.03; x < 0.97; x += 0.04) spots.push([x, y]);
    const free = spots.find(([x, y]) => {
      const r = { ...r0, x: x * W, y: y * H };
      if (r.x + r.w > W || r.y + r.h > H) return false;
      return S.widgets.every((o) => {
        const b = widgetRect(o, W, H);
        return r.x + r.w < b.x || b.x + b.w < r.x || r.y + r.h < b.y || b.y + b.h < r.y;
      });
    });
    if (free) [w.x, w.y] = free;
    S.widgets.push(w);
    st.selected = w.id;
    changed();
    renderSide();
  }

  function widgetSettings(w, p) {
    const sec = h('section', { class: 'fv-sec fv-settings' }, h('h4', {}, WIDGETS[w.type].name));
    const title = h('input', { value: w.title ?? '', placeholder: titleOf({ ...w, title: '' }, p.byKey.get(w.series)), maxlength: 60, 'aria-label': 'Title' });
    title.oninput = () => {
      w.title = title.value;
      changed();
    };
    if (w.type !== 'clock') sec.append(field('Title', title));
    const pick = (key) => (v) => {
      w[key] = v;
      if (key === 'series' && w.type === 'compare') {
        const s = p.byKey.get(v);
        const pr = p.byKey.get(w.pred);
        if (!pr || pr.kind !== s?.kind) w.pred = bestPrediction(s, p.series)?.key ?? null;
      }
      changed();
      renderSide();
    };
    if (['readout', 'gauge', 'bar', 'graph'].includes(w.type)) {
      sec.append(field('Data', seriesSelect(w.series, () => true, pick('series'), 'Data')));
    }
    if (w.type === 'compare') {
      const s = p.byKey.get(w.series);
      sec.append(field('The flight (measured)', seriesSelect(w.series, (x) => !x.predicted, pick('series'), 'The flight')));
      const preds = p.series.filter((x) => x.predicted);
      if (!preds.length) {
        const bring = h('button', { class: 'ghost link' }, icon('rocket'), 'Bring in an OpenRocket simulation');
        bring.onclick = async () => {
          await opts.addOpenRocket?.();
          st.prep = null;
          rebuild();
          renderSide();
        };
        sec.append(h('p', { class: 'hint' }, 'No prediction in this logbook yet: add an OpenRocket simulation or a Launch Planner plan to its flight data.'), bring);
      } else {
        sec.append(field('The prediction', seriesSelect(w.pred, (x) => x.predicted && (!s || (x.kind === s.kind && x.unit === s.unit)), pick('pred'), 'The prediction',
          s && !preds.some((x) => x.kind === s.kind) ? 'No prediction of this kind' : 'Choose…')));
        if (s && p.byKey.get(w.pred)) {
          sec.append(h('p', { class: 'hint' }, S.align ? 'Lined up at liftoff (Sync).' : 'Placed as the logbook\'s time shifts put it.'));
        }
      }
    }
    if (w.type === 'graph' || w.type === 'compare') {
      const win = h('select', { 'aria-label': 'Time shown' },
        [['video', 'The part the video shows'], ['all', 'The whole flight'], ['scroll', 'The last 10 seconds, scrolling']].map(([v, l]) => h('option', { value: v, selected: w.window === v }, l)));
      win.onchange = () => {
        w.window = win.value;
        changed();
      };
      sec.append(field('Time shown', win));
    }
    if (w.type === 'attitude') sec.append(...attitudeSettings(w, p));
    const size = h('input', { type: 'range', min: 0.06, max: 0.8, step: 0.01, value: w.size ?? WIDGETS[w.type].size, 'aria-label': 'Size' });
    size.oninput = () => {
      w.size = Number(size.value);
      const sw = st.scene.widgets.find((x) => x.id === w.id);
      if (sw) {
        sw.size = w.size;
        sw.cache = null;
      }
      draw();
    };
    size.onchange = () => changed();
    sec.append(field('Size', size));
    return sec;
  }

  function attitudeSettings(w, p) {
    const out = [];
    const tracks = [...p.tracks.values()];
    if (!tracks.length) {
      out.push(h('p', { class: 'hint warn' }, 'No orientation data in this logbook: add a data set with gyro rates (rotation rate about X, Y and Z, in °/s or rad/s) or with tilt angles.'));
      return out;
    }
    const sel = h('select', { 'aria-label': 'Orientation from' }, tracks.map((t) => h('option', { value: t.ds, selected: t.ds === w.src },
      `${t.name}: ${t.mode === 'gyro' ? 'gyros' : 'angles'}${t.predicted ? ' (prediction)' : ''}`)));
    sel.onchange = () => {
      w.src = sel.value;
      changed();
      renderSide();
    };
    out.push(field('From', sel));
    const tr = p.tracks.get(w.src) ?? tracks[0];
    const ds = p.datasets.find((d) => d.id === tr.ds);
    if (tr.mode === 'gyro') {
      const g = S.gyro[ds.id] ?? { ...tr.gyro };
      const set = () => {
        S.gyro[ds.id] = g;
        changed({ data: true });
        renderSide();
      };
      const colSel = (a) => {
        const s = h('select', { 'aria-label': `Gyro ${'XYZ'[a]}` }, h('option', { value: -1 }, 'none'),
          ds.columns.map((c, j) => h('option', { value: j, selected: g.cols[a] === j }, c.name || `Column ${j + 2}`)));
        s.onchange = () => {
          g.cols = g.cols.slice();
          g.cols[a] = Number(s.value);
          set();
        };
        return s;
      };
      out.push(h('div', { class: 'fv-gyro' }, ['X', 'Y', 'Z'].map((n, a) => field(`Gyro ${n}`, colSel(a)))));
      const roll = h('select', { 'aria-label': 'Axis along the rocket' }, ['X', 'Y', 'Z'].map((n, a) => h('option', { value: a, selected: g.roll === a }, n)));
      roll.onchange = () => {
        g.roll = Number(roll.value);
        set();
      };
      const nose = h('select', { 'aria-label': 'It points to' }, h('option', { value: 1, selected: g.nose !== -1 }, 'the nose'), h('option', { value: -1, selected: g.nose === -1 }, 'the tail'));
      nose.onchange = () => {
        g.nose = Number(nose.value);
        set();
      };
      const tilt = h('input', { type: 'number', min: 0, max: 45, step: 0.5, value: g.tilt ?? 0, class: 'mono', 'aria-label': 'Launch rail tilt (°)' });
      tilt.onchange = () => {
        g.tilt = clamp(Number(tilt.value) || 0, 0, 90);
        set();
      };
      out.push(h('div', { class: 'row wrap' }, field('Axis along the rocket', roll), field('pointing to', nose), field('Rail tilt (°)', tilt)));
      const unknown = g.cols.some((j) => j >= 0 && kindOf(ds.columns[j], ds.source).kind !== 'rate');
      if (unknown) {
        const unit = h('select', { 'aria-label': 'Their unit' }, ['deg/s', 'rad/s', 'rpm', 'rev/s'].map((u) => h('option', { value: u, selected: (g.unit ?? 'deg/s') === u }, u)));
        unit.onchange = () => {
          g.unit = unit.value;
          set();
        };
        out.push(field('Their unit (the columns don\'t say)', unit));
      }
      const notes = [...(tr.track.notes ?? [])];
      if (tr.track.bias && tr.track.bias.some((b) => Math.abs(b) > 0.05)) notes.push(`Gyro drift on the pad taken off: ${tr.track.bias.map((b) => formatNumber(b, 0.01)).join(', ')} °/s.`);
      notes.push('Worked out from the gyros from liftoff, so it drifts over a long flight. Its start: the rocket straight up on the pad (or the rail tilt).');
      out.push(h('p', { class: 'hint' }, notes.join(' ')));
    } else {
      const a = S.angles[ds.id] ?? guessAngles(ds) ?? { tilt: -1, heading: -1, roll: -1, elevation: false };
      const set = () => {
        S.angles[ds.id] = a;
        changed({ data: true });
        renderSide();
      };
      const colSel = (key, label) => {
        const s = h('select', { 'aria-label': label }, h('option', { value: -1 }, 'none'), ds.columns.map((c, j) => h('option', { value: j, selected: a[key] === j }, c.name || `Column ${j + 2}`)));
        s.onchange = () => {
          a[key] = Number(s.value);
          set();
        };
        return s;
      };
      const elev = h('select', { 'aria-label': 'Measured from' }, h('option', { value: 0, selected: !a.elevation }, 'from vertical (tilt)'), h('option', { value: 1, selected: a.elevation }, 'above the horizon'));
      elev.onchange = () => {
        a.elevation = elev.value === '1';
        set();
      };
      out.push(h('div', { class: 'row wrap' }, field('Angle', colSel('tilt', 'Tilt column')), field('measured', elev)),
        h('div', { class: 'row wrap' }, field('Leaning toward (optional)', colSel('heading', 'Heading column')), field('Roll (optional)', colSel('roll', 'Roll column'))));
    }
    return out;
  }

  function exportPanel() {
    const out = [];
    const range = h('section', { class: 'fv-sec' }, h('h4', {}, 'The part of the video'));
    const setTrim = (k, v) => {
      S.trim[k] = v == null ? null : clamp(v, 0, st.duration);
      if (S.trim.start != null && S.trim.end != null && S.trim.end <= S.trim.start + 0.1) {
        toast('The end must come after the start.');
        S.trim[k] = null;
      }
      changed();
      renderSide();
    };
    const startIn = timeInput(S.trim.start ?? 0, (v) => setTrim('start', v), 'Start');
    const endIn = timeInput(S.trim.end ?? st.duration, (v) => setTrim('end', v), 'End');
    const startHere = h('button', { class: 'ghost small' }, 'Start here');
    startHere.onclick = () => setTrim('start', now());
    const endHere = h('button', { class: 'ghost small' }, 'End here');
    endHere.onclick = () => setTrim('end', now());
    const whole = h('button', { class: 'ghost small', disabled: S.trim.start == null && S.trim.end == null }, 'Whole video');
    whole.onclick = () => {
      S.trim = { start: null, end: null };
      changed();
      renderSide();
    };
    const flightOnly = h('button', { class: 'ghost small', title: 'From 3 s before liftoff to 3 s after the data ends', disabled: !st.scene?.clock.synced || !st.prep?.ref }, 'The flight');
    flightOnly.onclick = () => {
      const c = st.scene.clock;
      const ref = st.prep.series.filter((s) => s.ds === st.prep.ref.id);
      const endData = Math.max(...ref.map((s) => s.span[1]));
      S.trim = { start: Math.max(0, S.sync.video - 3), end: Math.min(st.duration, c.toVideo(endData) + 3) };
      if (S.trim.end - S.trim.start < 0.5) S.trim = { start: null, end: null };
      changed();
      renderSide();
    };
    range.append(field('From', h('div', { class: 'row' }, startIn, startHere)), field('To', h('div', { class: 'row' }, endIn, endHere)),
      h('div', { class: 'row wrap' }, whole, flightOnly),
      h('p', { class: 'hint' }, `${clockText((S.trim.end ?? st.duration) - (S.trim.start ?? 0))} of video.`));
    out.push(range);
    const longer = Math.max(st.info.width, st.info.height);
    const sizes = SIZES.filter(([px]) => px <= longer);
    if (!sizes.length || sizes[0][0] < longer) sizes.unshift([longer, `As filmed (${longer} px)`]);
    const size = h('select', { 'aria-label': 'Size' }, sizes.map(([px, label]) => h('option', { value: px, selected: px === Math.min(S.size, longer) }, label)));
    size.onchange = () => {
      S.size = Number(size.value);
      changed();
    };
    out.push(h('section', { class: 'fv-sec' }, h('h4', {}, 'Size'), field('Longer side', size)));
    const make = h('button', { class: 'primary' }, icon('download'), 'Make MP4');
    const sec = h('section', { class: 'fv-sec' }, h('h4', {}, 'MP4'));
    if (!st.scene?.clock.synced && st.prep?.ref) sec.append(h('p', { class: 'hint warn' }, 'Liftoff isn\'t marked in the video yet (Sync): the data starts with the video.'));
    if (st.exporting) {
      const progress = h('div', { class: 'fv-progress on' }, h('i', { style: `width:${Math.round(st.exporting.progress * 100)}%` }));
      const cancel = h('button', {}, 'Cancel');
      cancel.onclick = () => st.exporting?.abort();
      sec.append(h('p', { class: 'fv-pct' }, `Making the video… ${Math.round(st.exporting.progress * 100)}%`), progress, cancel);
      st.exporting.view = sec;
    } else {
      make.onclick = makeMp4;
      sec.append(make, h('p', { class: 'hint' }, 'Made here in your browser: the video isn\'t sent anywhere to be made. Keep this tab open while it works.'));
    }
    const r = st.result;
    if (r && !st.exporting) {
      const dl = h('a', { class: 'btn primary', href: r.url, download: r.name }, icon('download'), 'Download');
      const add = h('button', {}, icon('upload'), 'Add to the logbook');
      add.onclick = async () => {
        add.disabled = true;
        add.textContent = 'Adding…';
        try {
          await opts.addVideo(new File([r.blob], r.name, { type: 'video/mp4' }));
          add.textContent = 'Added';
        } catch (e) {
          toast(e.message);
          add.disabled = false;
          add.textContent = 'Add to the logbook';
        }
      };
      const fits = r.blob.size <= MAX_LOGBOOK_VIDEO;
      sec.append(h('div', { class: 'fv-result' },
        h('p', {}, h('b', {}, r.name), h('br'), `${(r.blob.size / 1e6).toFixed(1)} MB · ${r.width}×${r.height} · ${r.codec} · ${r.sound === 'kept' ? 'with sound' : r.sound === 'none' ? 'no sound in the video' : 'without sound (this browser cannot encode it)'}`),
        h('div', { class: 'row wrap' }, dl, edit && fits ? add : null),
        edit && !fits ? h('p', { class: 'hint' }, 'Too large to add to the logbook (over 100 MB): download it, or make a smaller or shorter one.') : null));
    }
    out.push(sec);
    return out;
  }

  async function makeMp4() {
    const ac = new AbortController();
    st.exporting = { abort: () => ac.abort(), progress: 0, view: null };
    if (st.result?.url) URL.revokeObjectURL(st.result.url);
    st.result = null;
    video.pause();
    renderSide();
    try {
      const { makeVideo } = await import('./video-export.js');
      await font;
      const scene = buildScene(); // its own, drawn at the video's size
      let shownPct = -1;
      const r = await makeVideo(st.blob, {
        start: S.trim.start ?? 0,
        end: S.trim.end ?? null,
        maxSize: S.size,
        signal: ac.signal,
        draw: (ctx, w, hh, t) => drawOverlay(ctx, w, hh, t, scene),
        onProgress: (f) => {
          st.exporting.progress = f;
          const pct = Math.round(f * 100);
          if (pct === shownPct || st.tab !== 'export') return;
          shownPct = pct;
          const v = st.exporting.view;
          if (v?.isConnected) {
            v.querySelector('.fv-pct').textContent = `Making the video… ${pct}%`;
            v.querySelector('.fv-progress i').style.width = `${pct}%`;
          }
        },
      });
      const base = (media.caption || media.name || 'flight').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'flight';
      st.result = { ...r, url: URL.createObjectURL(r.blob), name: `${base} (flight video).mp4` };
      toast('The flight video is ready.');
    } catch (e) {
      if (e.name !== 'AbortError') toast(`The video could not be made: ${e.message}`);
    } finally {
      st.exporting = null;
      if (!st.closed) {
        st.tab = 'export';
        renderSide();
      }
    }
  }

  // ---------- opening
  renderSide();
  try {
    let blob = blobs.get(media.id);
    if (!blob) {
      const url = await opts.urlOf(media);
      if (!url) throw new Error('The video could not be found.');
      blob = await download(url, (f) => {
        message.textContent = `Downloading the video… ${Math.round(f * 100)}%`;
        bar.firstChild.style.width = `${Math.round(f * 100)}%`;
      });
      blobs.clear(); // one video kept at a time
      blobs.set(media.id, blob);
    }
    if (st.closed) return;
    st.blob = blob;
    message.textContent = 'Reading the video…';
    const { readVideo, canMakeVideos } = await import('./video-export.js');
    st.info = await readVideo(blob).catch((e) => ({ error: e.message }));
    st.url = URL.createObjectURL(blob);
    video.src = st.url;
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error(st.info?.error ?? 'This browser cannot play this video. Try Chrome, or convert it to MP4 (H.264).'));
    });
    if (st.closed) return;
    if (st.info.error) st.info = { width: video.videoWidth, height: video.videoHeight, fps: 30, duration: video.duration, readable: false, audio: null };
    st.fps = st.info.fps || 30;
    st.duration = Number.isFinite(video.duration) ? video.duration : st.info.duration;
    if (fresh) {
      const p = prepare();
      S.widgets = suggestWidgets(p.series, p.tracks, (st.info.width || 16) / (st.info.height || 9));
    }
    stage.querySelector('.fv-cover').hidden = true;
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(onFrame);
    rebuild();
    layout();
    renderSide();
    if (!st.info.readable || !canMakeVideos()) {
      toast(!canMakeVideos() ? 'This browser can show the flight video but not make the MP4: use a recent Chrome, Edge, Safari or Firefox.'
        : `This browser can play this video but not make an MP4 from it (${st.info.codec ?? 'its format'}). Try Chrome.`);
    }
    if (S.sync.video != null) goTo(Math.max(0, S.sync.video - 1));
  } catch (e) {
    message.textContent = e.message;
    bar.hidden = true;
    stage.querySelector('.fv-cover').classList.add('error');
  }
}
