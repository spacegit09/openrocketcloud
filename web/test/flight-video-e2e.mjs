// End-to-end check of the Logbook's flight video in the browser: headless Chrome opens a logbook
// (through Vite, the logbooks function answered here by the real rules over an in-memory Base44)
// with an altimeter's data (altitude, acceleration, gyros), an OpenRocket simulation and test
// videos made with ffmpeg: a rocket lifting off 4.0 s in, with countdown beeps and then the
// motor's roar from 4.0 s, and the same video turned to portrait by its rotation metadata. It
// syncs by sound, checks the gauges, the prediction vs reality graph and the orientation, keeps
// the settings, makes MP4s and reads them back with ffprobe. Screenshots go to test/out/.
//   node test/flight-video-e2e.mjs        (needs ffmpeg and Google Chrome)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';
import { billingApi, OPEN_ACTIONS, requirePlan } from '../base44/shared/billing.js';
import { logbooksApi } from '../base44/shared/logbooks.js';
import { sealer } from '../base44/shared/sealed.js';
import { fakeDb } from './fake-base44.mjs';
import { altimeter, ff, launchVideo, simulation } from './flight-video-demo.mjs';

const WEB = 5193;
const out = join(import.meta.dirname, 'out');
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'orc-fv-'));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ the test videos

const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,duration:stream_side_data=rotation', '-of', 'json', file]).toString()).streams;
const LAUNCH = join(tmp, 'launch.mp4');
const PORTRAIT = join(tmp, 'portrait.mp4');
launchVideo(LAUNCH);
ff('-display_rotation:v:0', '90', '-i', LAUNCH, '-c', 'copy', PORTRAIT);
const files = new Map([['private/launch.mp4', readFileSync(LAUNCH)], ['private/portrait.mp4', readFileSync(PORTRAIT)]]);

// ------------------------------------------------------------------ Base44, here

const db = fakeDb(['Design', 'Motor', 'SavedFlight', 'MotorDesign', 'Logbook', 'SealedPart', 'User', 'Account', 'Purchase', 'Group']);
const s = sealer(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
const users = new Map();
async function person(email) {
  const u = await db.User.create({ email, full_name: email.split('@')[0], role: 'user' });
  const user = { ...u, created_date: new Date().toISOString().replace('Z', '') };
  users.set(email, user);
  return user;
}
const files_ = { sign: async (uri) => (files.has(uri) ? `http://localhost:${WEB}/__media/${encodeURIComponent(uri)}` : null) };
const ctxOf = (user) => ({ db, s, me: { id: user.id, email: user.email, name: user.full_name, created: user.created_date, role: user.role }, files: files_, paddle: null, paddleToken: null });
async function call(user, body, fn = 'logbooks') {
  const ctx = ctxOf(user);
  try {
    if (fn === 'billing') return { status: 200, json: await billingApi(ctx, body) };
    await requirePlan(ctx, String(body?.action ?? ''), OPEN_ACTIONS.logbooks, { full: true });
    return { status: 200, json: await logbooksApi(ctx, body) };
  } catch (e) {
    if (e.status) return { status: e.status, json: { error: e.message, ...(e.code ? { code: e.code } : {}) } };
    console.error(e);
    return { status: 500, json: { error: 'Something went wrong. Please try again.' } };
  }
}

const pilot = await person('pilot@example.com');
const viewer = await person('viewer@example.com');
const api = async (user, body) => {
  const r = await call(user, body);
  if (r.status !== 200) throw new Error(`${body.action}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};
const book = await api(pilot, { action: 'create', title: 'Flight video test', details: { date: '2026-12-06' } });
await api(pilot, { action: 'addDataset', id: book.id, dataset: altimeter() });
await api(pilot, { action: 'addDataset', id: book.id, dataset: simulation() });
const added = await api(pilot, { action: 'addMedia', id: book.id, item: { kind: 'video', file_uri: 'private/launch.mp4', name: 'launch.mp4', type: 'video/mp4', size: files.get('private/launch.mp4').length, duration: 12, w: 1280, h: 720 } });
await api(pilot, { action: 'addMedia', id: book.id, item: { kind: 'video', file_uri: 'private/portrait.mp4', name: 'portrait.mp4', type: 'video/mp4', size: files.get('private/portrait.mp4').length, duration: 12, w: 720, h: 1280 } });
await api(pilot, { action: 'share', id: book.id, members: [{ email: viewer.email, role: 'viewer' }] });
const launchId = added.added;
let uploads = 0;

// ------------------------------------------------------------------ the browser

const vite = await createServer({ root: join(import.meta.dirname, '..'), server: { port: WEB, strictPort: true }, logLevel: 'warn' });
await vite.listen();
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  userDataDir: mkdtempSync(join(tmpdir(), 'orc-fv-chrome-')),
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const pageErrors = [];

async function open(path, email, { width = 1440, height = 900 } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  page.on('pageerror', (e) => pageErrors.push(`${path}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) pageErrors.push(`console: ${m.text()}`);
  });
  page.on('dialog', (d) => d.accept());
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = new URL(req.url());
    try {
      if (/leaningtech\.com$/.test(url.host) || url.pathname.startsWith('/or/')) return req.respond({ status: 404, body: '' });
      if (url.host === `localhost:${WEB}` && url.pathname.startsWith('/__media/')) {
        const body = files.get(decodeURIComponent(url.pathname.slice('/__media/'.length)));
        if (!body) return req.respond({ status: 404, body: '' });
        return req.respond({ status: 200, contentType: 'video/mp4', headers: { 'Access-Control-Allow-Origin': '*', 'Content-Length': String(body.length) }, body });
      }
      if (url.host === `localhost:${WEB}` && url.pathname.startsWith('/api/')) {
        const user = users.get(email);
        if (/\/entities\/User\/me$/.test(url.pathname)) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(user) });
        if (/UploadPrivateFile$/.test(url.pathname)) {
          const uri = `private/upload-${++uploads}.mp4`;
          files.set(uri, files.get('private/launch.mp4'));
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ file_uri: uri }) });
        }
        const fn = url.pathname.match(/\/functions\/(logbooks|billing)$/)?.[1];
        if (fn) {
          const r = await call(user, JSON.parse(req.postData() || '{}'), fn);
          return req.respond({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.json) });
        }
        return req.respond({ status: 200, contentType: 'application/json', body: '{}' });
      }
      return req.continue();
    } catch (e) {
      console.error('interception failed', e);
      return req.abort();
    }
  });
  await page.evaluateOnNewDocument(() => localStorage.setItem('base44_access_token', 'e2e-token'));
  await page.goto(`http://localhost:${WEB}${path}`, { waitUntil: 'domcontentloaded' });
  return page;
}

