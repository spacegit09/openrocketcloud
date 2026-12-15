// Flight video's data side (src/logbook/flight.js, overlay.js layout): what columns hold, series
// and their values, flight events found in many kinds of data, the video's clock, orientation
// from gyros and angles, the motor's sound, and the widgets suggested for a frame.
import assert from 'node:assert/strict';
import test from 'node:test';
import { OR_TYPES, QUANTITIES, formatNumber, orColumn } from '../src/logbook/data.js';
import {
  angleTrack, bestPrediction, clockOf, clockText, flightEvents, guessAngles, guessGyro, gyroTrack, kindOf, loudness, makeSeries, missionClock, normalUnit,
  orientationAt, parseClock, peakAt, qAxis, seriesOf, soundStarts, spinAt, tiltOf, valueAt,
} from '../src/logbook/flight.js';
import { WIDGETS, pointsIn, shown, suggestWidgets, widgetRect } from '../src/logbook/overlay.js';

const G = 9.80665;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} is not within ${tol} of ${b}`);

// A repeatable "random" for noise.
function rng(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647 - 0.5;
  };
}

/**
 * A flight as an altimeter logs it, every `dt` s: on the pad until `lift`, 10 g of thrust for
 * `burn` s, coasting up, a jolt at apogee (ejection), down under a drogue at 15 m/s.
 * `cols`: which of acceleration (along the rocket, reading +1 g on the pad), velocity, altitude;
 * `from`: when the logger starts.
 */
function flight({ lift = 5, burn = 1.2, dt = 0.02, end = 60, cols = ['acceleration', 'velocity', 'altitude'], noise = 0.3, sign = 1, from = 0 } = {}) {
  const r = rng(7);
  const rows = [];
  let v = 0;
  let h = 0;
  let falling = false;
  let jolted = false;
  for (let t = Math.min(0, from); t <= end + 1e-9; t += dt) {
    let a = 0; // the rocket's acceleration (up)
    if (t >= lift && t < lift + burn) a = 10 * G - G;
    else if (t >= lift && !falling) a = -G - 0.002 * v * Math.abs(v);
    if (t >= lift && !falling && v + a * dt <= 0 && t > lift + burn) falling = true;
    if (falling) {
      v = Math.max(-15, v - G * dt);
      a = v > -15 ? -G : 0;
    } else if (t >= lift) v += a * dt;
    h = Math.max(0, h + v * dt);
    if (falling && h <= 0) v = 0;
    let felt = t < lift ? G : a + G; // an accelerometer feels thrust and drag, not gravity
    if (falling && !jolted) {
      felt += 6 * G; // the ejection charge
      jolted = true;
    }
    if (t < from - 1e-9) continue; // the logger not started yet
    const row = [Math.round(t * 1e4) / 1e4];
    for (const c of cols) {
      if (c === 'acceleration') row.push(sign * (felt + noise * r() * 2));
      if (c === 'velocity') row.push(v + 0.05 * r());
      if (c === 'altitude') row.push(h + 0.1 * r());
    }
    rows.push(row);
  }
  const units = { acceleration: 'm/s²', velocity: 'm/s', altitude: 'm' };
  return { id: 'alt', name: 'Altimeter', source: 'entered', time: 's', columns: cols.map((q) => ({ q, unit: units[q], name: QUANTITIES[q].label })), rows };
}

test('what a column holds: units as people type them, OpenRocket names, altitude by name', () => {
  assert.equal(normalUnit(' °/s '), 'deg/s');
  assert.equal(normalUnit('dps'), 'deg/s');
  assert.equal(normalUnit('(m/s^2)'), 'm/s²');
  assert.equal(normalUnit('Degrees'), 'deg');
  assert.equal(normalUnit('G'), 'g');
  assert.deepEqual(kindOf({ q: 'rate', unit: 'deg/s', name: 'Gyro X' }), { kind: 'rate', si: Math.PI / 180 });
  assert.deepEqual(kindOf({ q: 'custom', unit: '°/s', name: 'w' }), { kind: 'rate', si: Math.PI / 180 });
  assert.deepEqual(kindOf({ q: 'custom', unit: 'rpm', name: 'Spin' }), { kind: 'rate', si: Math.PI / 30 });
  assert.deepEqual(kindOf({ q: 'custom', unit: 'g', name: 'Accel Z' }), { kind: 'acceleration', si: G });
  assert.deepEqual(kindOf({ q: 'custom', unit: 'ft', name: 'Height AGL' }), { kind: 'altitude', si: 0.3048 });
  assert.deepEqual(kindOf({ q: 'custom', unit: 'ft', name: 'Drift' }), { kind: 'length', si: 0.3048 });
  assert.deepEqual(kindOf({ q: 'custom', unit: 'hPa', name: 'Pressure' }), { kind: 'other', si: null });
  // OpenRocket columns brought in before rates and angles had units of their own.
  assert.deepEqual(kindOf({ q: 'custom', unit: '', name: 'Roll rate' }, 'openrocket'), { kind: 'rate', si: 1 });
  assert.equal(kindOf({ q: 'custom', unit: '', name: 'Roll rate' }, 'entered').kind, 'other');
});

test('OpenRocket rates and angles are brought in with their units; new quantities convert', () => {
  for (const name of ['Roll rate', 'Pitch rate', 'Yaw rate']) assert.deepEqual(orColumn(name), { q: 'rate', unit: 'rad/s', name });
  for (const name of ['Angle of attack', 'Vertical orientation (zenith)', 'Lateral orientation (azimuth)']) assert.equal(OR_TYPES[name][0], 'angle');
  near(QUANTITIES.rate.units.rpm * 60, 2 * Math.PI, 1e-12);
  near(QUANTITIES.rate.units['rev/s'], 2 * Math.PI, 1e-12);
  near(QUANTITIES.angle.units.deg * 180, Math.PI, 1e-12);
});

test('numbers never read "-0"', () => {
  assert.equal(formatNumber(-0.001, 0.01), '0.00');
  assert.equal(formatNumber(-0.3, 1), '0');
  assert.equal(formatNumber(-0.7, 1), '-1');
  assert.equal(shown(-0.0001), '0.00');
  assert.equal(shown(null), '–');
  assert.equal(shown(NaN), '–');
});

test('series: units shown by system, shifts and milliseconds, bad rows skipped, tilt from zenith', () => {
  const ds = {
    id: 'a', name: 'Logger', source: 'entered', time: 'ms', offset: 2,
    columns: [{ q: 'altitude', unit: 'ft', name: 'Altitude' }, { q: 'custom', unit: 'hPa', name: 'Pressure' }],
    rows: [[0, 0, 1013], [500, 100, null], [500, 110, 1000], [400, 999, 999], [1000, 'x', 990], [1500, 300, 980]],
  };
  const [alt, pres] = seriesOf([ds], 'metric');
  assert.equal(alt.unit, 'm');
  assert.deepEqual(Array.from(alt.t), [2, 2.5, 3.5], 'ms to s, shift added, out-of-order and bad rows skipped');
  near(alt.v[1], 110 * 0.3048, 1e-9, 'the later of two values at one moment');
  assert.deepEqual([pres.kind, pres.unit], ['other', 'hPa']);
  const [altFt] = seriesOf([ds], 'imperial');
  assert.equal(altFt.unit, 'ft');
  near(altFt.v[2], 300, 1e-9);
  const or = { id: 'o', name: 'Simulation', source: 'openrocket', columns: [orColumn('Vertical orientation (zenith)')], rows: [[0, Math.PI / 2], [1, (80 * Math.PI) / 180]] };
  const s = seriesOf([or]);
  assert.deepEqual(s.map((x) => x.key), ['o:0', 'o:tilt']);
  assert.ok(s[0].predicted);
  near(s[1].v[1], 10, 1e-9, 'tilt = 90° − elevation');
  assert.deepEqual(seriesOf([{ id: 'e', name: 'One row', columns: [{ q: 'altitude', unit: 'm' }], rows: [[0, 1]] }, null, {}]), [], 'nothing from a data set of one row');
});

test('values between samples, none outside or across a gap; the peak so far', () => {
  const [s] = seriesOf([{ id: 'g', name: 'Gappy', columns: [{ q: 'altitude', unit: 'm' }], rows: [[0, 0], [0.1, 10], [0.2, 20], [0.3, 30], [60, 0], [60.1, 5]] }]);
  near(valueAt(s, 0.15), 15, 1e-9);
  assert.equal(valueAt(s, -1), null);
  assert.equal(valueAt(s, 61), null);
  assert.equal(valueAt(s, 30), null, 'the logger stopped for a minute: not drawn across');
  assert.equal(valueAt(s, Number.NaN), null);
  assert.equal(peakAt(s, -1), null);
  assert.equal(peakAt(s, 0.25), 25);
  assert.equal(peakAt(s, 100), 30);
});

test('flight events from an accelerometer, velocity and altitude', () => {
  const ev = flightEvents(flight());
  assert.equal(ev.liftoff.by, 'acceleration');
  assert.ok(ev.liftoff.onPad);
  near(ev.liftoff.t, 5, 0.03, 'liftoff');
  near(ev.burnout.t, 6.2, 0.05, 'burnout');
  assert.ok(ev.apogee && ev.apogee.value > 100, 'apogee');
  near(ev.ejection.t, ev.apogee.t, 0.3, 'ejection at apogee');
  assert.ok(ev.landing && ev.landing.t > ev.apogee.t + 10, 'landing');
});

test('flight events from velocity only, altitude only, and noisy handling on the pad', () => {
  const vel = flightEvents(flight({ cols: ['velocity'] }));
  assert.equal(vel.liftoff.by, 'velocity');
  near(vel.liftoff.t, 5, 0.06);
  assert.ok(vel.apogee && vel.apogee.value === null, 'apogee where the velocity turns, without a height');
  near(vel.burnout.t, 6.2, 0.05, 'burnout: the fastest moment');
  const alt = flightEvents(flight({ cols: ['altitude'], dt: 0.05 }));
  assert.equal(alt.liftoff.by, 'altitude');
  near(alt.liftoff.t, 5, 0.15);
  assert.equal(alt.burnout, null, 'no burnout from a height alone');
  // A bump on the pad (the rocket handled) does not count as liftoff.
  const ds = flight();
  for (const r of ds.rows) if (r[0] >= 2 && r[0] < 2.06) r[1] += 3 * G;
  near(flightEvents(ds).liftoff.t, 5, 0.03, 'a short bump on the pad');
});

test('a graph\'s line: broken at gaps in the data, not where it is logged at longer steps', () => {
  // As OpenRocket simulates: 100 a second to apogee, then one each half second.
  const t = [];
  for (let i = 0; i <= 3000; i++) t.push(i * 0.01);
  for (let x = 30.5; x <= 400; x += 0.5) t.push(x);
  const s = makeSeries({}, Float64Array.from(t), Float64Array.from(t, (x) => 100 - Math.abs(x - 30)));
  const pts = pointsIn(s, 0, 400);
  assert.ok(pts.length < 1000, 'thinned');
  assert.ok(pts.some((p, i) => i && p[0] - pts[i - 1][0] > s.gap), 'its points are further apart than a gap');
  assert.deepEqual(pts.filter((p) => p[2]).map((p) => p[0]), [0], 'one line');
  // A real gap: nothing from 10 s to 20 s.
  const cut = t.filter((x) => x <= 10 || x >= 20);
  const g = pointsIn(makeSeries({}, Float64Array.from(cut), Float64Array.from(cut, (x) => x)), 0, 400, 900, 1);
  assert.deepEqual(g.filter((p) => p[2]).map((p) => p[0]), [1, 21], 'two lines, shifted with the series');
  assert.deepEqual(pointsIn(s, 500, 600), [], 'none outside the data');
});

test('flight events: logged in ms, shifted, upside-down sensors, starting in flight, nothing happening', () => {
  const ms = flight();
  ms.time = 'ms';
  ms.offset = 10;
  for (const r of ms.rows) r[0] = Math.round(r[0] * 1000);
  near(flightEvents(ms).liftoff.t, 15, 0.03, 'ms, shifted by 10 s');
  const flipped = flightEvents(flight({ sign: -1 }));
  near(flipped.liftoff.t, 5, 0.03, 'an accelerometer reading −1 g on the pad');
  near(flipped.burnout.t, 6.2, 0.05);
  const late = flightEvents(flight({ from: 5.5 }));
  assert.equal(late.liftoff.onPad, false, 'the data begins after liftoff');
  near(late.liftoff.t, 5.5, 1e-6);
  const flat = { id: 'f', name: 'Bench', columns: [{ q: 'altitude', unit: 'm' }], rows: Array.from({ length: 200 }, (_, i) => [i * 0.05, Math.sin(i) * 0.2]) };
  assert.deepEqual(flightEvents(flat), { liftoff: null, burnout: null, apogee: null, ejection: null, landing: null });
  assert.equal(flightEvents({ rows: [] }).liftoff, null);
  const pred = flightEvents({ ...flight(), id: 'p', source: 'openrocket', rows: flight({ lift: 0, from: 0 }).rows });
  assert.deepEqual(pred.liftoff, { t: 0, by: 'start', onPad: true });
  near(pred.burnout.t, 1.2, 0.05, 'a simulation\'s burnout: its acceleration falls past zero');
});

test('flight events: a short buffer before launch, data from mid-flight, a rocket left in a tree', () => {
  // Loggers that start on launch and keep only a moment before it.
  const buffered = flightEvents(flight({ from: 4.7 }));
  near(buffered.liftoff.t, 5, 0.03, 'accelerometer, 0.3 s before liftoff');
  assert.ok(buffered.liftoff.onPad);
  near(buffered.burnout.t, 6.2, 0.05);
  near(flightEvents(flight({ from: 4.7, cols: ['velocity'] })).liftoff.t, 5, 0.06, 'velocity, 0.3 s before');
  // Altitude or velocity alone, starting in the climb or the coast.
  for (const cols of [['altitude'], ['velocity'], ['velocity', 'altitude']]) {
    const ev = flightEvents(flight({ from: 7, cols }));
    assert.deepEqual([ev.liftoff.t, ev.liftoff.onPad], [7, false], cols.join('+'));
    assert.ok(ev.apogee, `${cols.join('+')}: apogee still found`);
  }
  // Starting on the way down: no liftoff in the data.
  const down = flightEvents(flight({ from: 25, cols: ['altitude'] }));
  assert.equal(down.liftoff.onPad, false);
  // Stuck 12 m up a tree: it ends higher than it started, liftoff is still where it climbed.
  const tree = flight({ cols: ['altitude'], dt: 0.05 });
  for (const r of tree.rows) if (r[0] > 30) r[1] = Math.max(r[1], 12);
  const ev = flightEvents(tree);
  near(ev.liftoff.t, 5, 0.15);
  assert.ok(ev.liftoff.onPad);
  assert.equal(ev.landing, null, 'never back on the ground');
});

test('the video\'s clock: liftoff in both, slow motion, a second moment', () => {
  const c = clockOf({ video: 4, flight: 105 });
  assert.equal(c.toFlight(6), 107);
  assert.equal(c.toVideo(107), 6);
  const slow = clockOf({ video: 4, flight: 105, speed: 0.25 });
  assert.equal(slow.toFlight(8), 106);
  const two = clockOf({ video: 4, flight: 105, speed: 1, second: { video: 24, flight: 110 } });
  assert.equal(two.speed, 0.25, 'the second moment sets the speed');
  const tooClose = clockOf({ video: 4, flight: 105, second: { video: 4.1, flight: 110 } });
  assert.equal(tooClose.speed, 1, 'a second moment too near the first is not used');
  const backwards = clockOf({ video: 4, flight: 105, second: { video: 10, flight: 100 } });
  assert.equal(backwards.speed, 1, 'nor one that runs time backwards');
  assert.equal(clockOf(null).toFlight(3), 3);
  assert.equal(missionClock(3.24), 'T+ 0:03.2');
  assert.equal(missionClock(59.96), 'T+ 1:00.0', 'rounded before minutes are counted');
  assert.equal(missionClock(-5), 'T− 0:05.0');
  assert.equal(missionClock(-0.01), 'T+ 0:00.0');
  assert.equal(missionClock(75), 'T+ 1:15.0');
  assert.equal(missionClock(null), 'T  –');
});

test('times typed and shown in the editor', () => {
  assert.equal(clockText(62.35), '1:02.35');
  assert.equal(clockText(-1.5), '−0:01.50');
  assert.equal(clockText(119.999), '2:00.00');
  assert.equal(clockText(-0.001), '0:00.00');
  assert.equal(clockText(undefined), '–');
  assert.equal(parseClock('1:02.35'), 62.35);
  assert.equal(parseClock('62,5'), 62.5);
  assert.equal(parseClock(' −3 '), -3);
  assert.equal(parseClock(clockText(4.07)), 4.07);
  for (const bad of ['', 'abc', '1:2:3', '--1']) assert.equal(parseClock(bad), null, bad);
});

/** Gyros logged at 100 Hz: `rates(t)` gives [x, y, z] in °/s, `bias` added throughout. */
function gyros(rates, { bias = [0, 0, 0], end = 10, names = ['Gyro X', 'Gyro Y', 'Gyro Z'], extra = null } = {}) {
  const rows = [];
  for (let i = 0; i <= end * 100; i++) {
    const t = i / 100;
    const w = rates(t);
    rows.push([t, ...w.map((x, a) => x + bias[a]), ...(extra ? extra(t) : [])]);
  }
  const columns = names.map((name) => ({ q: 'rate', unit: 'deg/s', name }));
  if (extra) columns.push(...['Accel X', 'Accel Y', 'Accel Z'].map((name) => ({ q: 'acceleration', unit: 'm/s²', name })));
  return { id: 'imu', name: 'IMU', source: 'entered', time: 's', columns, rows };
}

test('orientation from gyros: pitching over, the drift taken off, spin along the rocket', () => {
  // 10°/s about X for 3 s after liftoff at 5 s.
  const pitch = gyros((t) => [t >= 5 && t < 8 ? 10 : 0, 0, 0], { bias: [2, -1.5, 0.5] });
  const tr = gyroTrack(pitch, { cols: [0, 1, 2], roll: 2, nose: 1, tilt: 0 }, 5);
  near(tiltOf(orientationAt(tr, 9)).tilt, 30, 0.5, 'pitched 30°');
  near(tiltOf(orientationAt(tr, 4.9)).tilt, 0, 0.2, 'still upright on the pad');
  near(tr.bias[0], 2, 1e-9, 'drift read on the pad');
  assert.deepEqual(tr.notes, []);
  // Spin about the rocket's length: no tilt at all.
  const spin = gyros((t) => [0, 0, t >= 5 ? 720 : 0]);
  const st = gyroTrack(spin, { cols: [0, 1, 2], roll: 2, nose: 1 }, 5);
  near(tiltOf(orientationAt(st, 9)).tilt, 0, 0.1, 'spinning, not leaning');
  near(spinAt(st, 7), 720, 1e-6);
  // The long axis along X, sensor mounted nose-down: still a pure spin, the other way round.
  const xSpin = gyros((t) => [t >= 5 ? 360 : 0, 0, 0]);
  const xt = gyroTrack(xSpin, { cols: [0, 1, 2], roll: 0, nose: -1 }, 5);
  near(tiltOf(orientationAt(xt, 8)).tilt, 0, 0.1);
  near(spinAt(xt, 7), -360, 1e-6);
  // Standing 5° off vertical on the rail.
  const still = gyroTrack(gyros(() => [0, 0, 0]), { cols: [0, 1, 2], roll: 2, tilt: 5 }, 5);
  near(tiltOf(orientationAt(still, 7)).tilt, 5, 1e-6, 'the rail\'s tilt');
  assert.equal(orientationAt(still, 13), null, 'nothing long after the data ends');
});

test('orientation from gyros with missing axes, and no pad data', () => {
  const two = gyros((t) => [t >= 5 && t < 7 ? 10 : 0, 0], { names: ['Gyro X', 'Gyro Y'] });
  const tr = gyroTrack(two, { cols: [0, 1, -1], roll: 2 }, 5);
  assert.ok(tr.notes.some((n) => /spin is not shown/.test(n)));
  near(tiltOf(orientationAt(tr, 8)).tilt, 20, 0.5);
  const one = gyroTrack(two, { cols: [0, -1, -1], roll: 2 }, 5);
  assert.ok(one.notes.some((n) => /missing/.test(n)));
  const late = gyroTrack(two, { cols: [0, 1, -1], roll: 2 }, 0.05);
  assert.ok(late.notes.some((n) => /Little data on the pad/.test(n)));
  assert.equal(gyroTrack(two, { cols: [-1, -1, -1] }, 5), null);
});

test('which gyro runs along the rocket: by name, by gravity on the pad, by spin', () => {
  assert.deepEqual(guessGyro(gyros(() => [0, 0, 0], { names: ['Pitch rate', 'Yaw rate', 'Roll rate'] })), { cols: [2, 0, 1], roll: 0, nose: 1, tilt: 0 });
  // Gravity along −Y on the pad: the Y axis points to the tail.
  const imu = gyros(() => [0, 0, 0], { extra: () => [0.1, -G, 0.2] });
  const g = guessGyro(imu);
  assert.deepEqual([g.roll, g.nose], [1, -1]);
  // No accelerometer: the gyro that turned many times (the spin), when the others turned little.
  const spun = guessGyro(gyros((t) => [t > 5 && t < 6 ? 20 : 0, t > 5 ? 400 : 0, 0], { names: ['wx', 'wy', 'wz'] }));
  assert.equal(spun.roll, 1);
  assert.equal(guessGyro({ columns: [{ q: 'altitude', unit: 'm' }], rows: [] }), null);
});

test('orientation from angles: OpenRocket\'s elevation, a flight computer\'s tilt and heading', () => {
  const or = { id: 'o', name: 'Sim', source: 'openrocket', columns: [orColumn('Vertical orientation (zenith)'), orColumn('Lateral orientation (azimuth)')], rows: [[0, Math.PI / 2, 0], [5, (75 * Math.PI) / 180, Math.PI / 2]] };
  const cfg = guessAngles(or);
  assert.deepEqual(cfg, { tilt: 0, heading: 1, roll: -1, elevation: true });
  const tr = angleTrack(or, cfg);
  const at5 = tiltOf(orientationAt(tr, 5));
  near(at5.tilt, 15, 1e-6);
  near(at5.heading, 90, 1e-6);
  near(tiltOf(orientationAt(tr, 2.5)).tilt, 7.5, 0.1, 'between samples');
  const fc = { id: 'f', name: 'FC', columns: [{ q: 'angle', unit: 'deg', name: 'Tilt' }, { q: 'angle', unit: 'deg', name: 'Roll angle' }], rows: [[0, 2, 0], [1, 12, 90]] };
  assert.deepEqual(guessAngles(fc), { tilt: 0, heading: -1, roll: 1, elevation: false });
  near(tiltOf(orientationAt(angleTrack(fc, guessAngles(fc)), 1)).tilt, 12, 1e-6);
  assert.equal(guessAngles({ columns: [{ q: 'altitude', unit: 'm' }] }), null);
  near(tiltOf(qAxis(1, 0, 0, Math.PI / 6)).tilt, 30, 1e-9);
});

test('the motor\'s sound: a loud, lasting roar, not beeps, a clap or a voice', () => {
  const rate = 8000;
  const r = rng(3);
  const samples = new Float32Array(rate * 10);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    let x = 0.003 * r(); // wind
    if (t > 1 && t < 3.5 && t % 0.5 < 0.08) x += 0.05 * Math.sin(2 * Math.PI * 2000 * t); // the countdown's beeps
    if (t > 2.2 && t < 2.24) x += 0.6 * r(); // a clap
    if (t > 6 && t < 8) x += 0.4 * r() * 2; // the motor
    samples[i] = x;
  }
  const env = loudness(samples, rate, 0.01);
  assert.equal(env.length, 1000);
  const found = soundStarts(env, 0.01);
  assert.ok(found.length >= 1);
  near(found[0].t, 6, 0.02, 'the motor lights');
  assert.ok(found[0].rise >= 20);
  assert.deepEqual(soundStarts(new Float32Array(500).fill(0.01)), [], 'nothing in a steady hum');
  assert.deepEqual(soundStarts(new Float32Array(0)), []);
});

test('predictions matched to the flight: same kind and unit, the closest name', () => {
  const ds = [
    { id: 'm', name: 'Altimeter', source: 'entered', columns: [{ q: 'altitude', unit: 'm', name: 'Altitude' }, { q: 'velocity', unit: 'm/s', name: 'Velocity' }, { q: 'acceleration', unit: 'm/s²', name: 'Vertical acceleration' }], rows: [[0, 0, 0, 0], [1, 1, 1, 1]] },
    { id: 'p', name: 'Sim', source: 'openrocket', columns: ['Altitude above sea level', 'Altitude', 'Total velocity', 'Vertical velocity', 'Total acceleration', 'Vertical acceleration'].map(orColumn), rows: [[0, 0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 1, 1, 1]] },
  ];
  const s = seriesOf(ds);
  const of = (key) => s.find((x) => x.key === key);
  assert.equal(bestPrediction(of('m:0'), s).name, 'Altitude');
  assert.equal(bestPrediction(of('m:1'), s).name, 'Vertical velocity');
  assert.equal(bestPrediction(of('m:2'), s).name, 'Vertical acceleration');
  const imperial = seriesOf([ds[0]], 'imperial');
  assert.equal(bestPrediction(imperial[0], [...imperial, ...seriesOf([ds[1]], 'metric')]), null, 'not across units');
  assert.equal(bestPrediction(null, s), null);
});

test('suggested gauges and graphs fit the frame, landscape or portrait, and never overlap', () => {
  const ds = [flight(), { ...flight({ lift: 0 }), id: 'p', name: 'Sim', source: 'openrocket' }];
  const s = seriesOf(ds);
  const tracks = new Map([['imu', { ds: 'imu', predicted: false }]]);
  for (const [W, H] of [[1920, 1080], [1080, 1920], [1000, 1000]]) {
    const ws = suggestWidgets(s, tracks, W / H);
    assert.deepEqual(ws.map((w) => w.type), ['clock', 'compare', 'gauge', 'readout', 'attitude'], `${W}×${H}`);
    const compare = ws.find((w) => w.type === 'compare');
    assert.deepEqual([compare.series, compare.pred], ['alt:2', 'p:2']);
    const rects = ws.map((w) => widgetRect(w, W, H));
    for (const r of rects) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= W + 0.5 && r.y + r.h <= H + 0.5, `${W}×${H} inside`);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const [a, b] = [rects[i], rects[j]];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        assert.ok(!overlap, `${W}×${H}: ${ws[i].type} and ${ws[j].type} overlap`);
      }
    }
  }
  // Only a column of something else: the clock and a graph of it.
  const other = seriesOf([{ id: 'x', name: 'Bench', columns: [{ q: 'custom', unit: 'N', name: 'Thrust' }], rows: [[0, 1], [1, 2]] }]);
  assert.deepEqual(suggestWidgets(other, new Map()).map((w) => w.type), ['clock', 'graph']);
  assert.deepEqual(suggestWidgets([], new Map()).map((w) => w.type), ['clock'], 'no data: just the clock');
  for (const k of Object.keys(WIDGETS)) assert.ok(WIDGETS[k].aspect > 0 && WIDGETS[k].size > 0);
});
