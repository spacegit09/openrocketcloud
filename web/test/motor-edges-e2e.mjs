// Edge cases of the motor designer (motor.html) in headless Chrome, through the page as people use
// it, with the backend functions answered here by their real code (as test/motor-e2e.mjs does):
//   - what a cell can be given: formulas, decimal commas, thousands, bad text, nothing, zero,
//     negatives, fractions where whole numbers belong, and more than METEOR allows;
//   - each grain shape's limits, and every error JSRM gives for them, in the site's words (never
//     JSRM's own text), with the grain still drawn while it cannot be worked out;
//   - the throat, the nozzle, the settings, a motor too small or too big for any class;
//   - each worksheet, the title, saving and opening again, the motor file, and "Use in OpenRocket"
//     twice and in a hurry (one custom motor, the old one replaced);
//   - the list of motors (search, duplicate, rename, delete), leaving with changes, a phone's
//     screen and dark mode;
//   - a cell being typed (half a formula, emptied) says nothing until it is a number or left; the
//     title line follows the propellant; a throat of one's own starts as the worked-out one;
//   - Casing Design (Nakka's CASING.XLS): the casing suggested, its limits and cautions, the motor's
//     pressure checked against it on every sheet, and its diameters and pressure carried into the motor.
// Screenshots go to test/out/ (motor-edge-*.png).
//   node test/motor-edges-e2e.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';
import { designsApi, motorDesignsApi, motorsApi } from '../base44/shared/api.js';
import { billingApi, OPEN_ACTIONS, requirePlan } from '../base44/shared/billing.js';
import { readMotor, readMotorDesign, sealer } from '../base44/shared/sealed.js';
import { readMotorFile } from '../../server/src/motors.js';
import { casingResult, suggestedCasing } from '../src/motor/casing.js';
import { closureDesign, closureInputs, defaultClosure } from '../src/motor/closure.js';
import { guardDevReloads } from './dev-reload-guard.mjs';
import { fakeDb } from './fake-base44.mjs';

const WEB = 5196;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = join(import.meta.dirname, 'out');
mkdirSync(out, { recursive: true });
const downloads = mkdtempSync(join(tmpdir(), 'orc-eng-'));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

const db = fakeDb(['Design', 'Motor', 'SavedFlight', 'MotorDesign', 'Logbook', 'SealedPart', 'User', 'Account', 'Purchase', 'Group']);
const s = sealer(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
const APIS = { designs: designsApi, motors: motorsApi, motorDesigns: motorDesignsApi, billing: billingApi };
const u = await db.User.create({ email: 'edge@example.com', full_name: 'Eddie Edge', role: 'user' });
db.User.rows.get(u.id).created_date = '2026-03-02T09:15:00.000000'; // from before plans: free
const user = { ...u, created_date: '2026-03-02T09:15:00.000000' };

async function call(name, body) {
  const me = { id: user.id, email: user.email, name: user.full_name, created: user.created_date, role: user.role };
  const ctx = { db, s, me, paddle: null, paddleToken: null, files: { sign: async () => null } };
  try {
    if (OPEN_ACTIONS[name]) await requirePlan(ctx, String(body?.action ?? ''), OPEN_ACTIONS[name], { full: name === 'motorDesigns' });
    return { status: 200, json: await APIS[name](ctx, body) };
  } catch (e) {
    if (e.status) return { status: e.status, json: { error: e.message } };
    console.error(name, e);
    return { status: 500, json: { error: 'Something went wrong.' } };
  }
}

const vite = await createServer({ root: join(import.meta.dirname, '..'), server: { port: WEB, strictPort: true }, logLevel: 'warn' });
await vite.listen();
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  userDataDir: mkdtempSync(join(tmpdir(), 'orc-motor-edges-')),
});
const problems = [];
let failed = false;