async function waitText(page, sel, pattern, timeout = 20_000) {
  try {
    await page.waitForFunction((sel, src) => [...document.querySelectorAll(sel)].some((el) => new RegExp(src).test(el.innerText)), { timeout, polling: 100 }, sel, pattern.source);
  } catch {
    const seen = await page.$$eval(sel, (els) => els.map((e) => e.innerText.slice(0, 300)).join(' | ')).catch(() => '');
    throw new Error(`waiting for ${sel} ${pattern}; it shows: ${seen.replace(/\s+/g, ' ')}`);
  }
}
async function clickText(page, sel, pattern) {
  const ok = await page.evaluate((sel, src) => {
    const el = [...document.querySelectorAll(sel)].find((x) => new RegExp(src).test(x.innerText) && !x.disabled);
    el?.click();
    return Boolean(el);
  }, sel, pattern.source);
  if (!ok) throw new Error(`nothing to click: ${sel} ${pattern}`);
}
const shot = (page, name) => page.screenshot({ path: join(out, `flight-video-${name}.png`) });

/** The flight video editor of the logbook's `n`th video, open and ready. */
async function editor(page, n = 0) {
  await page.waitForSelector('.lb-tile button.lb-fv', { timeout: 20_000 });
  await page.evaluate((n) => document.querySelectorAll('.lb-tile button.lb-fv')[n].click(), n);
  await page.waitForSelector('dialog.fv-dialog[open]');
  await page.waitForFunction(() => document.querySelector('.fv-cover')?.hidden === true, { timeout: 30_000 });
  await sleep(300);
}
/** Shows video time `t` (typed into the liftoff box? no: by the seek bar). */
async function showAt(page, t) {
  await page.evaluate((t) => {
    const seek = document.querySelector('.fv-seek');
    const v = document.querySelector('.fv-stage video');
    seek.value = String(t / v.duration);
    seek.dispatchEvent(new Event('input'));
  }, t);
  await page.waitForFunction((t) => Math.abs(document.querySelector('.fv-stage video').currentTime - t) < 0.05, {}, t);
  await sleep(400);
}
/** How much of the overlay canvas is painted in a box (fractions of it). */
const painted = (page, [x0, y0, x1, y1]) => page.evaluate((x0, y0, x1, y1) => {
  const c = document.querySelector('.fv-overlay');
  const d = c.getContext('2d').getImageData(Math.round(x0 * c.width), Math.round(y0 * c.height), Math.max(1, Math.round((x1 - x0) * c.width)), Math.max(1, Math.round((y1 - y0) * c.height))).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++;
  return n / (d.length / 4);
}, x0, y0, x1, y1);
/** The MP4 the editor made, saved to a file. */
async function savedMp4(page, name) {
  const b64 = await page.evaluate(async () => {
    const a = [...document.querySelectorAll('.fv-result a')].find((x) => /Download/.test(x.innerText));
    const buf = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = join(tmp, name);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  return file;
}
/** A frame of a video as raw RGB (ffmpeg, turned upright as players show it). */
function frameRgb(file, t, w, hgt) {
  return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${hgt}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
}
const meanDiff = (a, b, w, [x0, y0, x1, y1]) => {
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) {
    sum += Math.abs(a[(y * w + x) * 3 + c] - b[(y * w + x) * 3 + c]);
    n++;
  }
  return sum / n;
};

const results = [];
async function check(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push(`PASS ${name}`);
    log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    results.push(`FAIL ${name}: ${e.message.split('\n')[0]}`);
    log(`FAIL ${name}: ${e.stack}`);
    const pages = (await browser.pages()).filter((p) => p.url().startsWith('http'));
    for (const [i, p] of pages.entries()) await p.screenshot({ path: join(out, `flight-video-fail-${i}.png`) }).catch(() => {});
  }
  for (const p of (await browser.pages()).filter((x) => x.url().startsWith('http'))) await p.close().catch(() => {});
}

// ------------------------------------------------------------------ the checks

await check('the logbook takes gyro data, and offers a flight video on its videos', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, pilot.email);
  await waitText(page, '.lb-dataset', /Gyro X \(deg\/s\)/);
  await waitText(page, '.lb-chart', /Rotation rate/);
  const buttons = await page.$$eval('.lb-tile button.lb-fv', (b) => b.map((x) => x.innerText.trim()));
  assert.deepEqual(buttons, ['Make a flight video', 'Make a flight video']);
  // Entering data: the gyro's three columns, in order.
  await clickText(page, 'button', /Add flight data/);
  await page.waitForSelector('dialog .lb-cols');
  await page.evaluate(() => [...document.querySelectorAll('dialog .lb-col label.check')].find((l) => /Gyro/.test(l.innerText)).querySelector('input').click());
  await waitText(page, 'dialog .lb-order', /Gyro Z \(deg\/s\)/);
  const order = await page.$$eval('dialog .lb-order li', (li) => li.map((x) => x.innerText));
  assert.deepEqual(order, ['Time (s)', 'Altitude (m)', 'Gyro X (deg/s)', 'Gyro Y (deg/s)', 'Gyro Z (deg/s)']);
});

await check('the editor opens with a layout made from the data, and hears the motor at 4.0 s', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, pilot.email);
  await editor(page, 0);
  await clickText(page, '.fv-tabs button', /Gauges and graphs/);
  const items = await page.$$eval('.fv-item b', (b) => b.map((x) => x.innerText));
  for (const want of ['Flight clock', 'Prediction vs reality', 'Gauge', 'Number', 'Orientation']) assert.ok(items.includes(want), `${want} in ${items}`);
  await clickText(page, '.fv-tabs button', /^Sync$/);
  await waitText(page, '.fv-side', /Found at (4\.9[89]\d|5\.0[0-2]\d) s, where the acceleration rises/);
  await waitText(page, '.fv-t', /Not synced yet/);
  await clickText(page, '.fv-side button', /Listen for the motor/);
  await page.waitForSelector('.fv-cands button.on', { timeout: 30_000 });
  const lift = await page.$eval('input[aria-label="Liftoff in the video"]', (i) => i.value);
  const t = Number(lift.split(':')[1]);
  assert.ok(Math.abs(t - 4.0) <= 0.03, `heard at ${lift}`);
  // Every time box is wide enough to read, whatever buttons are beside it.
  const narrow = await page.$$eval('.fv-side input:not([type="checkbox"]):not([type="radio"]):not([type="range"])', (all) => all.filter((i) => i.offsetParent && i.getBoundingClientRect().width < 80).map((i) => i.getAttribute('aria-label') ?? i.type));
  assert.deepEqual(narrow, [], 'squeezed inputs');
  // The beeps before it are not taken for the motor.
  const cands = await page.$$eval('.fv-cands button', (b) => b.map((x) => x.innerText));
  assert.match(cands[0], /^0:0(3\.9[7-9]|4\.0[0-3])/);
  await showAt(page, 5.0);
  await waitText(page, '.fv-t', /T\+ 0:01\.0/);
  // Gauges drawn: the clock (top left), the graph (bottom left), the gauge (bottom right).
  assert.ok(await painted(page, [0.03, 0.04, 0.2, 0.15]) > 0.5, 'clock');
  assert.ok(await painted(page, [0.05, 0.65, 0.3, 0.9]) > 0.5, 'graph');
  assert.ok(await painted(page, [0.85, 0.6, 0.95, 0.9]) > 0.3, 'gauge');
  assert.ok(await painted(page, [0.45, 0.4, 0.55, 0.6]) < 0.01, 'the middle stays clear');
  await shot(page, 'synced');
  // The camera 343 m away: the sound arrived 1 s late.
  await page.$eval('input[aria-label="Camera distance from the pad (m)"]', (i) => {
    i.value = '343';
    i.dispatchEvent(new Event('change'));
  });
  await waitText(page, '.fv-side', /the sound arrives 1(\.00)? s late/);
  const later = await page.$eval('input[aria-label="Liftoff in the video"]', (i) => i.value);
  assert.ok(Math.abs(Number(later.split(':')[1]) - 3.0) <= 0.03, later);
  await page.$eval('input[aria-label="Camera distance from the pad (m)"]', (i) => {
    i.value = '';
    i.dispatchEvent(new Event('change'));
  });
  await waitText(page, '.fv-save', /Saved/);
});