async function open(path, viewport = { width: 1360, height: 980 }) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  page.on('pageerror', (e) => problems.push(`${path}: ${e.message}`));
  guardDevReloads(page, path); // leaving a page with changes, between checks: "leave"
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|404/.test(m.text())) problems.push(`${path} console: ${m.text().slice(0, 200)}`);
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = new URL(req.url());
    try {
      if (url.host === `localhost:${WEB}` && url.pathname.startsWith('/api/')) {
        if (/\/entities\/User\/me$/.test(url.pathname)) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(user) });
        const fn = url.pathname.match(/\/functions\/(\w+)$/)?.[1];
        if (fn && APIS[fn]) {
          const r = await call(fn, JSON.parse(req.postData() || '{}'));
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

async function check(name, fn) {
  try {
    await fn();
    log('ok  ', name);
  } catch (e) {
    failed = true;
    log('FAIL', name, '-', e.message);
  }
}

// ------------------------------------------------------------------ the workbook, as people use it

const finished = (page) => page.$eval('#status', (el) => Number(el.dataset.calculations ?? 0));
/** After `act` (on the page), the next calculation's outcome. */
async function next(page, act) {
  const before = await finished(page);
  await act();
  await page.waitForFunction((n) => {
    const el = document.querySelector('#status');
    return Number(el.dataset.calculations ?? 0) > n && el.dataset.kind !== 'busy';
  }, { timeout: 240_000, polling: 200 }, before);
  return page.evaluate(() => ({
    kind: document.querySelector('#status').dataset.kind,
    status: document.querySelector('#status').textContent,
    error: document.querySelector('#wb-error:not([hidden])')?.textContent ?? '',
    drawn: !!document.querySelector('.wb-grain svg'),
  }));
}
/** Cells given values at once, as people do (inputs typed in and left, drop-downs chosen). */
const setCells = (page, changes) => page.evaluate((changes) => {
  for (const [label, v] of changes) {
    const el = document.querySelector(`[aria-label="${label}"]`);
    if (!el) throw new Error(`no cell ${label}`);
    el.value = v;
    if (el.tagName !== 'SELECT') el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
}, changes);
/** Cells given values, then the calculation. */
const edit = (page, changes) => next(page, () => setCells(page, changes));
const values = (page, labels) => page.evaluate((labels) => labels.map((l) => document.querySelector(`[aria-label="${l}"]`)?.value), labels);
/**
 * A design (Motor Design, Casing Design, Bolted Closure: at the top; Bolted Closure on its own sheet,
 * which has that name at the bottom too), or a sheet at the bottom: the one shown now (Bolted
 * Closure's), else one of Motor Design's worksheets.
 */
const tab = (page, label) => page.evaluate((label) => {
  const views = [...document.querySelectorAll('#views button')];
  const top = views.find((b) => b.textContent === label);
  const bottom = () => [...document.querySelectorAll('#tabs button')].find((b) => b.textContent === label);
  if (top) {
    top.click();
    if (!document.querySelector('#tabs').hidden) bottom()?.click();
    return;
  }
  if (!document.querySelector('#tabs').hidden && bottom()) return bottom().click();
  views.find((b) => b.dataset.view === 'motor').click();
  bottom().click();
}, label);
const shape = (page, type) => edit(page, [['grain.type', type]]);
/** A new motor (SRM_2023's example), worked out: each check starts from it. */
async function fresh(page) {
  await page.goto(`http://localhost:${WEB}/motor.html?new`, { waitUntil: 'domcontentloaded' });
  const r = await next(page, async () => {});
  assert.equal(r.kind, 'ok', r.error);
  return r;
}
const RAW = /should be|Exception|java\.|Combution|NaN|undefined|no burning area/;

/** A change that cannot work: its error, in the site's words, with the grain still drawn; then undone. */
async function refused(page, changes, want) {
  const labels = changes.map(([l]) => l);
  const before = await values(page, labels);
  const r = await edit(page, changes);
  assert.equal(r.kind, 'error', `${JSON.stringify(changes)}: ${r.status}`);
  assert.match(r.error, want, JSON.stringify(changes));
  assert.doesNotMatch(r.error, RAW, `JSRM's own words: ${r.error}`);
  const back = await edit(page, labels.map((l, i) => [l, before[i]]));
  assert.equal(back.kind, 'ok', `undoing ${JSON.stringify(changes)}: ${back.error}`);
  return r;
}

/** A change that works out. */
async function accepted(page, changes) {
  const r = await edit(page, changes);
  assert.equal(r.kind, 'ok', `${JSON.stringify(changes)}: ${r.error}`);
  return r;
}

const clickText = (page, sel, re) => page.evaluate((sel, src) => {
  const b = [...document.querySelectorAll(sel)].find((x) => new RegExp(src).test(x.textContent));
  if (!b) throw new Error(`nothing matches ${src} in ${sel}`);
  b.click();
}, sel, re.source);
const dialogOpen = (page, re) => page.waitForFunction((src) => [...document.querySelectorAll('dialog[open] header')].some((x) => new RegExp(src).test(x.textContent)), { timeout: 20_000 }, re.source);

try {
  const page = await open('/motor.html?new');
  const first = await next(page, async () => {});
  await check('a new motor is worked out (SRM_2023\'s example)', async () => {
    assert.equal(first.kind, 'ok', first.error);
    assert.match(first.status, /^L1729 ·/);
  });

  await check('cells: formulas as in Excel, decimal commas and thousands, and nothing guessed', async () => {
    await fresh(page);
    let r = await accepted(page, [['chamber.length', '=25.4*18.5']]); // 469.9 mm
    assert.match(r.status, /^L\d+ ·/);
    await accepted(page, [['chamber.length', '470']]);
    await accepted(page, [['settings.densityRatio', '0,95']]); // a decimal comma
    await accepted(page, [['chamber.length', '1,470.0']]); // thousands
    await accepted(page, [['chamber.length', '470']]);
    for (const bad of ['abc', '1,200', '=1/0', '=25,4*2', '']) {
      r = await refused(page, [['chamber.length', bad]], /Enter the chamber length/);
    }
    // A bad cell is shaded, as SRM's would be.
    await setCells(page, [['chamber.length', 'abc']]);
    assert.equal(await page.$eval('[aria-label="chamber.length"]', (el) => el.classList.contains('bad')), true);
    await accepted(page, [['chamber.length', '470']]);
    // A formula shows its result once the cell is left.
    await page.$eval('[aria-label="chamber.diameter"]', (el) => { el.focus(); el.select(); });
    await next(page, async () => {
      await page.keyboard.type('=25.4*3');
      await page.keyboard.press('Tab');
    });
    assert.equal(await page.$eval('[aria-label="chamber.diameter"]', (el) => el.value), '76.2'); // as Excel shows it
    // ...and still once the sheet is drawn again (another tab, then back): not 76.19999999999999.
    for (const label of ['Pressure', 'Data and Kn']) {
      await page.evaluate((label) => [...document.querySelectorAll('#tabs button')].find((b) => b.textContent.trim().startsWith(label)).click(), label);
    }
    assert.equal(await page.$eval('[aria-label="chamber.diameter"]', (el) => el.value), '76.2');
    await accepted(page, [['chamber.diameter', '75']]);
  });

  await check('the hollow cylinder (BATES): its limits, in the site\'s words', async () => {
    await fresh(page);
    await refused(page, [['chamber.diameter', '0']], /Enter the chamber diameter/);
    await refused(page, [['chamber.diameter', '-75']], /Enter the chamber diameter/);
    await refused(page, [['grain.segments', '2.5']], /whole number from 1 to 100/);
    await refused(page, [['grain.segments', '101']], /whole number from 1 to 100/);
    await refused(page, [['grain.segments', '0']], /Enter the number of segments/);
    await refused(page, [['grain.coreDiameter', '-20']], /Enter the core diameter/);
    await refused(page, [['grain.coreDiameter', '70']], /core must be narrower than the grain/);
    await refused(page, [['grain.outerDiameter', '80']], /grain is wider than the chamber/);
    await refused(page, [['grain.segmentLength', '200']], /grain is longer than the chamber/);
    await refused(page, [['grain.outer', 'inhibited'], ['grain.core', 'inhibited']], /Leave the core or the outer surface exposed/);
    await refused(page, [['settings.densityRatio', '1.2']], /density ratio is between 0 and 1/);
    await refused(page, [['settings.nozzleErosion', '-1']], /erosion is 0 or more/);
  });

  await check('the throat as given, and pressures beyond the burn rate data', async () => {
    await fresh(page);
    let r = await accepted(page, [['throat.mode', 'diameter']]); // the throat SRM's example works out, kept
    await refused(page, [['throat.diameter', '']], /Enter the throat diameter/);
    await refused(page, [['throat.diameter', '25']], /throat is wider than the grain’s core/);
    // Beyond the burn rate data (KNDX's ends at 11.2 MPa), JSRM goes on as SRM does: worked out, with a warning.
    r = await edit(page, [['throat.diameter', '4']]);
    assert.equal(r.kind, 'warn', r.status);
    assert.match(r.status, /pressure beyond the burn rate data/);
    assert.match(r.error, /^Warning: The peak chamber pressure \(2\d\d\.\d MPa\) is beyond KNDX’s measured burn rate data \(up to 11\.2 MPa\)/);
    r = await accepted(page, [['throat.diameter', '16.79']]);
    assert.equal(r.error, '', 'no warning within the data');
    await refused(page, [['throat.diameter', '0']], /Enter the throat diameter/);
    await edit(page, [['throat.mode', 'target']]);
    // Every target: worked out, or, for low ones (a low Kn: a wide throat), said why not and what to change.
    const refusedTargets = [];
    for (const target of await page.$$eval('[aria-label="throat.target"] option', (o) => o.map((x) => x.value))) {
      r = await edit(page, [['throat.target', target]]);
      if (r.kind === 'error') {
        assert.match(r.error, /throat that gives this target pressure \([\d.]+ mm\) is wider than the grain’s core \(20\.00 mm\)\. Choose a higher target pressure/, target);
        refusedTargets.push(Number(target.split(' ')[0]) * (target.endsWith('psi') ? 0.006895 : 1));
      } else assert.equal(r.kind, 'ok', `target ${target}: ${r.error}`);
    }
    assert.ok(refusedTargets.length && Math.max(...refusedTargets) <= 2.6, `refused: ${refusedTargets.join(', ')} MPa`);
    log(`     targets refused for SRM's example (throat wider than its core): ${refusedTargets.map((p) => p.toFixed(2)).join(', ')} MPa`);
    await accepted(page, [['throat.target', (await page.$$eval('[aria-label="throat.target"] option', (o) => o.map((x) => x.value)))[0]]]);
  });

  await check('every propellant, and a target pressure whose throat is wider than the core', async () => {
    await fresh(page);
    for (const p of await page.$$eval('[aria-label="propellant"] option', (o) => o.map((x) => x.value))) {
      const r = await edit(page, [['propellant', p]]);
      // KNPSB burns fast: at SRM's example's target its throat (22.7 mm) is wider than the 20 mm
      // core, which JSRM (and METEOR) refuse; the page says what to change.
      if (p === 'KNPSB') assert.match(r.error, /throat that gives this target pressure \(22\.\d\d mm\) is wider than the grain’s core \(20\.00 mm\)\. Choose a higher target pressure, or make the core wider\./);
      else assert.equal(r.kind, 'ok', `${p}: ${r.error}`);
    }
    await accepted(page, [['grain.coreDiameter', '24']]); // KNPSB, with a wider core
    await accepted(page, [['propellant', 'KNDX'], ['grain.coreDiameter', '20']]);
  });

  await check('the nozzle and the settings, on their worksheets', async () => {
    await fresh(page);
    await tab(page, 'Performance');
    await refused(page, [['settings.nozzleEfficiency', '1.5']], /nozzle efficiency is between 0 and 1/);
    await refused(page, [['settings.expansionRatio', '0.5']], /expansion ratio .* at least 1/);
    const before = await finished(page);
    await page.click('.wb-check input');
    await page.waitForFunction((n) => Number(document.querySelector('#status').dataset.calculations) > n && document.querySelector('#status').dataset.kind === 'ok', { timeout: 60_000 }, before);
    await page.click('.wb-check input'); // back to the ratio given
    await page.waitForFunction((n) => Number(document.querySelector('#status').dataset.calculations) > n + 1 && document.querySelector('#status').dataset.kind === 'ok', { timeout: 60_000 }, before);
    await tab(page, 'Pressure');
    await refused(page, [['settings.combustionEfficiency', '0']], /combustion efficiency is between 0 and 1/);
    await refused(page, [['settings.ambientPressure', '0']], /Enter the ambient pressure/);
    await refused(page, [['settings.erosiveCoefficient', '-1']], /erosive burning values are 0 or more/);
    await tab(page, 'Nozzle Design');
    await refused(page, [['settings.divergence', '95']], /half-angles are between 0 and 90/);
    await refused(page, [['settings.convergence', '0']], /half-angles are between 0 and 90/);
    await tab(page, 'Data and Kn');
  });

  await check('a motor too small, and one too big, for any class', async () => {
    await fresh(page);
    const labels = ['chamber.diameter', 'chamber.length', 'grain.outerDiameter', 'grain.coreDiameter', 'grain.segmentLength', 'grain.segments'];
    const before = await values(page, labels);
    for (const sizes of [['8', '12', '7', '2', '10', '1'], ['1000', '10000', '950', '300', '2400', '4']]) {
      const r = await edit(page, labels.map((l, i) => [l, sizes[i]]));
      assert.doesNotMatch(`${r.status} ${r.error}`, RAW);
      if (r.kind === 'error') assert.match(r.error, /classes from A to V|burn rate data|never settled/);
      log(`     ${sizes.join(' × ')} mm: ${r.kind === 'ok' ? r.status : r.error}`);
    }
    await accepted(page, labels.map((l, i) => [l, before[i]]));
  });

  const shapes = {
    rodTube: [[[['grain.rodDiameter', '45']], /rod must be narrower than the tube’s inside/], [[['grain.tubeInnerDiameter', '70']], /tube’s outside must be wider/]],
    cSlot: [[[['grain.slotDepth', '80']], /slot must be less deep/], [[['grain.slotWidth', '70']], /slot must be narrower/],
      [[['grain.slotOffset', '40']], /slot’s offset must be less than the grain’s radius/]],
    finocyl: [[[['grain.finCount', '11']], /whole number from 1 to 10/], [[['grain.innerDiameter', '70']], /core must be narrower/]],
    // (JSRM, as METEOR, works out a core that breaks through the grain's outside; not one off it.)
    moonBurner: [[[['grain.coreOffset', '45']], /keep the core inside the grain/]],
    star: [[[['grain.pointCount', '10']], /whole number from 1 to 9/], [[['grain.pointDiameter', '70']], /star’s points must stay inside the grain/],
      [[['grain.innerDiameter', '45']], /inner diameter must be less than its star/]],
    endBurner: [[[['grain.holeDiameter', '70']], /ignition hole must be narrower/], [[['grain.holeDepth', '250']], /ignition hole must be shorter/]],
  };
  for (const [type, cases] of Object.entries(shapes)) {
    await check(`${type}: worked out, drawn, and its limits in the site's words`, async () => {
      await fresh(page);
      const r = await shape(page, type);
      assert.equal(r.kind, 'ok', `${type}: ${r.error}`);
      assert.ok(r.drawn, 'the grain is drawn');
      for (const [changes, want] of cases) {
        const bad = await refused(page, changes, want);
        assert.ok(bad.drawn || /whole number/.test(bad.error), `${type}: the grain is still drawn when ${JSON.stringify(changes)} does not work out`);
      }
    });
  }
  await check('C-slot without a core, and an end burner without an ignition hole', async () => {
    await fresh(page);
    await shape(page, 'cSlot');
    await accepted(page, [['grain.coreDiameter', '0']]);
    await shape(page, 'endBurner');
    await accepted(page, [['grain.holeDiameter', '0'], ['grain.holeDepth', '0']]);
    await shape(page, 'hollow');
  });

  await check('every worksheet draws, worked out or not', async () => {
    await fresh(page);
    const r = await accepted(page, [['grain.outerDiameter', '69']]);
    assert.match(r.status, /^[A-Z]\d+ ·/);
    for (const [label, file] of [['Pressure', 'pressure'], ['Performance', 'performance'], ['Nozzle Design', 'nozzle'], ['Casing Design', 'casing'], ['Bolted Closure', 'closure'],
      ['Equations and method', 'closure-method'], ['Output', 'output'], ['Propellant data', 'propellants'], ['Data and Kn', 'data']]) {
      await tab(page, label);
      const drawn = await page.$$eval('#sheet .mt-chart, #sheet .wb-table, #sheet .wb-drawing, #sheet .wb-summary, #sheet .wb-eq .n', (els) => els.length);
      assert.ok(drawn > 0, `${label}: nothing drawn`);
      if (file === 'data') await page.screenshot({ path: join(out, 'motor-edge-data.png') });
    }
    // Not worked out: the error on every worksheet, and nothing else missing.
    await edit(page, [['grain.segments', '0']]);
    for (const label of ['Pressure', 'Performance', 'Nozzle Design', 'Casing Design', 'Bolted Closure', 'Equations and method', 'Output', 'Data and Kn']) {
      await tab(page, label);
      assert.match(await page.$eval('#wb-error', (el) => (el.hidden ? '' : el.textContent)), /Enter the number of segments/, label);
    }
    await accepted(page, [['grain.segments', '4']]);
  });

  await check('a cell being typed says nothing until it is a number, or until it is left', async () => {
    await fresh(page);
    const n0 = await finished(page);
    const cellBad = () => page.$eval('[aria-label="chamber.length"]', (el) => el.classList.contains('bad'));
    await page.$eval('[aria-label="chamber.length"]', (el) => { el.focus(); el.select(); });
    await page.keyboard.type('=25.4*', { delay: 40 });
    await sleep(1200); // well past the 350 ms a calculation waits for typing to stop
    assert.equal(await finished(page), n0, 'no calculation for half a formula');
    assert.equal(await page.$eval('#wb-error', (el) => el.hidden), true, 'no error while it is typed');
    assert.equal(await cellBad(), false, 'not shaded while it is typed');
    let r = await next(page, () => page.keyboard.press('Tab')); // left: now it is said
    assert.equal(r.kind, 'error');
    assert.match(r.error, /Enter the chamber length/);
    assert.equal(await cellBad(), true, 'shaded once left');
    await page.$eval('[aria-label="chamber.length"]', (el) => { el.focus(); el.select(); });
    r = await next(page, () => page.keyboard.type('=25.4*18.5', { delay: 40 })); // finished: worked out as typed
    assert.equal(r.kind, 'ok', r.error);
    assert.equal(await cellBad(), false);
    // Emptied to type a new number: nothing said in between.
    const n1 = await finished(page);
    await page.$eval('[aria-label="chamber.length"]', (el) => { el.focus(); el.select(); });
    await page.keyboard.press('Backspace');
    await sleep(1200);
    assert.equal(await finished(page), n1, 'no calculation for an emptied cell being typed into');
    assert.equal(await page.$eval('#wb-error', (el) => el.hidden), true);
    r = await next(page, () => page.keyboard.type('470', { delay: 40 }));
    assert.equal(r.kind, 'ok', r.error);
  });

  await check('SRM\'s title line follows the propellant, until it is someone\'s own', async () => {
    await fresh(page);
    const line = () => page.$eval('[aria-label="Second title line"]', (el) => el.value);
    assert.equal(await line(), 'utilizing KNDX propellant.');
    await accepted(page, [['propellant', 'KNSB fine']]);
    assert.equal(await line(), 'utilizing KNSB fine propellant.');
    await tab(page, 'Output');
    assert.match(await page.$eval('.wb-summary-title', (el) => el.textContent), /utilizing KNSB fine propellant\./);
    await tab(page, 'Data and Kn');
    await page.evaluate(() => {
      const el = document.querySelector('[aria-label="Second title line"]');
      el.value = 'for the club’s 2027 season';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await accepted(page, [['propellant', 'KNSU']]);
    assert.equal(await line(), 'for the club’s 2027 season');
  });

  await check('a throat of one\'s own starts as the throat the target pressure gave', async () => {
    await fresh(page);
    await accepted(page, [['throat.target', '1000 psi']]);
    const dto = Number(await page.evaluate(() => [...document.querySelectorAll('#sheet .wb-row')].find((r) => /^Throat diameter \(initial\)$/.test(r.querySelector('.wb-desc').textContent)).querySelector('.wb-out').title));
    assert.ok(dto > 0 && Math.abs(dto - 16.79) > 0.05, `the target's throat (${dto} mm) differs from the example's stored one`);
    const before = await page.$eval('#status', (el) => el.textContent);
    const r = await edit(page, [['throat.mode', 'diameter']]);
    assert.equal(r.kind, 'ok', r.error);
    assert.equal(await page.$eval('[aria-label="throat.diameter"]', (el) => el.value), String(Math.round(dto * 100) / 100));
    assert.equal(r.status.split(' · ')[0], before.split(' · ')[0], 'the same motor class');
  });

  /** The Casing Design sheet's worked-out cells, by their descriptions, and what it says. */
  const casingOut = (page) => page.evaluate(() => {
    const val = (re) => [...document.querySelectorAll('#sheet .wb-row')].find((r) => re.test(r.querySelector('.wb-desc')?.textContent ?? ''))?.querySelector('.wb-out')?.textContent ?? null;
    const psi = (re) => [...document.querySelectorAll('#sheet .wb-row')].find((r) => re.test(r.querySelector('.wb-desc')?.textContent ?? ''))?.nextElementSibling?.querySelector('.wb-out')?.textContent ?? null;
    const text = (sel) => document.querySelector(sel)?.textContent ?? '';
    const banner = document.querySelector('#wb-error');
    return {
      di: val(/^Inside diameter/), beta: val(/^Fty\/Ftu$/), b: val(/^Burst factor/), pd: val(/^Design pressure/), pdPsi: psi(/^Design pressure/),
      pu: val(/^Burst pressure$/), su: val(/^Burst safety/), dd: val(/^Diameter increase/), dc: val(/^Circumference increase/),
      error: text('#casing-error'), notes: text('#casing-notes'), verdict: text('#casing-verdict'), fit: text('#casing-fit'),
      status: text('#status'), kind: document.querySelector('#status').dataset.kind, banner: banner.hidden ? '' : banner.textContent,
      use: document.querySelector('#casing-use')?.disabled ?? null, meop: text('#casing-meop'), meopOff: document.querySelector('#casing-meop')?.disabled ?? null,
    };
  });

  await check('Casing Design at the top; the worksheets\' tabs at the bottom, Motor Design\'s only', async () => {
    await fresh(page);
    const layout = () => page.evaluate(() => ({
      views: [...document.querySelectorAll('#views button')].map((b) => `${b.textContent}${b.classList.contains('active') ? '*' : ''}${b.classList.contains('needs') ? '•' : ''}`).join(' | '),
      tabs: document.querySelector('#tabs').hidden ? null : [...document.querySelectorAll('#tabs button')].map((b) => b.textContent).join(' | '),
      heading: document.querySelector('#sheet .wb-heading')?.textContent,
    }));
    assert.deepEqual(await layout(), { views: 'Motor Design* | Casing Design | Bolted Closure', tabs: 'Data and Kn | Pressure | Performance | Nozzle Design | Output | Propellant data', heading: 'Basic Data and Kn Calculation' });
    await tab(page, 'Casing Design');
    assert.deepEqual(await layout(), { views: 'Motor Design | Casing Design* | Bolted Closure', tabs: null, heading: 'Motor Casing Design' });
    await tab(page, 'Motor Design'); // back to the worksheet it was on
    assert.deepEqual(await layout(), { views: 'Motor Design* | Casing Design | Bolted Closure', tabs: 'Data and Kn | Pressure | Performance | Nozzle Design | Output | Propellant data', heading: 'Basic Data and Kn Calculation' });
    await tab(page, 'Pressure');
    await tab(page, 'Casing Design');
    await tab(page, 'Motor Design');
    assert.equal((await layout()).heading, 'Rocket Motor chamber pressure');
    // The motor file's details asked for: the red dot is on Motor Design while the Output tab is hidden.
    await page.click('#use-openrocket');
    await page.waitForFunction(() => document.querySelector('#tabs button[data-sheet="output"]').classList.contains('needs'), { timeout: 20_000 });
    assert.equal((await layout()).heading, 'Motor Output Data', 'taken to the Output sheet');
    await tab(page, 'Casing Design');
    assert.equal((await layout()).views, 'Motor Design• | Casing Design* | Bolted Closure');
    // From the casing, the motor file needs its details: to Motor Design's Output sheet.
    await page.click('#download-eng');
    await page.waitForFunction(() => document.querySelector('#views button[data-view="motor"]').classList.contains('active'), { timeout: 20_000 });
    assert.equal((await layout()).heading, 'Motor Output Data');
    assert.equal((await layout()).views, 'Motor Design* | Casing Design | Bolted Closure');
    await tab(page, 'Data and Kn');
  });

  await check('Casing Design: Nakka\'s example tube around the chamber, and the motor within it', async () => {
    await fresh(page);
    const n0 = await finished(page);
    await tab(page, 'Casing Design');
    assert.deepEqual(await values(page, ['casing.material', 'casing.outerDiameter', 'casing.wall', 'casing.designFactor', 'casing.fty', 'casing.ftu', 'casing.e', 'casing.nu', 'casing.temperature']),
      ['6061-t6511', '78.302', '1.651', '1.5', '241.325', '262.01', '68310', '0.33', '20']);
    const c = await casingOut(page);
    assert.deepEqual([c.di, c.beta, c.b, c.pd, c.pdPsi, c.pu, c.su, c.dd, c.dc], ['75.00', '0.921', '1.231', '6.78', '984', '12.53', '1.85', '0.154', '0.484']);
    assert.match(c.verdict, /^Within the design pressure \(\d+% to spare\)\.$/);
    assert.equal(c.error, '');
    assert.equal(c.banner, '', 'a suggested casing warns nowhere');
    assert.equal(await page.$$eval('#sheet .wb-drawing.casing', (els) => els.length), 1, 'drawn');
    assert.equal(await finished(page), n0, 'no calculation from the casing');
    await page.screenshot({ path: join(out, 'motor-edge-casing.png') });
    // Nakka's own example, in inches: 2.368 in inside, 0.065 in wall, 1214 psi.
    await setCells(page, [['casing.outerDiameter', '=25.4*(2.368+2*0.065)'], ['casing.wall', '=25.4*0.065']]);
    const ex = await casingOut(page);
    assert.deepEqual([ex.pdPsi, ex.su], ['1214', '1.85']);
    assert.equal(await page.$eval('[aria-label="casing.outerDiameter"]', (el) => el.value), '63.4492');
    assert.equal(await finished(page), n0, 'still no calculation');
  });

  await check('Casing Design: a weaker casing, warned of on every sheet', async () => {
    await setCells(page, [['casing.outerDiameter', '78.302'], ['casing.wall', '1.651'], ['casing.material', '6061-t4']]);
    let c = await casingOut(page);
    assert.match(c.verdict, /^Above the design pressure/);
    assert.match(c.status, / · above the casing’s design pressure$/);
    assert.equal(c.kind, 'warn');
    assert.match(c.banner, /^Warning: The peak chamber pressure \([\d.]+ MPa\) is above the casing’s design pressure \(3\.10 MPa, with a design factor of 1\.50\)/);
    for (const label of ['Data and Kn', 'Pressure', 'Output', 'Casing Design']) {
      await tab(page, label);
      assert.match((await casingOut(page)).banner, /above the casing’s design pressure/, label);
    }
    await setCells(page, [['casing.wall', '0.6']]);
    c = await casingOut(page);
    assert.match(c.verdict, /^At or above the burst pressure/);
    assert.match(c.status, / · beyond the casing’s burst pressure$/);
    assert.match(c.banner, /at or above the casing’s burst pressure \([\d.]+ MPa\): it would likely burst/);
    // A stronger tube, and all is well again.
    await setCells(page, [['casing.wall', '1.651'], ['casing.material', '4130-n']]);
    c = await casingOut(page);
    assert.match(c.verdict, /^Within the design pressure/);
    assert.equal(c.banner, '');
    assert.equal(c.kind, 'ok');
  });

  await check('Casing Design: what a casing cannot be, and its cautions', async () => {
    const said = async (changes, key, re) => {
      await setCells(page, changes);
      const c = await casingOut(page);
      assert.match(c[key], re, `${JSON.stringify(changes)}: ${c.error || c.notes}`);
      return c;
    };
    await said([['casing.wall', '40']], 'error', /The wall is as thick as the casing’s radius or thicker/);
    await said([['casing.wall', '']], 'error', /Enter the casing’s wall thickness/);
    await said([['casing.wall', 'abc']], 'error', /Enter the casing’s wall thickness/);
    assert.equal(await page.$eval('[aria-label="casing.wall"]', (el) => el.classList.contains('bad')), true);
    await said([['casing.wall', '1.651'], ['casing.outerDiameter', '0']], 'error', /Enter the casing’s outside diameter/);
    await said([['casing.outerDiameter', '78.302'], ['casing.designFactor', '-1']], 'error', /Enter the design factor/);
    await said([['casing.designFactor', '1.2']], 'notes', /below the 1\.5 to 2\.0 Nakka recommends/);
    await said([['casing.designFactor', '0.9']], 'notes', /below 1: the casing would yield below its design pressure/);
    await said([['casing.designFactor', '1.5'], ['casing.wall', '9']], 'notes', /thicker than a tenth of the diameter/);
    await said([['casing.wall', '1.651'], ['casing.fty', '900']], 'error', /yield strength \(Fty\) is more than the ultimate strength/);
    assert.equal(await page.$eval('[aria-label="casing.material"]', (el) => el.value), 'other', 'a property of one\'s own: one\'s own material');
    await said([['casing.material', 'paperboard']], 'error', /Nakka’s table has no yield strength for paperboard/);
    assert.deepEqual(await values(page, ['casing.fty', 'casing.ftu']), ['', '13.79']);
    await said([['casing.material', 'abs']], 'notes', /Enter Poisson’s ratio/);
    assert.equal((await casingOut(page)).dd, '–');
    await said([['casing.material', '7075-t6'], ['casing.temperature', '100']], 'error', /no strength data above room temperature.*Other material/);
    await said([['casing.material', '6061-t6511'], ['casing.temperature', '204.4']], 'notes', /yield strength is taken as equal to it/);
    await said([['casing.temperature', '300']], 'error', /goes up to 260 °C \(500 °F\)/);
    await said([['casing.temperature', '']], 'error', /Enter the casing temperature/);
    await said([['casing.temperature', '150']], 'verdict', /./);
    assert.match(await page.evaluate(() => document.querySelector('#sheet').textContent), /Strength left at this temperature: Fty 83\.0%, Ftu 79\.7%/);
    await said([['casing.temperature', '20'], ['casing.fty', '120'], ['casing.ftu', '400']], 'notes', /below Nakka’s burst factor chart/);
    await said([['casing.material', 'other'], ['casing.temperature', '300']], 'error', /^$/); // one's own values, as entered
    await setCells(page, [['casing.temperature', '20'], ['casing.material', '6061-t6511']]);
    assert.equal((await casingOut(page)).error, '');
  });

  await check('Casing Design: its diameters, and the target MEOP it allows, into the motor', async () => {
    await setCells(page, [['casing.material', '4130-cd'], ['casing.outerDiameter', '82'], ['casing.wall', '2']]);
    let c = await casingOut(page);
    assert.equal(c.di, '78.00');
    assert.equal(c.use, false);
    assert.match(c.meop, /^Target MEOP: 9 MPa$/); // its design pressure (20.2 MPa) is past SRM's highest
    let r = await next(page, () => page.click('#casing-use'));
    assert.equal(r.kind, 'ok', r.error);
    await tab(page, 'Data and Kn');
    assert.deepEqual(await values(page, ['chamber.diameter']), ['78']);
    await tab(page, 'Output');
    assert.deepEqual(await values(page, ['eng.diameter']), ['82']);
    await tab(page, 'Casing Design');
    c = await casingOut(page);
    assert.equal(c.use, true, 'nothing more to carry over');
    assert.match(c.fit, /^$/);
    r = await next(page, () => page.click('#casing-meop'));
    assert.equal(r.kind, 'ok', r.error);
    await tab(page, 'Data and Kn');
    assert.deepEqual(await values(page, ['throat.mode', 'throat.target']), ['target', '9 MPa']);
    await tab(page, 'Casing Design');
    assert.equal((await casingOut(page)).meopOff, true, 'already the target');
    // A weak tube: SRM's lowest target or none.
    await setCells(page, [['casing.material', 'pvc40']]);
    assert.match((await casingOut(page)).meop, /^Target MEOP: 150 psi$/);
    await setCells(page, [['casing.wall', '1']]);
    c = await casingOut(page);
    assert.equal(c.meop, 'No target MEOP this low');
    assert.equal(c.meopOff, true);
    // A casing too narrow for the grain: said, and the motor refuses it once carried over.
    await setCells(page, [['casing.material', '4130-cd'], ['casing.outerDiameter', '60'], ['casing.wall', '2']]);
    assert.match((await casingOut(page)).fit, /The grain \(69\.00 mm\) is wider than this casing’s inside/);
    r = await next(page, () => page.click('#casing-use'));
    assert.equal(r.kind, 'error');
    assert.match(r.error, /grain is wider than the chamber/);
    await setCells(page, [['casing.outerDiameter', '82']]);
    r = await next(page, () => page.click('#casing-use'));
    assert.equal(r.kind, 'ok', r.error);
  });

  /** The Bolted Closure sheet as shown: its values (full numbers), checks, notes, verdict and the warnings. */
  const closureOut = (page) => page.evaluate(() => {
    const row = (sym) => [...document.querySelectorAll('#sheet .wb-row')].find((r) => r.querySelector('.wb-sym')?.textContent === sym);
    const num = (sym) => {
      const el = row(sym)?.querySelector('.wb-out');
      return el?.title ? Number(el.title) : null;
    };
    const text = (sel) => document.querySelector(sel)?.textContent ?? '';
    const banner = document.querySelector('#wb-error');
    return {
      p: num('P'), force: num('F'), perBolt: num('Fb'), area: num('A'), dt: num('Dt'), n: row('n')?.querySelector('.wb-out')?.textContent ?? null, py: num('Py'),
      dn: num('Dn'), tc: num('tc'), le: num('Le'), hd: num('H'), left: num('m'), lmax: num('Lmax'), problems: text('#closure-problems'),
      checks: Object.fromEntries([...document.querySelectorAll('#closure-checks tbody tr')].map((tr) => [tr.dataset.mode, [...tr.cells].slice(1).map((c) => c.textContent)])),
      weakest: document.querySelector('#closure-checks tr.weakest')?.dataset.mode ?? null,
      error: text('#closure-error'), notes: text('#closure-notes'), verdict: text('#closure-verdict'),
      status: text('#status'), kind: document.querySelector('#status').dataset.kind, banner: banner.hidden ? '' : banner.textContent,
    };
  });
  /** The same joint worked out here (src/motor/closure.js), for the motor's peak pressure `peak`. */
  const closureHere = (cl, { peak, casing = suggestedCasing(75), throat = null }) => {
    const c = { ...casingResult(casing), outerDiameter: casing.outerDiameter };
    return closureDesign(closureInputs({ ...defaultClosure(), ...cl }, { casing: c, peak, throat }).inputs);
  };
  const closureValues = (page) => values(page, ['closure.end', 'closure.pressureFrom', 'closure.bolts', 'closure.rows', 'closure.thread', 'closure.grade', 'closure.sy',
    'closure.threadsInShear', 'closure.hole', 'closure.edge', 'closure.length', 'closure.tap', 'closure.depthFrom', 'closure.material', 'closure.fty', 'closure.designFactor']);
  const close = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);
  const POINT = 0.5 / Math.tan(59 * Math.PI / 180); // a 118° drill's point, per mm of drill

  await check('Bolted Closure: its sheet and its equations, at the top and the bottom', async () => {
    await fresh(page);
    const n0 = await finished(page);
    const layout = () => page.evaluate(() => ({
      views: [...document.querySelectorAll('#views button')].map((b) => `${b.textContent}${b.classList.contains('active') ? '*' : ''}`).join(' | '),
      tabs: document.querySelector('#tabs').hidden ? null : [...document.querySelectorAll('#tabs button')].map((b) => `${b.textContent}${b.classList.contains('active') ? '*' : ''}`).join(' | '),
      heading: document.querySelector('#sheet .wb-heading')?.textContent,
    }));
    await tab(page, 'Bolted Closure');
    assert.deepEqual(await layout(), { views: 'Motor Design | Casing Design | Bolted Closure*', tabs: 'Bolted Closure* | Equations and method', heading: 'Bolted Closure Design' });
    assert.deepEqual(await closureValues(page), ['forward', 'motor', '8', '1', 'M5', 'iso-8.8', '640', 'yes', '5.5', '8', '10', 'plug', 'shape', '6061-t6', '241.325', '2']);
    const c = await closureOut(page);
    // The motor's peak chamber pressure, on Nakka's example tube around the 75 mm chamber: as worked out here.
    assert.ok(c.p > 1 && c.p < 20, `P ${c.p}`);
    const here = closureHere({}, { peak: c.p });
    assert.ok(Math.abs(c.force - here.force) < 1e-6 * here.force, `F ${c.force} vs ${here.force}`);
    for (const m of here.modes) assert.deepEqual(c.checks[m.id], [m.stress.toFixed(1), m.allowable.toFixed(1), m.factor.toFixed(2), m.pressure.toFixed(2)], m.id);
    assert.equal(c.weakest, 'casingBearing');
    assert.equal(c.n, here.factor.toFixed(2));
    assert.match(c.verdict, /^It would yield: bearing on the casing has a safety factor of 0\.\d\d, under 1\.$/);
    assert.match(c.notes, /casing wall is thinner than half a bolt diameter/);
    // M5 × 10 bolts through Nakka's 1.651 mm wall: 8.349 mm of thread in the solid closure, a plug
    // tap, to its middle.
    close(c.le, 10 - 1.651, 'Le');
    close(c.tc, 37.5, 'tc');
    close(c.hd, 10 - 1.651 + 6 * 0.8 + POINT * 4.2, 'H');
    close(c.left, 37.5 - c.hd, 'm');
    assert.equal(c.lmax, null, 'nothing to break into: no longest bolt');
    assert.equal(c.problems, '');
    // Drawn cut off by a break line, the closure going on below, solid to its middle.
    const section = await page.$eval('#sheet .wb-drawing.closure.section', (el) => ({ text: el.textContent, breaks: el.querySelectorAll('.break').length, arrows: el.querySelectorAll('.dim-arrow').length }));
    assert.deepEqual([section.breaks, section.arrows], [1, 1]);
    assert.match(section.text, /Solid to its middle, 37\.5 mm in/);
    assert.match(section.text, /tc 37\.5/);
    assert.match(section.text, /M5 × 10/);
    assert.equal(c.banner, '', 'a suggested closure warns nowhere');
    assert.equal(await page.$$eval('#sheet .wb-drawing.closure', (els) => els.length), 2, 'drawn: end on and in section');
    await page.screenshot({ path: join(out, 'motor-edge-closure.png') });
    // Its equations, with this joint's numbers.
    await tab(page, 'Equations and method');
    assert.deepEqual(await layout(), { views: 'Motor Design | Casing Design | Bolted Closure*', tabs: 'Bolted Closure | Equations and method*', heading: 'Bolted Closure: Equations and Method' });
    const method = await page.$eval('#sheet', (el) => el.textContent);
    assert.match(method, new RegExp(`F = ${c.p.toFixed(3).replace('.', '\\.')} × 4417\\.9 = ${Math.round(here.force)} N`));
    assert.match(method, /dr = 5\.000 − 1\.226869 × 0\.8000 = 4\.0185 mm/);
    assert.match(method, new RegExp(`n = ${here.factor.toFixed(2)} \\(bearing on the casing\\)`));
    assert.match(method, /Shigley’s Mechanical Engineering Design/);
    assert.equal(await page.$$eval('#sheet .wb-refs a[href^="https://wikis.mit.edu/"]', (els) => els.length), 2);
    assert.match(method, /Le = 10\.00 − 1\.651 = 8\.35 mm/);
    assert.match(method, /H = 13\.15 \+ 0\.300 × 4\.200 = 14\.41 mm/);
    assert.match(method, /tc = 37\.50 mm = 75\.00\/2 \(solid: to its middle\)/);
    assert.match(method, /Machinery’s Handbook/);
    assert.equal(await page.$$eval('#sheet .wb-eq', (els) => els.length), 15);
    await page.screenshot({ path: join(out, 'motor-edge-closure-method.png') });
    // Away and back: each design keeps its own sheet.
    await tab(page, 'Pressure');
    assert.equal((await layout()).heading, 'Rocket Motor chamber pressure');
    await page.click('#views button[data-view="closure"]');
    assert.equal((await layout()).tabs, 'Bolted Closure | Equations and method*');
    await tab(page, 'Motor Design');
    assert.equal((await layout()).tabs, 'Data and Kn | Pressure* | Performance | Nozzle Design | Output | Propellant data');
    assert.equal(await finished(page), n0, 'no calculation from the closure');
  });

  await check('Bolted Closure: changed, warned of on every sheet, until it holds', async () => {
    await tab(page, 'Bolted Closure');
    const peak = (await closureOut(page)).p;
    await setCells(page, [['closure.bolts', '12']]);
    let c = await closureOut(page);
    assert.equal(c.checks.casingBearing[2], closureHere({ bolts: 12 }, { peak }).modes[1].factor.toFixed(2));
    assert.match(c.status, / · bolted closure below its design factor$/);
    assert.equal(c.kind, 'warn');
    assert.match(c.banner, /^Warning: At the motor’s peak chamber pressure \([\d.]+ MPa\), the bolted closure’s weakest check \(bearing on the casing\) has a safety factor of 0\.\d\d, below its design factor of 2\.00: it would yield\./);
    for (const label of ['Data and Kn', 'Output', 'Casing Design', 'Bolted Closure']) {
      await tab(page, label);
      assert.match((await closureOut(page)).banner, /the bolted closure’s weakest check/, label);
    }
    // A design pressure of one's own holds; the motor's peak, still not: still warned of.
    await setCells(page, [['closure.pressureFrom', 'entered']]);
    await setCells(page, [['closure.pressure', '2']]);
    c = await closureOut(page);
    assert.equal(c.p, null, 'entered, not worked out');
    assert.match(c.verdict, /^Holds the design factor: its weakest check, bearing on the casing, has a safety factor of 2\.71 \(2\.00 wanted\)\.$/);
    assert.match(c.banner, /the bolted closure’s weakest check/);
    // A thicker, stronger casing and 12 M6 bolts: it holds at the motor's peak, and the warning goes.
    await tab(page, 'Casing Design');
    await setCells(page, [['casing.material', '4130-n'], ['casing.outerDiameter', '81'], ['casing.wall', '3']]);
    await tab(page, 'Bolted Closure');
    await setCells(page, [['closure.pressureFrom', 'motor']]);
    await setCells(page, [['closure.thread', 'M6']]);
    assert.deepEqual(await values(page, ['closure.hole']), ['6.6'], 'the thread’s clearance hole');
    await setCells(page, [['closure.edge', '12'], ['closure.length', '15']]); // 12 mm past the 3 mm wall
    c = await closureOut(page);
    close(c.le, 12, 'Le');
    const strong = closureHere({ bolts: 12, thread: 'M6', hole: 6.6, edge: 12, length: 15 }, { peak, casing: { ...suggestedCasing(75), material: '4130-n', outerDiameter: 81, wall: 3, fty: 75 * 6.895, ftu: 95 * 6.895 } });
    assert.equal(c.n, strong.factor.toFixed(2));
    assert.equal(strong.ok, true);
    assert.equal(c.weakest, 'boltShear');
    assert.match(c.verdict, /^Holds the design factor: its weakest check, bolt shear/);
    assert.equal(c.notes, '', 'nothing to caution');
    assert.equal(c.banner, '');
    assert.equal(c.kind, 'ok');
    assert.doesNotMatch(c.status, /closure/);
  });

  await check('Bolted Closure: the design pressure from the motor, the casing or one’s own; the nozzle', async () => {
    let c;
    await setCells(page, [['closure.pressureFrom', 'casing']]);
    const casing = casingResult({ ...suggestedCasing(75), material: '4130-n', outerDiameter: 81, wall: 3, fty: 75 * 6.895, ftu: 95 * 6.895 });
    assert.ok(Math.abs((await closureOut(page)).p - casing.designPressure) < 1e-9, 'the casing’s design pressure');
    await setCells(page, [['closure.pressureFrom', 'burst']]);
    c = await closureOut(page);
    assert.ok(Math.abs(c.p - casing.burstPressure) < 1e-9, 'its burst pressure');
    await setCells(page, [['closure.pressureFrom', 'motor']]);
    const fwd = await closureOut(page);
    await setCells(page, [['closure.end', 'nozzle']]);
    c = await closureOut(page);
    assert.ok(c.dt > 5 && c.dt < 75, `throat ${c.dt}`);
    assert.ok(Math.abs(c.area - Math.PI / 4 * (75 ** 2 - c.dt ** 2)) < 1e-6, 'the bore less the throat');
    assert.ok(c.force < fwd.force);
    assert.ok(Math.abs(c.py - fwd.py * (75 ** 2) / (75 ** 2 - c.dt ** 2)) < 1e-6 * c.py, 'the nozzle yields at more, by the areas');
    await setCells(page, [['closure.end', 'forward']]);
  });

  await check('Bolted Closure: what a joint cannot be, and its cautions', async () => {
    const said = async (changes, key, re) => {
      await setCells(page, changes);
      const c = await closureOut(page);
      assert.match(c[key], re, `${JSON.stringify(changes)}: ${c.error || c.notes}`);
      return c;
    };
    await said([['closure.hole', '5']], 'error', /hole in the casing is narrower than the bolt/);
    await said([['closure.hole', '6.6'], ['closure.edge', '3']], 'error', /holes reach the casing’s end/);
    await said([['closure.edge', '12'], ['closure.bolts', '40']], 'error', /holes would run into each other: 40 holes of 6\.60 mm/);
    await said([['closure.bolts', '']], 'error', /number of bolts must be a whole number from 1 to 200/);
    assert.equal(await page.$eval('#closure-checks', () => true).catch(() => false), false, 'no checks while it cannot be worked out');
    await tab(page, 'Equations and method');
    assert.match(await page.$eval('#method-error', (el) => el.textContent), /The numbers show here once the joint can be worked out\. The number of bolts/);
    await tab(page, 'Bolted Closure');
    await said([['closure.bolts', '12'], ['closure.edge', '8']], 'notes', /1\.33 bolt diameters from the casing’s end: less than the 1\.5 that keeps a hole from tearing out \(Shigley\)\./);
    await said([['closure.edge', '12'], ['closure.length', '9']], 'notes', /1\.00 bolt diameters \(6\.00 mm of the bolt past the casing wall\): less than the 1\.5 MIT’s Rocket Team asks for in tapped aluminum\. Use longer bolts\./);
    await said([['closure.length', '3']], 'error', /The bolts do not reach the closure: 3\.00 mm long, under the head, through a casing wall 3\.00 mm thick\. Use longer bolts\./);
    await said([['closure.length', '15'], ['closure.rows', '2']], 'notes', /more than one row/);
    await said([['closure.rows', '1'], ['closure.designFactor', '1.2']], 'notes', /below 1\.5/);
    await setCells(page, [['closure.designFactor', '2']]);
    // A strength of one's own: the bolts' or the closure's own.
    await setCells(page, [['closure.sy', '700'], ['closure.fty', '300']]);
    assert.deepEqual(await values(page, ['closure.grade', 'closure.material']), ['other', 'other']);
    await setCells(page, [['closure.grade', 'iso-12.9'], ['closure.material', '7075-t6']]);
    assert.deepEqual(await values(page, ['closure.sy', 'closure.fty']), ['1100', '455.07']);
    await setCells(page, [['closure.threadsInShear', 'no']]);
    assert.match((await closureOut(page)).notes, /shank \(not its thread\)/);
    await setCells(page, [['closure.threadsInShear', 'yes'], ['closure.grade', 'iso-8.8'], ['closure.material', '6061-t6']]);
    assert.equal((await closureOut(page)).error, '');
  });

  await check('Bolted Closure: the bolts and their holes, through a hollow closure or into the nozzle', async () => {
    // 12 M6 × 15 bolts through the 3 mm wall, 12 mm of thread, a plug tap: each hole 12 + 6 + 1.50 = 19.50 mm deep.
    const H = 12 + 6 * 1 + POINT * 5;
    const sheetText = () => page.$eval('#sheet', (el) => el.textContent);
    const closureBearing = (c) => c.checks.closureBearing[2];
    let c = await closureOut(page);
    close(c.tc, 37.5, 'tc');
    close(c.hd, H, 'H');
    close(c.le, 12, 'Le');
    assert.equal(c.problems, '');
    const solid = closureBearing(c);
    // A cup-shaped closure, 17.5 mm thick under the bolts (entered, starting from the solid's 37.5):
    // the holes go through into its hollow, drilled and tapped through. With the O-ring on the
    // chamber's side of the bolts, no gas gets there: nothing keeps it from being made.
    await setCells(page, [['closure.depthFrom', 'entered']]);
    assert.deepEqual(await values(page, ['closure.thickness']), ['37.5'], 'starts from the thickness it had');
    await setCells(page, [['closure.thickness', '17.5']]);
    c = await closureOut(page);
    assert.equal(c.tc, null, 'entered, not worked out');
    close(c.left, 17.5 - H, 'm');
    close(c.lmax, 3 + 17.5, 'Lmax: the longest bolt that ends inside it');
    assert.deepEqual([c.problems, c.notes, c.banner], ['', '', '']);
    assert.match(c.verdict, /^Holds the design factor/);
    assert.equal(closureBearing(c), solid, 'all 12 mm of thread hold');
    assert.doesNotMatch(c.status, /closure/);
    assert.doesNotMatch(await sheetText(), /leak|Hot gas/);
    assert.match(await sheetText(), /the hole goes through the closure: drilled and tapped through/);
    assert.equal(await page.$$eval('#sheet .tap-hole.through', (els) => els.length), 0, 'nothing in red');
    assert.equal(await page.$$eval('#sheet .wb-drawing.closure .break', (els) => els.length), 0, 'its bottom drawn, not broken off');
    await page.screenshot({ path: join(out, 'motor-edge-closure-hollow.png') });
    // 10 mm thick: the bolts, 12 mm past the casing wall, go through it into the hollow, and only
    // its 10 mm of thread holds. Longer bolts hold no more.
    await setCells(page, [['closure.thickness', '10']]);
    c = await closureOut(page);
    close(c.le, 10, 'Le: the closure’s thickness');
    close(c.lmax, 13, 'Lmax');
    assert.deepEqual([c.problems, c.notes, c.banner], ['', '', '']);
    const tenMm = closureBearing(c);
    assert.ok(Number(tenMm) < Number(solid), `${tenMm} < ${solid}`);
    assert.match(await sheetText(), /Thread engagement in the closure: its thickness under the bolts, which go through it \(12\.00 mm past the casing wall\)/);
    assert.match(await sheetText(), /the bolt goes through the closure, into its hollow: its thread holds over the closure’s 10\.0 mm/);
    assert.equal(await page.$$eval('#sheet .tap-hole.through', (els) => els.length), 0);
    await page.screenshot({ path: join(out, 'motor-edge-closure-bolt-through.png') });
    await setCells(page, [['closure.length', '20']]);
    assert.equal(closureBearing(await closureOut(page)), tenMm, 'M6 × 20 holds as M6 × 15');
    // 6 mm thick: 1 bolt diameter of thread: too little, cautioned.
    await setCells(page, [['closure.thickness', '6']]);
    c = await closureOut(page);
    assert.equal(c.problems, '');
    assert.match(c.notes, /The thread engagement in the closure is 1\.00 bolt diameters: the bolts go through the closure, which is 6\.00 mm thick under them\. That is less than the 1\.5 MIT’s Rocket Team asks for in tapped aluminum: use a thicker closure, or smaller bolts\./);
    await setCells(page, [['closure.length', '15'], ['closure.depthFrom', 'shape']]);
    assert.deepEqual([(await closureOut(page)).problems, (await closureOut(page)).notes], ['', '']);
    // The nozzle: its bore at the bolts from Nozzle Design's cones, its exit flush with the casing's end.
    await setCells(page, [['closure.end', 'nozzle']]);
    c = await closureOut(page);
    assert.ok(c.dn > c.dt && c.dn < 75, `bore ${c.dn}, throat ${c.dt}`);
    close(c.tc, (75 - c.dn) / 2, 'tc');
    close(c.hd, H, 'H');
    // 12 mm from SRM's example nozzle's exit the cone is 42.39 mm across: 15.66 mm of wall at the
    // hole's side toward the exit, under holes 19.50 deep: drilled and tapped through into the bore.
    assert.ok(c.left < 0, `m ${c.left}`);
    assert.ok(c.lmax > 18.6 && c.lmax < 18.7, `Lmax ${c.lmax}: 3 + 15.66`);
    assert.deepEqual([c.problems, c.notes], ['', '']);
    assert.equal(await page.$$eval('#sheet .tap-hole.through', (els) => els.length), 0);
    await page.screenshot({ path: join(out, 'motor-edge-closure-nozzle.png') });
    // M6 × 10: 7 mm of thread, with 1.80 mm left under the holes.
    await setCells(page, [['closure.length', '10']]);
    c = await closureOut(page);
    assert.equal(c.left.toFixed(2), '1.80');
    assert.equal(c.problems, '');
    assert.doesNotMatch(c.notes, /bore/);
    await page.screenshot({ path: join(out, 'motor-edge-closure-nozzle-fits.png') });
    // M6 × 20: 17 mm past the casing wall, into the bore: nothing said; the nozzle's wall holds.
    await setCells(page, [['closure.length', '20']]);
    c = await closureOut(page);
    assert.equal(c.problems, '');
    close(c.le, c.lmax - 3, 'Le: the nozzle’s wall');
    assert.equal(c.notes, '');
    assert.match(await sheetText(), /Thread engagement in the nozzle: its thickness under the bolts, which go through it \(17\.00 mm past the casing wall\)/);
    assert.match(await sheetText(), /the bolt goes through the nozzle, into its bore: its thread holds over the nozzle’s 15\.\d mm/);
    await setCells(page, [['closure.length', '15']]);
    // Its exit 20 mm inside the casing: the bolts, 12 mm in, miss it.
    await setCells(page, [['closure.exitOut', '-20']]);
    c = await closureOut(page);
    assert.match(c.problems, /^The bolts miss the nozzle: the holes are behind the nozzle’s exit, which is 20\.00 mm inside the casing’s end\./);
    assert.equal(c.tc, null, 'no wall under the bolts');
    assert.equal(await page.$$eval('#sheet .tap-hole.through', (els) => els.length), 1, 'the hole drawn in red');
    await setCells(page, [['closure.exitOut', '0']]);
    // A nozzle in a housing, its wall 10 mm as entered: the bolts go 2 mm into its bore, and its 10 mm holds.
    await setCells(page, [['closure.depthFrom', 'entered']]);
    await setCells(page, [['closure.thickness', '10']]);
    c = await closureOut(page);
    assert.equal(c.problems, '');
    assert.equal(c.notes, '');
    close(c.le, 10, 'Le');
    close(c.lmax, 13, 'Lmax');
    assert.equal(c.dn, null, 'its cones not looked at');
    await setCells(page, [['closure.depthFrom', 'shape']]);
    await setCells(page, [['closure.end', 'forward']]);
    assert.equal((await closureOut(page)).problems, '');
  });

  await check('the title, as now, in the motor file and the Output summary', async () => {
    await fresh(page);
    await page.evaluate(() => {
      const el = document.querySelector('[aria-label="Title"]');
      el.value = 'Club motor 한글 ✓';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tab(page, 'Output');
    assert.match(await page.$eval('.wb-summary-title', (el) => el.textContent), /Club motor 한글 ✓/);
  });

  await check('the motor file: downloaded, read as OpenRocket does, a decimal comma for the mass', async () => {
    await page.evaluate(() => {
      for (const [label, v] of [['eng.diameter', '83'], ['eng.length', '560'], ['eng.hardwareMass', '1,9'], ['eng.delays', '4 6 8'], ['eng.manufacturer', 'Edge Rocketry']]) {
        const el = document.querySelector(`[aria-label="${label}"]`);
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await page.click('#download-eng');
    const deadline = Date.now() + 15_000;
    let file = null;
    while (!file && Date.now() < deadline) {
      file = readdirSync(downloads).find((f) => f.endsWith('.eng'));
      if (!file) await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(file, 'a .eng file was downloaded');
    const text = readFileSync(join(downloads, file), 'utf8');
    const { motors } = readMotorFile(file, Object.assign(new TextEncoder().encode(text), { toString: () => text }));
    assert.equal(motors[0].diameterMm, 83);
    assert.equal(motors[0].manufacturer, 'Edge-Rocketry'); // one word, as the format needs
    const [, , , delays, prop, total] = text.split('\n').find((l) => l && !l.startsWith(';')).split(' ');
    assert.equal(delays, '4-6-8');
    assert.ok(Math.abs(Number(total) - Number(prop) - 1.9) < 1e-4, `masses ${prop} ${total}`); // 1,9 kg empty
    assert.match(text, /^;.*Club motor 한글 ✓/m);
  });

  await check('"Use in OpenRocket" twice, and twice at once: one custom motor, the newest', async () => {
    await page.$eval('#motor-name', (el) => { el.value = 'Edge L'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('#use-openrocket');
    await dialogOpen(page, /Added to OpenRocket/);
    await clickText(page, 'dialog[open] button', /^Done$/);
    assert.equal(db.Motor.rows.size, 1);
    const firstId = [...db.Motor.rows.keys()][0];
    // Changed, and added again twice in a hurry, from the sheet's button and the bar's.
    await tab(page, 'Data and Kn');
    await edit(page, [['grain.segments', '3']]);
    await tab(page, 'Output');
    await page.evaluate(() => {
      document.querySelector('#use-openrocket').click();
      document.querySelector('.wb-eng .wb-actions button:last-child').click();
      document.querySelector('#use-openrocket').click();
    });
    await dialogOpen(page, /Added to OpenRocket/);
    await clickText(page, 'dialog[open] button', /^Done$/);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(db.Motor.rows.size, 1, 'one custom motor');
    const [motorId] = [...db.Motor.rows.keys()];
    assert.notEqual(motorId, firstId, 'the newer one');
    assert.equal(db.MotorDesign.rows.size, 1, 'one saved motor');
    const d = await readMotorDesign(s, [...db.MotorDesign.rows.values()][0]);
    assert.equal(d.motor_id, motorId);
    const m = await readMotor(s, db.Motor.rows.get(motorId));
    assert.match(m.content, /^L\d+ 83 560 4-6-8 /m);
  });

  await check('saved, and opened again as it was', async () => {
    await tab(page, 'Data and Kn');
    await shape(page, 'star');
    await accepted(page, [['grain.pointCount', '5'], ['propellant', 'KNSB fine']]);
    await tab(page, 'Casing Design');
    await setCells(page, [['casing.material', '4130-n'], ['casing.wall', '2']]);
    const casing = await casingOut(page);
    await tab(page, 'Bolted Closure');
    await setCells(page, [['closure.bolts', '14'], ['closure.thread', '1/4-20'], ['closure.grade', 'sae-5'], ['closure.edge', '11'], ['closure.tap', 'bottoming'], ['closure.length', '12.5'], ['closure.depthFrom', 'entered']]);
    await setCells(page, [['closure.thickness', '27.5']]);
    const closure = await closureOut(page);
    await tab(page, 'Data and Kn');
    const status = await page.$eval('#status', (el) => el.textContent);
    await page.click('#save');
    await page.waitForFunction(() => !document.querySelector('#save').classList.contains('unsaved'), { timeout: 20_000 });
    const again = await open(new URL(page.url()).pathname + new URL(page.url()).search);
    const r = await next(again, async () => {});
    assert.equal(r.status, status);
    assert.deepEqual(await values(again, ['grain.type', 'grain.pointCount', 'propellant', 'eng.diameter']), ['star', '5', 'KNSB fine', null]);
    await tab(again, 'Output');
    assert.deepEqual(await values(again, ['eng.diameter', 'eng.length', 'eng.hardwareMass']), ['83', '560', '1.9']);
    await tab(again, 'Casing Design');
    assert.deepEqual(await values(again, ['casing.material', 'casing.wall']), ['4130-n', '2']);
    const back = await casingOut(again);
    assert.deepEqual([back.pd, back.pu, back.verdict, back.banner], [casing.pd, casing.pu, casing.verdict, casing.banner]);
    await tab(again, 'Bolted Closure');
    assert.deepEqual(await values(again, ['closure.bolts', 'closure.thread', 'closure.grade', 'closure.hole', 'closure.edge', 'closure.tap', 'closure.length', 'closure.depthFrom', 'closure.thickness']), ['14', '1/4-20', 'sae-5', '6.5278', '11', 'bottoming', '12.5', 'entered', '27.5']);
    const closureBack = await closureOut(again);
    assert.deepEqual([closureBack.n, closureBack.verdict, closureBack.checks, closureBack.le, closureBack.hd, closureBack.left, closureBack.lmax], [closure.n, closure.verdict, closure.checks, closure.le, closure.hd, closure.left, closure.lmax]);
    await again.close();
  });

  await check('leaving with changes asks first', async () => {
    await edit(page, [['grain.pointCount', '6']]);
    await page.click('#all-motors');
    await dialogOpen(page, /Leave without saving/);
    await clickText(page, 'dialog[open] button', /^Cancel$/);
    assert.match(page.url(), /motor\.html\?id=/);
  });

  await check('your motors: search, duplicate, rename and delete', async () => {
    const home = await open('/motor.html');
    await home.waitForSelector('#motor-grid .card', { timeout: 20_000 });
    const cards = () => home.$$eval('#motor-grid .card h3', (els) => els.map((x) => x.textContent));
    assert.deepEqual(await cards(), ['Edge L']);
    await home.type('#motor-search', 'zzz');
    assert.deepEqual(await cards(), []);
    await home.$eval('#motor-search', (el) => { el.value = 'knsb'; el.dispatchEvent(new Event('input')); }); // by its summary
    assert.deepEqual(await cards(), ['Edge L']);
    await home.$eval('#motor-search', (el) => { el.value = ''; el.dispatchEvent(new Event('input')); });
    const menu = async (name, item) => {
      await home.evaluate((name) => [...document.querySelectorAll('#motor-grid .card')].find((c) => c.querySelector('h3').textContent === name).querySelector('.menu-wrap button').click(), name);
      await clickText(home, '#motor-grid .menu:not([hidden]) button', new RegExp(`^${item}$`));
    };
    await menu('Edge L', 'Duplicate');
    await dialogOpen(home, /Duplicate motor/);
    await clickText(home, 'dialog[open] button', /^Duplicate$/);
    await home.waitForFunction(() => document.querySelectorAll('#motor-grid .card').length === 2, { timeout: 20_000 });
    await menu('Edge L (copy)', 'Rename');
    await dialogOpen(home, /Rename motor/);
    await home.$eval('dialog[open] input', (el) => { el.value = 'Edge L, second'; });
    await clickText(home, 'dialog[open] button', /^Rename$/);
    await home.waitForFunction(() => [...document.querySelectorAll('#motor-grid .card h3')].some((h) => h.textContent === 'Edge L, second'), { timeout: 20_000 });
    await menu('Edge L, second', 'Delete');
    await dialogOpen(home, /Delete motor/);
    await clickText(home, 'dialog[open] button', /^Delete$/);
    await home.waitForFunction(() => document.querySelectorAll('#motor-grid .card').length === 1, { timeout: 20_000 });
    assert.equal(db.Motor.rows.size, 1, 'the custom motor stays (the copy had none)');
    await home.close();
  });

  await check('on a phone: nothing wider than the screen', async () => {
    for (const path of ['/motor.html', '/motor.html?new']) {
      const phone = await open(path, { width: 390, height: 844, isMobile: true, hasTouch: true });
      if (path.endsWith('new')) await next(phone, async () => {});
      else await phone.waitForSelector('#motor-grid .card', { timeout: 20_000 });
      const wide = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      await phone.screenshot({ path: join(out, `motor-edge-phone-${path.endsWith('new') ? 'sheet' : 'home'}.png`) });
      assert.ok(wide <= 1, `${path}: ${wide}px wider than the screen`);
      if (path.endsWith('new')) {
        await tab(phone, 'Casing Design');
        const casingWide = await phone.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('#sheet').scrollWidth) - innerWidth);
        await phone.screenshot({ path: join(out, 'motor-edge-phone-casing.png') });
        assert.ok(casingWide <= 1, `casing sheet: ${casingWide}px wider than the screen`);
        for (const [label, file] of [['Bolted Closure', 'closure'], ['Equations and method', 'closure-method']]) {
          await tab(phone, label);
          const closureWide = await phone.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('#sheet').scrollWidth) - innerWidth);
          await phone.screenshot({ path: join(out, `motor-edge-phone-${file}.png`) });
          assert.ok(closureWide <= 1, `${label}: ${closureWide}px wider than the screen`);
        }
      }
      await phone.close();
    }
  });

  await check('dark mode', async () => {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await tab(page, 'Data and Kn');
    await page.evaluate(() => document.querySelector('#sheet').scrollTo(0, 0));
    await page.screenshot({ path: join(out, 'motor-edge-dark.png') });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  });

  await check('no errors in the pages', async () => {
    assert.deepEqual(problems, []);
  });
} finally {
  await browser.close();
  await vite.close();
}
process.exit(failed ? 1 : 0);