await check('frames step one at a time, and Liftoff is here marks the frame shown', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, pilot.email);
  await editor(page, 0);
  // Kept from before: liftoff at about 4.0 s, and the video opens a second before it.
  const kept = await page.$eval('input[aria-label="Liftoff in the video"]', (i) => i.value);
  assert.ok(Math.abs(Number(kept.split(':')[1]) - 4.0) <= 0.03, kept);
  await showAt(page, 2.0);
  const before = await page.evaluate(() => document.querySelector('.fv-stage video').currentTime);
  await page.click('button[aria-label="One frame on"]');
  await sleep(300);
  await page.click('button[aria-label="One frame on"]');
  await sleep(300);
  const after = await page.evaluate(() => document.querySelector('.fv-stage video').currentTime);
  assert.ok(Math.abs(after - before - 2 / 30) < 0.02, `${before} -> ${after}`);
  await clickText(page, '.fv-side button', /Liftoff is here/);
  const marked = await page.$eval('input[aria-label="Liftoff in the video"]', (i) => i.value);
  assert.equal(marked, `0:0${after.toFixed(2)}`);
  // Nudged a frame later, then back to the sound's.
  await clickText(page, '.fv-side button', /\+1 frame/);
  const nudged = await page.$eval('input[aria-label="Liftoff in the video"]', (i) => i.value);
  assert.ok(Math.abs(Number(nudged.split(':')[1]) - after - 1 / 30) < 0.006, nudged);
  await page.$eval('input[aria-label="Liftoff in the video"]', (i) => {
    i.value = '0:04.00';
    i.dispatchEvent(new Event('change'));
  });
  await waitText(page, '.fv-save', /Saved/);
});

await check('slow motion: a second moment sets the video\'s speed', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, pilot.email);
  await editor(page, 0);
  await page.select('select[aria-label="The video\'s speed"]', '0.25');
  await showAt(page, 8.0); // 4 s of slow motion after liftoff: 1 s of flight
  await waitText(page, '.fv-t', /T\+ 0:01\.0/);
  await page.select('select[aria-label="The video\'s speed"]', 'two');
  await page.select('select[aria-label="The second moment"]', 'burnout');
  await page.$eval('input[aria-label="The second moment in the video"]', (i) => {
    i.value = '0:08.80'; // burnout (1.2 s into the flight) seen 4.8 s after liftoff
    i.dispatchEvent(new Event('change'));
  });
  await waitText(page, '.fv-side', /The data runs 0\.2\d\d× as fast as the video \(slow motion\)/);
  await page.select('select[aria-label="The video\'s speed"]', '1');
  await waitText(page, '.fv-save', /Saved/);
  await showAt(page, 5.0);
  await waitText(page, '.fv-t', /T\+ 0:01\.0/);
});

await check('widgets: added, set, dragged; prediction vs reality and orientation drawn', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, pilot.email);
  await editor(page, 0);
  await clickText(page, '.fv-tabs button', /Gauges and graphs/);
  await clickText(page, '.fv-item', /Prediction vs reality/);
  const pred = await page.$eval('select[aria-label="The prediction"]', (s) => s.selectedOptions[0].innerText);
  assert.match(pred, /Altitude \(m\)/);
  await clickText(page, '.fv-item', /Orientation/);
  await waitText(page, '.fv-settings', /Gyro drift on the pad taken off/);
  const axes = await page.$$eval('.fv-gyro select', (s) => s.map((x) => x.selectedOptions[0].innerText));
  assert.deepEqual(axes, ['Gyro X', 'Gyro Y', 'Gyro Z']);
  // 8°/s about X for 3 s: about 24° of tilt once it is over (drawn: compare with nothing drawn).
  await showAt(page, 8.0);
  await shot(page, 'orientation');
  // A bar of the tilt worked out from the gyros.
  const items = await page.$$eval('.fv-item', (x) => x.length);
  await clickText(page, '.fv-add button', /Bar/);
  assert.equal(await page.$$eval('.fv-item', (x) => x.length), items + 1);
  const sel = 'select[aria-label="Data"]';
  const value = await page.$eval(sel, (s) => [...s.options].find((o) => /Tilt from vertical \(gyro\)/.test(o.innerText))?.value);
  assert.ok(value, 'the gyros\' tilt is a series');
  await page.select(sel, value);
  await waitText(page, '.fv-item.on', /Tilt from vertical \(gyro\)/);
  await waitText(page, '.fv-save', /Saved/);
  // Removed again.
  await page.evaluate(() => [...document.querySelectorAll('.fv-item')].pop().querySelector('button').click());
  await waitText(page, '.fv-save', /Saved/);
  assert.equal(await page.$$eval('.fv-item', (x) => x.length), items);
  const box = await page.$eval('.fv-overlay', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  // Drag the clock to the bottom middle.
  await page.mouse.move(box.x + box.w * 0.08, box.y + box.h * 0.08);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w * 0.45, box.y + box.h * 0.5, { steps: 6 });
  await page.mouse.up();
  await waitText(page, '.fv-save', /Saved/);
  assert.ok(await painted(page, [0.42, 0.46, 0.5, 0.56]) > 0.5, 'the clock moved to the middle');
  assert.ok(await painted(page, [0.03, 0.04, 0.12, 0.12]) < 0.05, 'and left the corner');
  await shot(page, 'widgets');
});

await check('an MP4 with the gauges on it, with its sound', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, pilot.email);
  await editor(page, 0);
  await clickText(page, '.fv-tabs button', /Export/);
  await clickText(page, '.fv-side button', /Make MP4/);
  await page.waitForSelector('.fv-result a', { timeout: 120_000 });
  const info = await page.$eval('.fv-result p', (p) => p.innerText);
  assert.match(info, /1280×720 · H\.264 · with sound/);
  const file = await savedMp4(page, 'made.mp4');
  const streams = probe(file);
  const v = streams.find((x) => x.codec_type === 'video');
  const a = streams.find((x) => x.codec_type === 'audio');
  assert.equal(v.codec_name, 'h264');
  assert.deepEqual([v.width, v.height], [1280, 720]);
  assert.ok(a, 'sound kept');
  assert.ok(Math.abs(Number(v.duration) - 12) < 0.2, `duration ${v.duration}`);
  // The gauges are on it, the rest is the video.
  const W = 320;
  const H = 180;
  const made = frameRgb(file, 5.0, W, H);
  const orig = frameRgb(LAUNCH, 5.0, W, H);
  assert.ok(meanDiff(made, orig, W, [80, 45, 240, 76]) < 6, 'the clear part is the video');
  assert.ok(meanDiff(made, orig, W, [Math.round(W * 0.42), Math.round(H * 0.46), Math.round(W * 0.5), Math.round(H * 0.56)]) > 20, 'the clock is drawn');
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '5', '-i', file, '-frames:v', '1', join(out, 'flight-video-mp4-frame.png')]);
  // Added to the logbook.
  await clickText(page, '.fv-result button', /Add to the logbook/);
  await waitText(page, '.fv-result button', /Added/, 30_000);
  await page.click('.fv-head button');
  await page.waitForFunction(() => document.querySelectorAll('.lb-tile button.lb-fv').length === 3);
});

await check('a part of the video, portrait by its rotation metadata, comes out upright', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, pilot.email);
  await editor(page, 1);
  const size = await page.evaluate(() => {
    const v = document.querySelector('.fv-stage video');
    return [v.videoWidth, v.videoHeight];
  });
  assert.deepEqual(size, [720, 1280]);
  await clickText(page, '.fv-tabs button', /Export/);
  for (const [label, value] of [['Start', '0:03.00'], ['End', '0:07.50']]) {
    await page.$eval(`input[aria-label="${label}"]`, (i, v) => {
      i.value = v;
      i.dispatchEvent(new Event('change'));
    }, value);
  }
  await waitText(page, '.fv-side', /0:04\.50 of video/);
  await clickText(page, '.fv-side button', /Make MP4/);
  await page.waitForSelector('.fv-result a', { timeout: 120_000 });
  const file = await savedMp4(page, 'portrait-made.mp4');
  const v = probe(file).find((x) => x.codec_type === 'video');
  assert.deepEqual([v.width, v.height], [720, 1280]);
  assert.ok(Math.abs(Number(v.duration) - 4.5) < 0.2, `duration ${v.duration}`);
  // The rocket where a player shows it in the original at the same moment (3.5 s: 0.5 s in).
  const W = 90;
  const H = 160;
  const made = frameRgb(file, 0.5, W, H);
  const orig = frameRgb(PORTRAIT, 3.5, W, H);
  assert.ok(meanDiff(made, orig, W, [0, Math.round(H * 0.35), W, Math.round(H * 0.65)]) < 8, 'upright, as filmed');
  await shot(page, 'portrait');
});

await check('a viewer can make the video but not change it', async () => {
  const page = await open(`/logbook.html?id=${book.id}`, viewer.email);
  await editor(page, 0);
  await waitText(page, '.fv-save', /View only/);
  const kept = await page.$eval('input[aria-label="Liftoff in the video"]', (i) => i.value);
  assert.ok(Math.abs(Number(kept.split(':')[1]) - 4.0) <= 0.03, kept);
  await clickText(page, '.fv-side button', /Liftoff is here/);
  await sleep(1500);
  const again = await api(pilot, { action: 'get', id: book.id });
  const f = again.media.find((m) => m.id === launchId).flight;
  assert.ok(Math.abs(f.sync.video - 4.0) <= 0.03, 'unchanged');
});

await check('a logbook without data: a flight clock from liftoff in the video', async () => {
  const bare = await api(pilot, { action: 'create', title: 'No data' });
  await api(pilot, { action: 'addMedia', id: bare.id, item: { kind: 'video', file_uri: 'private/launch.mp4', name: 'launch.mp4', type: 'video/mp4', size: 1, duration: 12 } });
  const page = await open(`/logbook.html?id=${bare.id}`, pilot.email);
  await editor(page, 0);
  await waitText(page, '.fv-side', /This logbook has no flight data yet/);
  await showAt(page, 4.0);
  await clickText(page, '.fv-side button', /Liftoff is here/);
  await showAt(page, 6.5);
  await waitText(page, '.fv-t', /T\+ 0:02\.5/);
  assert.ok(await painted(page, [0.03, 0.04, 0.2, 0.15]) > 0.5, 'clock');
});

log(pageErrors.length ? `Page errors:\n${pageErrors.join('\n')}` : 'No page errors.');
await browser.close();
await vite.close();
console.log(`\nFLIGHT-VIDEO ${results.filter((r) => r.startsWith('PASS')).length}/${results.length} ${results.every((r) => r.startsWith('PASS')) ? 'PASS' : 'FAIL'}`);
for (const r of results) console.log(r);
process.exit(results.every((r) => r.startsWith('PASS')) && !pageErrors.length ? 0 : 1);
