// The motor designer: a solid rocket motor worked out with Richard Nakka's SRM method, laid out as
// his SRM_2023 spreadsheet lays it out (its Data and Kn, Pressure, Performance, Nozzle Design,
// Output and Propellant data worksheets), with a Casing Design worksheet after his CASING.XLS
// (src/motor/casing.js) and a Bolted Closure Design for the bolts holding the forward closure or
// the nozzle (src/motor/closure.js, with its equations on a sheet of their own). The calculation is JSRM's, the Java version of SRM that
// METEOR runs (src/motor/calc.js); the worksheets' own cells are worked out as SRM does
// (src/motor/srm.js). Motors are saved (motorDesigns function), downloaded as .eng files, and added
// to the person's custom motors, which OpenRocket's motor selector lists in every design.
import './style.css';
import './motor/motor.css';
import { api, currentUser } from './base44.js';
import { $, h, icon, avatar, timeAgo, toast, modal, confirmDialog, promptDialog } from './common.js';
import { requirePlan } from './plan.js';
import { saveFile } from './lib/ork.js';
import { readMotorFile } from '../../server/src/motors.js';
import { grainAreas, simulate, startCalculator } from './motor/calc.js';
import {
  GRAIN_FIELDS, GRAINS, PROPELLANTS, TARGETS, cellNumber, engFile, engMissing, exampleMotor, grainDefaults, grainHoles, grainLength, grainOuterDiameter, hollowData,
  knTable, nozzleDesign, output, performance, propellant, shapeRows,
} from './motor/srm.js';
import { curveSvg, xyChart } from './motor/chart.js';
import {
  CASING_MATERIALS, HEAT, PSI_PER_MPA, casingMaterial, casingResult, materialProperties, suggestedCasing, targetUnder,
} from './motor/casing.js';
import {
  BOLT_GRADES, DRILL_POINT, LBF_PER_N, PRESSURE_FROM, TAPS, THREADS, boltGrade, closureDesign, closureInputs, closureMaterials, defaultClosure,
  nozzleBore, nozzleLength, rootDiameter, tap, thread,
} from './motor/closure.js';

for (const el of document.querySelectorAll('[data-icon]')) el.replaceWith(icon(el.dataset.icon));

const params = new URLSearchParams(location.search);
let me = null;
let record = null; // the saved motor (MotorDesign record) on show, or null
let model = null; // the worksheets' inputs (srm.js exampleMotor() has their shape)
let calc = null; // the latest results: { m, data, kn, result, perf, out, noz }
let problem = null; // why the latest calculation failed, or null
let sheet = 'data'; // Motor Design's worksheet
// What is shown, chosen at the top: the motor (SRM's worksheets, their tabs at the bottom), its
// casing (Nakka's CASING.XLS: one sheet) or its bolted closure (its sheet and its equations, tabs
// at the bottom).
let view = 'motor';
const VIEWS = [['motor', 'Motor Design'], ['casing', 'Casing Design'], ['closure', 'Bolted Closure']];
const CLOSURE_SHEETS = [['closure', 'Bolted Closure'], ['closure-method', 'Equations and method']];
let closurePage = 'closure'; // Bolted Closure's sheet
let dirty = false;
// "Use in OpenRocket" or ".eng" was asked for before the motor file's details were entered: until
// they are, the Output tab has a red dot and the cells still empty are marked.
let engAsked = false;

const SHEETS = [
  ['data', 'Data and Kn'],
  ['pressure', 'Pressure'],
  ['performance', 'Performance'],
  ['nozzle', 'Nozzle Design'],
  ['output', 'Output'],
  ['propellants', 'Propellant data'],
];

// ------------------------------------------------------------------ numbers in cells

const fmt = (v, digits) => (Number.isFinite(v) ? v.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }) : '–');

// ------------------------------------------------------------------ the model

const get = (path) => path.split('.').reduce((o, k) => o?.[k], model);
function set(path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, k) => o[k], model)[last] = value;
}

function markDirty() {
  dirty = true;
  $('#save').classList.add('unsaved');
}

/** The checks SRM's cells leave to the person, before the calculation: every value a number in range. */
function check(m) {
  const pos = (v, what) => {
    if (!(Number.isFinite(v) && v > 0)) throw new Error(`Enter ${what} (more than 0).`);
  };
  pos(m.chamber.diameter, 'the chamber diameter');
  pos(m.chamber.length, 'the chamber length');
  for (const [key, , desc, kind, most = 100] of GRAIN_FIELDS[m.grain.type]) {
    const v = m.grain[key];
    if (!Number.isFinite(v) || v < 0 || (kind !== 'zero' && v === 0)) throw new Error(`Enter the ${desc.toLowerCase()}.`);
    if (kind === 'count' && (v !== Math.round(v) || v > most)) throw new Error(`The ${desc.toLowerCase()} must be a whole number from 1 to ${most}.`);
  }
  // JSRM's own rules for the grain in the chamber, before the throat is worked out from them.
  if (grainOuterDiameter(m.grain) > m.chamber.diameter) throw new Error('The grain is wider than the chamber. Make the chamber wider or the grain narrower.');
  if (grainLength(m.grain) > m.chamber.length) throw new Error('The grain is longer than the chamber. Make the chamber longer, or the grain shorter.');
  if (m.throat.mode !== 'target') pos(m.throat.diameter, 'the throat diameter');
  const s = m.settings;
  if (!(s.densityRatio > 0 && s.densityRatio <= 1)) throw new Error('The density ratio is between 0 and 1.');
  if (!(s.combustionEfficiency > 0 && s.combustionEfficiency <= 1)) throw new Error('The combustion efficiency is between 0 and 1.');
  if (!(s.nozzleEfficiency > 0 && s.nozzleEfficiency <= 1)) throw new Error('The nozzle efficiency is between 0 and 1.');
  if (!s.optimal && !(s.expansionRatio >= 1)) throw new Error('The nozzle expansion ratio (Ae/At) is at least 1.');
  pos(s.ambientPressure, 'the ambient pressure');
  if (!(s.nozzleErosion >= 0)) throw new Error('The nozzle erosion is 0 or more.');
  if (!(s.erosiveThreshold >= 0) || !(s.erosiveCoefficient >= 0)) throw new Error('The erosive burning values are 0 or more.');
  if (!(s.convergence > 0 && s.convergence < 90) || !(s.divergence > 0 && s.divergence < 90)) throw new Error('The nozzle half-angles are between 0 and 90 degrees.');
}

/** The motor as MotorLab takes it (orcloud.bridge.MotorLab), with the throat worked out. */
function javaMotor(m, throat) {
  const s = m.settings;
  return {
    propellant: m.propellant,
    chamber: { diameter: m.chamber.diameter, length: m.chamber.length },
    throat,
    grain: m.grain,
    settings: {
      densityRatio: s.densityRatio, nozzleErosion: s.nozzleErosion, combustionEfficiency: s.combustionEfficiency,
      ambientPressure: s.ambientPressure, erosiveThreshold: s.erosiveThreshold, erosiveCoefficient: s.erosiveCoefficient,
      nozzleEfficiency: s.nozzleEfficiency, expansionRatio: s.optimal ? null : s.expansionRatio,
    },
  };
}

const areaCache = new Map();
function areasOf(grain, chamber) {
  const key = JSON.stringify(grain);
  if (!areaCache.has(key)) {
    const p = grainAreas(grain, chamber);
    p.catch(() => areaCache.delete(key));
    areaCache.set(key, p);
  }
  return areaCache.get(key);
}

/** Data and Kn's figures for a grain of any shape, from JSRM's areas (hollowData does the hollow cylinder). */
function shapeData(m, areas) {
  const p = propellant(m.propellant);
  const vc = Math.PI / 4 * m.chamber.diameter ** 2 * m.chamber.length;
  const vg = areas.volume[0];
  const density = m.settings.densityRatio * p.density;
  return {
    vc, lgo: grainLength(m.grain), vg, vl: vg / vc, idealDensity: p.density, density,
    mgrain: density * vg / 1000 / 1000, abo: areas.burningArea[0], endArea: areas.endSurface[0],
  };
}

// ------------------------------------------------------------------ the calculation

let generation = 0;
let started = false;
let timer = null;

function recalcSoon() {
  clearTimeout(timer);
  timer = setTimeout(recalc, 350);
}

// One calculation at a time: a star or finocyl grain takes seconds, and changes made meanwhile are
// worked out together once it is done, not one after another.
let calculating = false;
let again = false;
// The calculator keeps the last four grains it has worked out (MotorLab), so only a new grain is
// slow; a change to the nozzle, propellant, chamber or settings is not. These are their JSON.
let keptGrains = [];

async function recalc() {
  if (calculating) {
    again = true;
    return;
  }
  calculating = true;
  try {
    await calculate();
  } finally {
    calculating = false;
    if (again) {
      again = false;
      recalc();
    }
  }
}

async function calculate() {
  const mine = ++generation;
  const m = structuredClone(model);
  const grainKey = JSON.stringify(m.grain);
  const slow = ['finocyl', 'star'].includes(m.grain.type) && !keptGrains.includes(grainKey) ? ' (a new grain of this shape can take 10 seconds or more)' : '';
  status(started ? `Calculating…${slow}` : 'Starting the calculator (the first time takes a few seconds)…', 'busy');
  let asked = false; // whether Java was asked (until then, it may still be starting)
  let throat = null; // as worked out for the target pressure
  try {
    check(m);
    let data;
    let rows;
    let abmax;
    let web;
    if (m.grain.type === 'hollow') {
      data = hollowData(m);
      if (!Number.isFinite(data.xinc)) throw new Error('Leave the core or the outer surface exposed: with both inhibited, the grain can only burn from its ends, which SRM does not model.');
      rows = data.rows;
      abmax = data.abmax;
      web = data.web;
    } else {
      asked = true;
      const areas = await areasOf(m.grain, m.chamber);
      data = shapeData(m, areas);
      rows = shapeRows(areas);
      abmax = Math.max(...areas.burningArea);
      web = 1;
    }
    const kn = knTable(m, rows, abmax, web);
    if (!(kn.dto > 0)) throw new Error('The grain has no burning area.');
    throat = kn.dto;
    asked = true;
    const result = await simulate(javaMotor(m, kn.dto));
    keptGrains = [grainKey, ...keptGrains.filter((k) => k !== grainKey)].slice(0, 4);
    started = true;
    if (mine !== generation) return;
    // Beyond the pressures the propellant's burn rate was measured at, JSRM (as SRM's own lookup)
    // goes on with the last range of burn rate data: worked out, but said to be extrapolated.
    const upTo = propellant(m.propellant).burnUpTo;
    const peak = result.summary.maxPressure + m.settings.ambientPressure;
    const warning = peak > upTo
      ? `The peak chamber pressure (${fmt(peak, 1)} MPa) is beyond ${m.propellant}’s measured burn rate data (up to ${fmt(upTo, 1)} MPa). Above it the burn rate is extrapolated, as SRM and METEOR do, and a real motor may burst. Use a bigger throat, or less burning area.`
      : null;
    calc = {
      m, data, kn, result, warning,
      perf: performance(m, result, kn),
      out: output(result),
      noz: nozzleDesign(m, kn.dto, result.nozzle.exitDiameter),
    };
    problem = null;
    showResult(true);
  } catch (e) {
    if (asked) started = true;
    if (mine !== generation) return;
    calc = null;
    problem = e.message;
    // With the throat from the target pressure, the throat is not theirs to narrow: say what to change.
    if (m.throat.mode === 'target' && throat && /throat is wider than the grain’s core/.test(problem)) {
      problem = `The throat that gives this target pressure (${fmt(throat, 2)} mm) is wider than the grain’s core (${fmt(m.grain.coreDiameter, 2)} mm). Choose a higher target pressure, or make the core wider.`;
    }
    status('Not calculated: see the worksheet.', 'error');
  }
  fill();
  // How many calculations have finished, for anything waiting on the next (test/motor-edges-e2e.mjs).
  $('#status').dataset.calculations = String(++calculations);
}
let calculations = 0;

function status(text, kind) {
  const el = $('#status');
  el.textContent = text;
  el.dataset.kind = kind;
}

/**
 * The casing (Casing Design), once it is theirs, against this motor's peak chamber pressure (JSRM's,
 * above the air outside: what the casing holds): { level, text } past its design or burst pressure,
 * else null. A casing that cannot be worked out says so on its own sheet, not here.
 */
function casingWarning() {
  const c = model?.casing;
  if (!c?.set || !calc) return null;
  let r;
  try {
    r = casingResult(c);
  } catch {
    return null;
  }
  const peak = calc.result.summary.maxPressure;
  const p = (v) => `${fmt(v, 2)} MPa`;
  if (peak >= r.burstPressure) {
    return { level: 'burst', text: `The peak chamber pressure (${p(peak)}) is at or above the casing’s burst pressure (${p(r.burstPressure)}): it would likely burst. Use a stronger casing, or a bigger throat (a lower target pressure).` };
  }
  if (peak > r.designPressure) {
    return { level: 'design', text: `The peak chamber pressure (${p(peak)}) is above the casing’s design pressure (${p(r.designPressure)}, with a design factor of ${fmt(c.designFactor, 2)}): the casing may stretch for good. Use a stronger casing, or a bigger throat (a lower target pressure).` };
  }
  return null;
}

/** The status line for a motor worked out, with its warnings; not over a calculation under way. */
function showResult(force = false) {
  if (!calc || problem || (!force && $('#status').dataset.kind === 'busy')) return;
  const cw = casingWarning();
  const notes = [calc.warning ? 'pressure beyond the burn rate data' : null, cw ? (cw.level === 'burst' ? 'beyond the casing’s burst pressure' : 'above the casing’s design pressure') : null,
    closureWarning()?.status].filter(Boolean);
  status(`${calc.out.designation} · ${fmt(calc.out.totalImpulse, 1)} N·s · Isp ${fmt(calc.out.isp, 1)} s${notes.map((n) => ` · ${n}`).join('')}`, notes.length ? 'warn' : 'ok');
}

// ------------------------------------------------------------------ cells

/** An input cell (blue, as SRM's), bound to `path` in the model. */
function numCell(path, { digits = null, onChange = null, recalc: again = true } = {}) {
  const v = get(path);
  // To 15 digits, as Excel shows a cell (and as a formula's result shows once it is left): drawn
  // again after =25.4*1.22, the cell shows 30.988, not 30.987999999999996.
  const shown = (x) => String(Number(x.toPrecision(15)));
  const input = h('input', { class: 'wb-in', type: 'text', inputmode: 'decimal', value: v == null || Number.isNaN(v) ? '' : digits == null ? shown(v) : fmt(v, digits), 'aria-label': path });
  const apply = (value) => {
    set(path, value);
    markDirty();
    redrawLive();
    onChange?.(value);
    if (again) recalcSoon();
    else fill();
  };
  // A number is worked out as it is typed. Anything else (an empty cell, half a formula such as
  // =25.4*) waits until the cell is left, as a spreadsheet waits for Enter: the sheet does not flash
  // an error at each keystroke on the way to a number.
  input.addEventListener('input', () => {
    const n = cellNumber(input.value);
    input.classList.remove('bad');
    if (input.value.trim() !== '' && Number.isFinite(n)) apply(n);
    // On the way to a number, past one (=25.4 on the way to =25.4*18.5): not worked out after all.
    else clearTimeout(timer);
  });
  // Left: a cell that is not a number is shaded (as SRM's would be) and said to be; a formula shows
  // its result, to 15 digits as Excel shows it (=25.4*3 shows 76.2; the cell keeps the exact number).
  input.addEventListener('change', () => {
    const text = input.value.trim();
    const n = cellNumber(input.value);
    if (text === '' || !Number.isFinite(n)) {
      input.classList.toggle('bad', text !== '');
      apply(text === '' ? null : n);
      return;
    }
    if (text.startsWith('=')) input.value = shown(n);
  });
  return input;
}

/** A drop-down cell (SRM's are shaded, with "select" beside them). */
function selectCell(path, options, { onChange = null, recalc: again = true } = {}) {
  const sel = h('select', { class: 'wb-sel', 'aria-label': path }, ...options.map(([value, label]) => h('option', { value, selected: get(path) === value }, label)));
  sel.onchange = () => {
    set(path, sel.value);
    markDirty();
    onChange?.();
    if (again) recalcSoon();
    else fill();
  };
  return sel;
}

/** A worked-out cell, filled after each calculation from `value(calc)`. */
function out(value, digits, { cls = '', unitFor = null } = {}) {
  const el = h('span', { class: `wb-out ${cls}` });
  outputs.push(() => {
    let v = null;
    try {
      v = calc ? value(calc) : null;
    } catch {
      v = null;
    }
    if (typeof v === 'string') {
      el.textContent = v;
      el.removeAttribute('title');
    } else {
      el.textContent = fmt(v, digits);
      if (Number.isFinite(v)) el.title = String(v); // the full number, as the spreadsheet keeps it
      else el.removeAttribute('title');
    }
    if (unitFor) el.dataset.unit = unitFor(v);
  });
  return el;
}

let outputs = [];
let regions = [];

/** A part of the sheet drawn again after each calculation (charts, tables). */
function region(draw, cls = '') {
  const el = h('div', { class: `wb-region ${cls}` });
  regions.push(() => {
    try {
      el.replaceChildren(...[].concat(calc ? draw(calc) ?? [] : []));
    } catch {
      el.replaceChildren();
    }
  });
  return el;
}

/** A part of the sheet drawn from the inputs alone, at once and whether or not they work out (the grain). */
function liveRegion(draw, cls = '') {
  const el = h('div', { class: `wb-region ${cls}` });
  const redraw = () => {
    try {
      el.replaceChildren(...[].concat(draw() ?? []));
    } catch {
      el.replaceChildren();
    }
  };
  live.push(redraw);
  regions.push(redraw);
  return el;
}
let live = [];
const redrawLive = () => live.forEach((f) => f());

/** A row of a worksheet: symbol, cell, unit, description. */
const row = (sym, cell, unit = '', desc = '', cls = '') => h('div', { class: `wb-row ${cls}` },
  h('span', { class: 'wb-sym', html: sym }), h('span', { class: 'wb-cell' }, cell), h('span', { class: 'wb-unit', html: unit }), h('span', { class: 'wb-desc' }, desc));
const section = (text) => h('div', { class: 'wb-section' }, text);
const hint = (text) => h('span', { class: 'wb-hint' }, text);
const box = (title, ...rows) => h('div', { class: 'wb-box' }, title ? h('div', { class: 'wb-box-title' }, title) : null, ...rows);
const boxRow = (label, cell, unit = '') => h('div', { class: 'wb-box-row' }, h('span', { html: label }), cell, h('span', { html: unit }));

function fill() {
  for (const f of outputs) f();
  for (const f of regions) f();
  const err = $('#wb-error');
  if (err) {
    const warning = !problem && [calc?.warning, casingWarning()?.text, closureWarning()?.text].filter(Boolean).join(' ');
    err.hidden = !problem && !warning;
    err.classList.toggle('warn', !!warning);
    err.textContent = problem ? `Error: ${problem}` : warning ? `Warning: ${warning}` : '';
  }
  markEngDetails();
  showResult();
}

/** The motor file's details still wanted (once asked for): some of 'diameter', 'length', 'hardwareMass'. */
const engWanted = () => (engAsked ? engMissing(model.eng) : []);

/** The Output tab's red dot, and the motor file's cells still empty, while its details are wanted. */
function markEngDetails() {
  const wanted = engWanted();
  $('#views')?.querySelector('button[data-view="motor"]')?.classList.toggle('needs', wanted.length > 0 && view !== 'motor');
  const tab = $('#tabs')?.querySelector('button[data-sheet="output"]');
  if (tab) {
    tab.classList.toggle('needs', wanted.length > 0);
    if (wanted.length) tab.setAttribute('aria-label', 'Output: the motor file needs details');
    else tab.removeAttribute('aria-label');
    tab.title = wanted.length ? 'Enter the motor file’s details here' : '';
  }
  for (const key of ['diameter', 'length', 'hardwareMass']) {
    document.querySelector(`input[aria-label="eng.${key}"]`)?.classList.toggle('missing', wanted.includes(key));
  }
  if (!wanted.length) engAsked = false;
}

/** On the Output sheet, while the motor file's details are wanted: its box in view, at the first one. */
function revealEngDetails() {
  const [first] = engWanted();
  if (view !== 'motor' || sheet !== 'output' || !first) return;
  const input = document.querySelector(`input[aria-label="eng.${first}"]`);
  input?.focus({ preventScroll: true });
  (input?.closest('.wb-eng') ?? input)?.scrollIntoView({ block: 'center' });
}

// ------------------------------------------------------------------ the worksheets

function renderSheet() {
  outputs = [];
  regions = [];
  live = [];
  const draw = {
    data: dataSheet, pressure: pressureSheet, performance: performanceSheet, nozzle: nozzleSheet, output: outputSheet, propellants: propellantSheet,
  }[sheet];
  const drawn = view === 'casing' ? casingSheet : view === 'closure' ? (closurePage === 'closure-method' ? closureMethodSheet : closureSheet) : draw;
  const credit = view === 'closure'
    ? 'Bolted closure: the checks of a bolted joint loaded in shear (Shigley), with the MIT Rocket Team’s radial bolt calculation. Predictions, not guarantees: pressure-test the casing and its closures with water (a hydrostatic test) before a static fire.'
    : 'Calculation: JSRM 3.3, the Java version of Richard Nakka’s SRM_2023 that METEOR runs. Predictions, not guarantees: test a motor statically before flying it.';
  $('#sheet').replaceChildren(h('div', { class: 'wb-paper' }, h('div', { class: 'wb-error', id: 'wb-error', hidden: true }), ...drawn(), h('p', { class: 'wb-credit' }, credit)));
  renderBottomTabs();
  for (const b of $('#views').querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.view === view);
    b.setAttribute('aria-selected', String(b.dataset.view === view));
  }
  fill();
}

function renderTabs() {
  $('#views').replaceChildren(...VIEWS.map(([key, label]) => {
    const b = h('button', { type: 'button', role: 'tab', 'data-view': key }, label);
    b.onclick = () => {
      if (view === key) return;
      view = key;
      renderSheet();
      $('#sheet').scrollTop = 0;
      if (view === 'motor') revealEngDetails();
    };
    return b;
  }));
}

/** The tabs at the bottom: Motor Design's worksheets, or Bolted Closure's sheet and its equations; none for the casing. */
function renderBottomTabs() {
  const tabs = $('#tabs');
  tabs.hidden = view === 'casing';
  if (view === 'casing') return;
  const [list, current] = view === 'closure' ? [CLOSURE_SHEETS, closurePage] : [SHEETS, sheet];
  if (tabs.dataset.for !== view) {
    tabs.dataset.for = view;
    tabs.setAttribute('aria-label', view === 'closure' ? 'Bolted Closure' : 'Worksheets');
    tabs.replaceChildren(...list.map(([key, label]) => {
      const b = h('button', { type: 'button', 'data-sheet': key }, label);
      b.onclick = () => {
        if (view === 'closure') closurePage = key;
        else sheet = key;
        renderSheet();
        $('#sheet').scrollTop = 0;
        if (view === 'motor') revealEngDetails();
      };
      return b;
    }));
  }
  for (const b of tabs.querySelectorAll('button')) b.classList.toggle('active', b.dataset.sheet === current);
}

const SURFACES = [['inhibited', 'Inhibited'], ['exposed', 'Exposed']];

function dataSheet() {
  const g = model.grain;
  const hollow = g.type === 'hollow';
  const title = h('input', { class: 'wb-title-in', type: 'text', value: model.title ?? '', maxlength: 200, 'aria-label': 'Title' });
  const subtitle = h('input', { class: 'wb-title-in', type: 'text', value: model.subtitle ?? '', maxlength: 200, 'aria-label': 'Second title line' });
  title.oninput = () => {
    model.title = title.value;
    markDirty();
  };
  subtitle.oninput = () => {
    model.subtitle = subtitle.value;
    markDirty();
  };
  // SRM's title line "utilizing KNDX propellant." names the propellant: while it still reads so, it
  // follows the propellant chosen (it goes into the motor file's description in OpenRocket).
  const followPropellant = () => {
    const named = /^utilizing (.+) propellant\.$/.exec(model.subtitle ?? '');
    if (named && PROPELLANTS.some((p) => p.name === named[1])) {
      model.subtitle = `utilizing ${model.propellant} propellant.`;
      subtitle.value = model.subtitle;
    }
  };
  const grainRows = GRAIN_FIELDS[g.type].map(([key, sym, desc, kind]) => row(sym, numCell(`grain.${key}`, { digits: kind === 'count' ? 0 : null }), kind === 'count' ? '' : 'mm', desc));
  const surfaces = hollow
    ? [row('Outer surface:', [selectCell('grain.outer', SURFACES), hint('select')]), row('Core surface:', [selectCell('grain.core', SURFACES), hint('select')]),
      row('Ends surface:', [selectCell('grain.ends', SURFACES), hint('select')])]
    : g.type === 'endBurner' ? [] : [row('Ends surface:', [selectCell('grain.ends', SURFACES), hint('select')])];
  const throat = model.throat.mode === 'target'
    ? [row('<b class="wb-label">Target MEOP:</b>', [selectCell('throat.target', TARGETS.map(([l]) => [l, l])), hint('select')], '', 'Maximum chamber pressure (target)'),
      row('<b class="wb-label">Kn max:</b>', out((c) => c.kn.knTarget, 0), '', 'Ratio of burning area / throat area (max)'),
      row('A<sub>to</sub>', out((c) => c.kn.at, 0), 'mm²', 'Throat cross-section area (initial)'),
      row('<b>D<sub>to</sub></b>', out((c) => c.kn.dto, 3, { cls: 'strong' }), 'mm', h('b', {}, 'Throat diameter (initial)'))]
    : [row('<b>D<sub>to</sub></b>', numCell('throat.diameter'), 'mm', h('b', {}, 'Throat diameter (initial)')),
      row('A<sub>to</sub>', out((c) => c.kn.at, 0), 'mm²', 'Throat cross-section area (initial)')];
  // Switched to a throat of their own: it starts as the throat the target pressure gave (to 0.01 mm),
  // so the motor stays as it was, rather than as an old diameter that may not fit the grain.
  const throatMode = selectCell('throat.mode', [['target', 'From the target pressure (SRM)'], ['diameter', 'Throat diameter as given']], {
    onChange: () => {
      if (model.throat.mode === 'diameter' && calc?.m.throat.mode === 'target' && calc.kn.dto > 0) model.throat.diameter = Math.round(calc.kn.dto * 100) / 100;
      renderSheet();
    },
  });
  const grainType = selectCell('grain.type', Object.entries(GRAINS).map(([k, v]) => [k, v.label]), {
    onChange: () => {
      model.grain = grainDefaults(model.grain.type, model.chamber.diameter);
      renderSheet();
    },
  });
  const left = [
    h('h3', { class: 'wb-heading' }, 'Basic Data and K', h('sub', {}, 'n'), ' Calculation'),
    row('<b class="wb-label">Title:</b>', h('div', { class: 'wb-title' }, title, subtitle)),
    h('div', { class: 'wb-tip' }, h('b', {}, 'Hint! '), 'To enter inches, type =25.4*', h('i', {}, 'number'), ' where ', h('i', {}, 'number'), ' is the dimension in inches.'),
    section('Motor chamber:'),
    row('D<sub>c</sub>', numCell('chamber.diameter'), 'mm', 'Chamber diameter (inside)'),
    row('L<sub>c</sub>', numCell('chamber.length'), 'mm', 'Chamber length (inside)'),
    row('V<sub>c</sub>', out((c) => c.data.vc, 0), 'mm³', 'Chamber volume (empty)'),
    section('Propellant grain:'),
    row('Propellant type', [selectCell('propellant', PROPELLANTS.map((p) => [p.name, p.name]), { onChange: followPropellant }), hint('select')], '', h('a', { href: '#', onclick: (e) => { e.preventDefault(); sheet = 'propellants'; renderSheet(); } }, 'See Propellant data')),
    row('Grain shape', [grainType, hint('select')], '', hollow ? 'SRM’s grain (BATES)' : 'METEOR’s grain (JSRM geometry, not part of SRM)'),
    ...grainRows,
    ...surfaces,
    row('L<sub>go</sub>', out((c) => c.data.lgo, 0), 'mm', 'Grain length (initial)'),
    row('V<sub>g</sub>', out((c) => c.data.vg, 0), 'mm³', 'Grain volume (initial)'),
    row('V<sub>l</sub>', out((c) => c.data.vl, 3), '', 'Volumetric loading fraction'),
    row('ρ′ <small>grain</small>', out((c) => c.data.idealDensity, 3), 'g/cm³', 'Grain ideal density'),
    row('', numCell('settings.densityRatio'), '', 'Density ratio (actual/ideal)'),
    row('ρ <small>grain</small>', out((c) => c.data.density, 3), 'g/cm³', 'Grain actual density'),
    row('m <small>grain</small>', out((c) => c.result.summary.grainMass, 3), 'kg.', 'Grain mass (initial)'),
    ...(hollow ? [
      row('A<sub>beo</sub>', out((c) => c.data.abeo, 0), 'mm²', 'End burning area (initial)'),
      row('A<sub>bco</sub>', out((c) => c.data.abco, 0), 'mm²', 'Core burning area (initial)'),
      row('A<sub>bso</sub>', out((c) => c.data.abso, 0), 'mm²', 'Outer surface burning area (initial)'),
    ] : []),
    row('A<sub>bo</sub>', out((c) => c.data.abo, 0), 'mm²', 'Total burning area (initial)'),
    section('Nozzle:'),
    row('Throat', [throatMode]),
    ...throat,
    row('e', numCell('settings.nozzleErosion'), 'mm', 'Nozzle erosion'),
    row('D<sub>tf</sub>', out((c) => c.kn.dtf, 2), 'mm', 'Throat diameter (final)'),
  ];
  const right = [
    // (Drawn from the results' own grain: a newly chosen shape shows once it is worked out.)
    region((c) => {
      const bates = c.m.grain.type === 'hollow';
      return xyChart({
        title: 'Kn vs web regression',
        x: bates ? { title: 'Web regression, x', unit: 'mm' } : { title: 'Web burnt', unit: '%' },
        y: { title: 'Kn', unit: '' },
        series: [{ label: 'Kn', color: 'var(--srm-series)', points: c.kn.rows.map((r) => [bates ? r.x : r.progress * 100, r.kn]) }],
      }, { yFrom0: false });
    }),
    region((c) => box(null, boxRow('K<sub>n max</sub>', h('b', {}, fmt(c.kn.knMax, 0))), boxRow('K<sub>n min</sub>', h('b', {}, fmt(c.kn.knMin, 0))), boxRow('K<sub>n avg</sub>', h('b', {}, fmt(c.kn.knAvg, 0)))), 'wb-results'),
    liveRegion(() => grainSvg(model.grain, model.chamber.diameter), 'wb-grain'),
  ];
  const table = h('details', { class: 'wb-table-wrap', open: true }, h('summary', {}, 'Kn table'),
    region((c) => (c.m.grain.type === 'hollow' ? knTableHollow(c) : knTableShape(c))));
  return [h('div', { class: 'wb-cols' }, h('div', { class: 'wb-left' }, ...left), h('div', { class: 'wb-right' }, ...right)), table];
}

function knTableHollow(c) {
  const head = ['Interval', 'x', 'd', 'D', 'L', 't<sub>web</sub>', 'A<sub>be</sub>', 'A<sub>bc</sub>', 'A<sub>bs</sub>', 'A<sub>b</sub> total', 'A<sub>t</sub>', 'K<sub>n</sub>'];
  const units = ['', 'mm', 'mm', 'mm', 'mm', 'mm', 'mm²', 'mm²', 'mm²', 'mm²', 'mm²', ''];
  return h('table', { class: 'wb-table' },
    h('thead', {}, h('tr', {}, ...head.map((x) => h('th', { html: x }))), h('tr', { class: 'units' }, ...units.map((x) => h('th', { html: x })))),
    h('tbody', {}, ...c.kn.rows.map((r) => h('tr', {}, h('td', {}, String(r.i)),
      ...[[r.x, 2], [r.d, 2], [r.D, 2], [r.L, 1], [r.tweb, 2], [r.abe, 0], [r.abc, 0], [r.abs, 0], [r.ab, 0], [r.at, 1], [r.kn, 1]]
        .map(([v, d]) => h('td', { title: String(v) }, fmt(v, d)))))));
}

function knTableShape(c) {
  return h('table', { class: 'wb-table' },
    h('thead', {}, h('tr', {}, ...['Interval', 'Web burnt', 'A<sub>b</sub>', 'A<sub>t</sub>', 'K<sub>n</sub>'].map((x) => h('th', { html: x }))),
      h('tr', { class: 'units' }, ...['', '%', 'mm²', 'mm²', ''].map((x) => h('th', { html: x })))),
    h('tbody', {}, ...c.kn.rows.map((r) => h('tr', {}, h('td', {}, String(r.i)),
      ...[[r.progress * 100, 0], [r.ab, 0], [r.at, 1], [r.kn, 1]].map(([v, d]) => h('td', { title: String(v) }, fmt(v, d)))))));
}

function pressureSheet() {
  const left = [
    h('h3', { class: 'wb-heading' }, 'Rocket Motor chamber pressure'),
    row('R′', out((c) => c.perf.runiv, 0), 'J/mol-K', 'Universal gas constant'),
    row('M', out((c) => c.perf.M, 2), 'kg/kmol', 'Effective molecular wt. of products'),
    row('R', out((c) => c.perf.R, 1), 'J/kg-K', 'Specific gas constant'),
    row('k', out((c) => c.perf.k, 4), '', 'Ratio of specific heats, mixture'),
    row('η<sub>c</sub>', numCell('settings.combustionEfficiency'), '', 'Combustion efficiency'),
    row('T<sub>o</sub>', out((c) => c.perf.T0, 0), 'K', 'Ideal combustion temperature'),
    row('T<sub>o act</sub>', out((c) => c.perf.To, 0), 'K', 'Actual chamber temperature'),
    row('P<sub>atm</sub>', numCell('settings.ambientPressure'), 'MPa', 'Ambient pressure'),
    row('c*', out((c) => c.perf.cstar, 0), 'm/s', 'Characteristic exhaust velocity'),
    row('G*', numCell('settings.erosiveThreshold'), '', 'Propellant erosive burning area ratio threshold'),
    row('k<sub>v</sub>', numCell('settings.erosiveCoefficient'), '', 'Propellant erosive burning velocity coefficient'),
  ];
  const right = [
    region((c) => xyChart({
      title: 'Chamber pressure vs time', x: { title: 'Time', unit: 's' }, y: { title: 'Chamber pressure', unit: 'MPa' },
      series: [{ label: 'Chamber pressure', color: 'var(--srm-series)', points: c.result.lines.t.map((t, i) => [t, c.result.lines.pressure[i]]) }],
    })),
    region((c) => box(null, boxRow('P<sub>max</sub> =', h('b', {}, fmt(c.result.summary.maxPressure, 2)), 'MPa'),
      boxRow('', h('b', {}, fmt(c.perf.maxPressurePsi, 0)), 'psi'),
      boxRow('t <sub>burn</sub> =', h('b', {}, fmt(c.perf.burnTime, 3)), 's.'),
      boxRow('t <sub>thrust</sub> =', h('b', {}, fmt(c.perf.thrustTime, 3)), 's.')), 'wb-results'),
  ];
  const table = h('details', { class: 'wb-table-wrap' }, h('summary', {}, 'Pressure table (each line of the calculation)'),
    region((c) => {
      const L = c.result.lines;
      const patm = c.m.settings.ambientPressure;
      return h('table', { class: 'wb-table' },
        h('thead', {}, h('tr', {}, ...['Line', 't', 'P<sub>o</sub>', 'P<sub>o</sub>', 'P<sub>o</sub>', 'K<sub>n</sub>', 'ṁ nozzle', 'm grain'].map((x) => h('th', { html: x }))),
          h('tr', { class: 'units' }, ...['', 's', 'MPa (abs)', 'MPa (gage)', 'psig', '', 'kg/s', 'kg'].map((x) => h('th', { html: x })))),
        h('tbody', {}, ...L.t.map((t, i) => h('tr', {}, h('td', {}, String(i)),
          ...[[t, 4], [L.pressure[i] + patm, 3], [L.pressure[i], 3], [L.pressure[i] / 0.006895, 0], [L.kn[i], 1], [L.massFlow[i], 4], [L.grainMass[i], 4]]
            .map(([v, d]) => h('td', { title: String(v) }, fmt(v, d)))))));
    }));
  return [h('div', { class: 'wb-cols' }, h('div', { class: 'wb-left' }, ...left), h('div', { class: 'wb-right' }, ...right)), table];
}

function performanceSheet() {
  const optimal = h('label', { class: 'wb-check' }, h('input', { type: 'checkbox', checked: !!model.settings.optimal }), 'Optimal (METEOR: the best ratio for this motor)');
  optimal.querySelector('input').onchange = (e) => {
    model.settings.optimal = e.target.checked;
    markDirty();
    renderSheet();
    recalcSoon();
  };
  const left = [
    h('h3', { class: 'wb-heading' }, 'Rocket Motor Performance'),
    row('k', out((c) => c.perf.k, 4), '', 'Ratio of specific heats, mixture'),
    row('η <small>noz</small>', numCell('settings.nozzleEfficiency'), '', 'Nozzle efficiency'),
    row('A<sub>e</sub>/A<sub>t</sub>', model.settings.optimal ? out((c) => c.result.nozzle.expansion, 2) : numCell('settings.expansionRatio'), '', 'Nozzle expansion ratio (initial)'),
    row('', optimal),
    row('P<sub>atm</sub>', out((c) => c.m.settings.ambientPressure, 3), 'MPa', 'Ambient pressure'),
    row('A<sub>to</sub>', out((c) => c.kn.at, 1), 'mm²', 'Throat cross-section area (initial)'),
    row('A<sub>e</sub>', out((c) => c.perf.exitArea, 1), 'mm²', 'Nozzle exit cross-section area'),
    row('M<sub>eo</sub>', out((c) => c.result.nozzle.machInitial, 3), '', 'Mach No. at nozzle exit (initial)'),
    row('M<sub>ef</sub>', out((c) => c.result.nozzle.machFinal, 3), '', 'Mach No. at nozzle exit (final)'),
    row('D<sub>e</sub>', out((c) => c.result.nozzle.exitDiameter, 2), 'mm', 'Nozzle exit diameter'),
    row('A<sub>e</sub>/A<sub>t</sub> <small>opt</small>', out((c) => c.perf.optimalAtPmax, 3), '', 'Optimum nozzle expansion ratio at P<sub>o max</sub>'.replace(/<[^>]+>/g, '')),
    row('A<sub>e</sub>/A<sub>t</sub> <small>opt</small>', out((c) => c.result.nozzle.optimalExpansion, 3), '', 'Avg. optimum nozzle expansion ratio'),
    row('w <small>f</small>', out((c) => c.perf.webFraction ?? '–', 3), '', 'Web fraction'),
    row('C<sub>F max</sub>', out((c) => c.perf.cfMax, 3), '', 'Thrust coefficient, maximum'),
    row('<b class="wb-red">F <small>max</small></b>', out((c) => c.result.summary.maxThrust, 0, { cls: 'red strong' }), '<b class="wb-red">N.</b>', 'Maximum thrust'),
    row('<b class="wb-red">I <small>t</small></b>', out((c) => c.result.summary.totalImpulse, 0, { cls: 'red strong' }), '<b class="wb-red">N-sec.</b>', 'Total impulse'),
    row('<b class="wb-red">I<small>sp</small></b>', out((c) => c.result.summary.isp, 1, { cls: 'red strong' }), '<b class="wb-red">sec.</b>', 'Specific impulse, delivered'),
    row('<b class="wb-red">Class:</b>', out((c) => c.result.summary.motorClass, 0, { cls: 'red strong' }), '', 'Motor classification'),
  ];
  const right = [
    region((c) => xyChart({
      title: 'Thrust vs time', x: { title: 'Time', unit: 's' }, y: { title: 'Thrust', unit: 'N' },
      series: [{ label: 'Thrust', color: 'var(--srm-series)', points: c.result.lines.t.map((t, i) => [t, c.result.lines.thrust[i]]) }],
    })),
    region((c) => box(null, boxRow('F <sub>max</sub> =', h('b', {}, fmt(c.result.summary.maxThrust, 0)), 'N.'),
      boxRow('F <sub>avg</sub> =', h('b', {}, fmt(c.perf.averageThrust, 0)), 'N.'),
      boxRow('t <sub>thrust</sub> =', h('b', {}, fmt(c.perf.thrustTime, 3)), 'sec.'),
      boxRow('', h('b', {}, fmt(c.result.summary.maxThrust / 4.4482, 0)), 'lbf max'),
      boxRow('', h('b', {}, fmt(c.perf.averageThrust / 4.4482, 0)), 'lbf avg')), 'wb-results'),
  ];
  const table = h('details', { class: 'wb-table-wrap' }, h('summary', {}, 'Performance table (each line of the calculation)'),
    region((c) => {
      const L = c.result.lines;
      const patm = c.m.settings.ambientPressure;
      let impulse = 0;
      return h('table', { class: 'wb-table' },
        h('thead', {}, h('tr', {}, ...['Line', 't', 'P<sub>o</sub>', 'F', 'F', 'I<sub>t</sub>'].map((x) => h('th', { html: x }))),
          h('tr', { class: 'units' }, ...['', 's', 'MPa (abs)', 'N', 'lbf', 'N-s'].map((x) => h('th', { html: x })))),
        h('tbody', {}, ...L.t.map((t, i) => {
          if (i > 0) impulse += (L.thrust[i] + L.thrust[i - 1]) / 2 * (t - L.t[i - 1]);
          return h('tr', {}, h('td', {}, String(i)),
            ...[[t, 4], [L.pressure[i] + patm, 3], [L.thrust[i], 1], [L.thrust[i] / 4.4482, 1], [impulse, 1]].map(([v, d]) => h('td', { title: String(v) }, fmt(v, d))));
        })));
    }));
  return [h('div', { class: 'wb-cols' }, h('div', { class: 'wb-left' }, ...left), h('div', { class: 'wb-right' }, ...right)), table];
}

function nozzleSheet() {
  const left = [
    h('h3', { class: 'wb-heading' }, 'Nozzle Design'),
    row('β', numCell('settings.convergence'), 'degrees', 'Nozzle convergence half-angle'),
    row('α', numCell('settings.divergence'), 'degrees', 'Nozzle divergence half-angle'),
    h('div', { class: 'wb-gap' }),
    row('D<sub>c</sub>', out((c) => c.m.chamber.diameter, 0), 'mm', 'Chamber inside diameter'),
    row('D<sub>t</sub>', out((c) => c.kn.dto, 2), 'mm', 'Nozzle throat diameter'),
    row('D<sub>e</sub>', out((c) => c.result.nozzle.exitDiameter, 2), 'mm', 'Nozzle exit diameter'),
    row('D<sub>e opt</sub>', out((c) => c.result.nozzle.optimalExitDiameter, 2), 'mm', 'Optimum nozzle exit diameter'),
    h('div', { class: 'wb-gap' }),
    row('<b>L<sub>c</sub></b>', out((c) => c.noz.lconv, 2, { cls: 'strong' }), 'mm', h('b', {}, 'Convergence length')),
    row('<b>L<sub>d</sub></b>', out((c) => c.noz.ldiv, 2, { cls: 'strong' }), 'mm', h('b', {}, 'Divergence length')),
    row('<b>L<sub>o</sub></b>', out((c) => c.noz.overall, 2, { cls: 'strong' }), 'mm', h('b', {}, 'Overall length')),
  ];
  const right = [region((c) => nozzleSvg(c), 'wb-nozzle')];
  return [h('div', { class: 'wb-cols' }, h('div', { class: 'wb-left' }, ...left), h('div', { class: 'wb-right' }, ...right))];
}

// ------------------------------------------------------------------ Casing Design (Nakka's CASING.XLS)

/**
 * The casing's values, there from the first look: Nakka's example tube (6061-T6511, 0.065 in wall)
 * around the chamber, following the chamber until anything here is changed. From then on (`set`)
 * the casing is theirs, and every sheet checks the motor's pressure against it.
 */
function casingModel() {
  if (!model.casing?.set) model.casing = suggestedCasing(model.chamber.diameter);
  return model.casing;
}

/** The casing worked out now, or throws (its error, in the site's words). */
const casingNow = () => casingResult(model.casing);

/** A worked-out cell drawn from the inputs alone, as they are typed (the casing's). */
function liveOut(value, digits, { cls = '' } = {}) {
  const el = h('span', { class: `wb-out ${cls}` });
  const draw = () => {
    let v = null;
    try {
      v = value();
    } catch {
      v = null;
    }
    el.textContent = fmt(v, digits);
    if (Number.isFinite(v)) el.title = String(v);
    else el.removeAttribute('title');
  };
  live.push(draw);
  regions.push(draw);
  return el;
}

const materialLabel = (m) => `${m.kind}: ${m.spec}${m.id === 'emt1' ? ' (brand 1)' : m.id === 'emt2' ? ' (brand 2)' : ''}`;

function casingSheet() {
  const c = casingModel();
  const mine = () => {
    c.set = true;
  };
  const cell = (key) => numCell(`casing.${key}`, { recalc: false, onChange: mine });
  const material = selectCell('casing.material', [...CASING_MATERIALS.map((m) => [m.id, materialLabel(m)]), ['other', 'Other material (enter its properties)']], {
    recalc: false,
    onChange: () => {
      c.set = true;
      Object.assign(c, materialProperties(c.material) ?? {});
      renderSheet();
    },
  });
  // A property typed in that is not the table's: the material is now one's own.
  const prop = (key) => numCell(`casing.${key}`, {
    recalc: false,
    onChange: () => {
      c.set = true;
      const table = materialProperties(c.material);
      if (table && table[key] !== c[key]) {
        c.material = 'other';
        material.value = 'other';
      }
    },
  });
  const heatNote = () => {
    const m = casingMaterial(c.material);
    if (!m) return 'Your own values: taken as entered, as the material is at the casing’s temperature.';
    const parts = [m.use, m.note, m.heat ? `When hot: Nakka’s ${HEAT[m.heat].name} data.` : 'Nakka’s sheet has no data for it when hot.'];
    return parts.filter(Boolean).join(' · ');
  };
  const pct = (f) => `${fmt(f * 100, 1)}%`;
  const left = [
    h('h3', { class: 'wb-heading' }, 'Motor Casing Design'),
    h('p', { class: 'wb-note' }, 'The casing’s design pressure and burst pressure, as Richard Nakka’s CASING.XLS works them out. The design pressure is the highest chamber pressure (MEOP) the casing takes without stretching for good, with the design factor on its yield strength. Once anything here is changed, every sheet checks the motor’s peak pressure against it.'),
    liveRegion(() => {
      try {
        const r = casingNow();
        return r.notes.length ? h('div', { class: 'wb-casing-notes', id: 'casing-notes' }, ...r.notes.map((n) => h('p', {}, n))) : [];
      } catch (e) {
        return h('div', { class: 'wb-error', id: 'casing-error' }, `Error: ${e.message}`);
      }
    }),
    section('Casing dimensions and design factor:'),
    row('D<sub>o</sub>', cell('outerDiameter'), 'mm', 'Outside diameter'),
    row('t', cell('wall'), 'mm', 'Wall thickness'),
    row('D<sub>i</sub>', liveOut(() => casingNow().inside, 2), 'mm', 'Inside diameter (the chamber’s)'),
    row('SD', cell('designFactor'), '', 'Design factor, on yield (Nakka: 1.5 to 2.0, more for a material of unknown strength)'),
    section('Material properties:'),
    row('Material', [material, hint('select')], '', liveText(heatNote)),
    row('F<sub>ty</sub>', prop('fty'), 'MPa', 'Tensile yield strength (room temperature)'),
    row('F<sub>tu</sub>', prop('ftu'), 'MPa', 'Tensile ultimate strength (room temperature)'),
    row('E', prop('e'), 'MPa', 'Modulus of elasticity'),
    row('ν', prop('nu'), '', 'Poisson’s ratio'),
    row('T', cell('temperature'), '°C', 'Casing temperature in use (a casing that gets hot is weaker)'),
    row('', '', '', liveText(() => {
      const r = casingNow();
      if (r.heat.asEntered || (r.heat.fty === 1 && r.heat.ftu === 1)) return 'Full strength at this temperature.';
      return `Strength left at this temperature: Fty ${pct(r.heat.fty)}, Ftu ${pct(r.heat.ftu)} (${fmt(r.fty, 1)} and ${fmt(r.ftu, 1)} MPa).`;
    })),
    section('Design pressure and burst pressure:'),
    row('β', liveOut(() => casingNow().beta, 3), '', 'Fty/Ftu'),
    row('B', liveOut(() => casingNow().burstFactor, 3), '', 'Burst factor (Nakka’s chart for pressurized cylinders)'),
    row('<b class="wb-red">P<sub>D</sub></b>', liveOut(() => casingNow().designPressure, 2, { cls: 'red strong' }), '<b class="wb-red">MPa</b>', h('b', {}, 'Design pressure: the MEOP the casing allows')),
    row('', liveOut(() => casingNow().designPressure * PSI_PER_MPA, 0, { cls: 'red' }), 'psi', ''),
    row('<b class="wb-red">P<sub>U</sub></b>', liveOut(() => casingNow().burstPressure, 2, { cls: 'red strong' }), '<b class="wb-red">MPa</b>', h('b', {}, 'Burst pressure')),
    row('', liveOut(() => casingNow().burstPressure * PSI_PER_MPA, 0, { cls: 'red' }), 'psi', ''),
    row('SU', liveOut(() => casingNow().burstSafety, 2), '', 'Burst safety factor (PU/PD)'),
    section('Elastic growth under pressure, at the design pressure *:'),
    row('ΔD', liveOut(() => casingNow().growth?.diameter ?? null, 3), 'mm', 'Diameter increase'),
    row('ΔC', liveOut(() => casingNow().growth?.circumference ?? null, 3), 'mm', 'Circumference increase'),
    h('p', { class: 'wb-note' }, '* Not permanent: gone when the pressure is (it matters for a grain bonded to the casing). For comparison, a sheet of writing paper is about 0.10 mm thick.'),
    h('p', { class: 'wb-note' }, 'Fit a way to let pressure out before it reaches the burst pressure: shear pins holding the nozzle or the bulkhead, or a burst disc (Nakka).'),
  ];
  const right = [liveRegion(() => casingSvg(c), 'wb-casing-drawing'), liveRegion(() => casingMotorBox(c), 'wb-casing-motor')];
  return [h('div', { class: 'wb-cols' }, h('div', { class: 'wb-left' }, ...left), h('div', { class: 'wb-right' }, ...right))];
}

/** Text drawn from the inputs alone, as they are typed ('' if it cannot be). */
function liveText(text) {
  const el = h('span', { class: 'wb-live-text' });
  const draw = () => {
    try {
      el.textContent = text() ?? '';
    } catch {
      el.textContent = '';
    }
  };
  live.push(draw);
  regions.push(draw);
  return el;
}

/** The casing's end, to scale: its wall, and the grain inside (red where it would not fit). */
function casingSvg(c) {
  const od = c.outerDiameter;
  const id = od - 2 * c.wall;
  if (!(od > 0 && id > 0)) return [];
  const g = grainOuterDiameter(model.grain);
  const s = 120 / Math.max(od, Number.isFinite(g) ? g : 0);
  const svg = svgEl('svg', { viewBox: '0 0 300 300', class: 'wb-drawing casing', role: 'img', 'aria-label': 'The casing, end on' });
  svg.append(svgEl('circle', { cx: 150, cy: 150, r: (od / 2) * s, class: 'wall-ring' }), svgEl('circle', { cx: 150, cy: 150, r: (id / 2) * s, class: 'bore' }));
  if (g > 0) svg.append(svgEl('circle', { cx: 150, cy: 150, r: (g / 2) * s, class: g > id ? 'grain-out too-big' : 'grain-out' }));
  return [svg, h('div', { class: 'wb-note center' }, `End on, to scale: the casing (${fmt(od, 1)} × ${fmt(c.wall, 2)} mm) and the grain (${fmt(g, 1)} mm).`)];
}

/** This motor against the casing, and the buttons that carry the casing into the motor's cells. */
function casingMotorBox(c) {
  let r;
  try {
    r = casingNow();
  } catch {
    return [];
  }
  const p = (v) => `${fmt(v, 2)} MPa (${fmt(v * PSI_PER_MPA, 0)} psi)`;
  const lines = [];
  if (calc && !problem) {
    const peak = calc.result.summary.maxPressure;
    const verdict = peak >= r.burstPressure ? ['bad', 'At or above the burst pressure: it would likely burst.']
      : peak > r.designPressure ? ['bad', 'Above the design pressure: the casing may stretch for good.']
        : ['ok', `Within the design pressure (${fmt((1 - peak / r.designPressure) * 100, 0)}% to spare).`];
    lines.push(h('p', {}, 'Peak chamber pressure of this motor: ', h('b', {}, p(peak))), h('p', { class: `wb-verdict ${verdict[0]}`, id: 'casing-verdict' }, verdict[1]));
  } else {
    lines.push(h('p', { class: 'wb-note' }, 'The motor’s peak pressure shows here once it is worked out.'));
  }
  const id = r.inside;
  const sameChamber = Math.abs(model.chamber.diameter - id) < 0.005;
  lines.push(h('p', {}, `Motor chamber diameter: ${fmt(model.chamber.diameter, 2)} mm; this casing’s inside: ${fmt(id, 2)} mm${sameChamber ? ' (the same)' : ''}.`));
  const g = grainOuterDiameter(model.grain);
  if (g > id) lines.push(h('p', { class: 'wb-verdict bad', id: 'casing-fit' }, `The grain (${fmt(g, 2)} mm) is wider than this casing’s inside.`));
  const use = h('button', { type: 'button', id: 'casing-use', disabled: sameChamber && model.eng.diameter === c.outerDiameter }, 'Use as the motor’s casing');
  use.title = `Chamber diameter ${fmt(id, 2)} mm (its inside); motor diameter for OpenRocket ${fmt(c.outerDiameter, 2)} mm`;
  use.onclick = () => useCasing();
  const target = targetUnder(r.designPressure, TARGETS);
  const meop = h('button', { type: 'button', id: 'casing-meop', disabled: !target || (model.throat.mode === 'target' && model.throat.target === target[0]) },
    target ? `Target MEOP: ${target[0]}` : 'No target MEOP this low');
  meop.title = target ? `The highest of SRM’s target pressures at or under the design pressure (${fmt(r.designPressure, 2)} MPa)` : `SRM’s lowest target pressure is above the design pressure (${fmt(r.designPressure, 2)} MPa)`;
  meop.onclick = () => useCasingPressure();
  return box(null, ...lines, h('p', { class: 'wb-note' }, '“Use as the motor’s casing” sets the chamber diameter to the casing’s inside and the motor diameter for OpenRocket to its outside. “Target MEOP” has the throat sized for the highest target pressure the casing allows.'),
    h('div', { class: 'wb-actions' }, use, meop));
}

/** The casing's diameters into the motor: the chamber's (its inside) and OpenRocket's (its outside). */
function useCasing() {
  let r;
  try {
    r = casingNow();
  } catch (e) {
    toast(e.message);
    return;
  }
  const c = model.casing;
  c.set = true;
  model.chamber.diameter = Number(r.inside.toPrecision(12));
  model.eng.diameter = Number(c.outerDiameter.toPrecision(12));
  markDirty();
  toast(`From the casing: chamber diameter ${fmt(model.chamber.diameter, 2)} mm, motor diameter ${fmt(model.eng.diameter, 2)} mm.`);
  renderSheet();
  recalcSoon();
}

/** The throat sized for the highest of SRM's target pressures the casing allows. */
function useCasingPressure() {
  let target;
  try {
    target = targetUnder(casingNow().designPressure, TARGETS);
  } catch (e) {
    toast(e.message);
    return;
  }
  if (!target) return;
  model.casing.set = true;
  model.throat.mode = 'target';
  model.throat.target = target[0];
  markDirty();
  toast(`Target MEOP: ${target[0]}, the throat sized for it.`);
  renderSheet();
  recalcSoon();
}

// ------------------------------------------------------------------ Bolted Closure Design (src/motor/closure.js)

/** The bolted closure's values: 8 M5 class 8.8 bolts into a 6061-T6 closure, until anything here is changed (`set`). */
function closureModel() {
  if (!model.closure) model.closure = defaultClosure();
  return model.closure;
}

/**
 * The casing as the closure takes it (Casing Design's, worked out), or throws, saying it is the
 * casing's. Read, not made: casingModel() would put a new suggested casing in the model each time,
 * under the feet of the Casing Design sheet drawn from the one before.
 */
function closureCasing() {
  const c = model.casing?.set ? model.casing : suggestedCasing(model.chamber.diameter);
  try {
    return { ...casingResult(c), outerDiameter: c.outerDiameter, material: casingMaterial(c.material), temperature: c.temperature };
  } catch (e) {
    throw new Error(`The casing cannot be worked out (Casing Design): ${e.message}`);
  }
}

const motorPeak = () => (calc && !problem ? calc.result.summary.maxPressure : null);
const motorThroat = () => (calc && !problem ? calc.kn.dto : null);
/** The nozzle's shape as Nozzle Design draws it (closureInputs' `nozzle`), or null until the motor is worked out. */
const motorNozzle = () => (calc && !problem ? {
  entrance: calc.m.chamber.diameter, throat: calc.kn.dto, exit: calc.result.nozzle.exitDiameter,
  convergence: calc.m.settings.convergence, divergence: calc.m.settings.divergence,
} : null);

/** The closure's inputs as closureDesign takes them ({ casing, inputs, pressureNote, nozzleNote }), or throws. */
function closureParts(over = {}) {
  const casing = closureCasing();
  return { casing, ...closureInputs({ ...closureModel(), ...over }, { casing, peak: motorPeak(), throat: motorThroat(), nozzle: motorNozzle() }) };
}

/** The joint worked out now: closureDesign's result with { casing, inputs, pressureNote, nozzleNote }, or throws. */
function closureNow(over = {}) {
  const parts = closureParts(over);
  return { ...closureDesign(parts.inputs), ...parts };
}

/**
 * The bolted closure, once it is theirs, at this motor's peak chamber pressure: { text, status }
 * when it cannot be made as it is (its holes break through, or its bolts miss the nozzle or run
 * into each other) or its weakest check is below its design factor, else null (an error shows on
 * its own sheet, not here).
 */
function closureWarning() {
  const cl = model?.closure;
  if (!cl?.set || !calc || problem) return null;
  let r;
  try {
    r = closureNow({ pressureFrom: 'motor' });
  } catch {
    return null;
  }
  if (r.ok) return null;
  const low = r.factor < cl.designFactor
    ? `At the motor’s peak chamber pressure (${fmt(r.inputs.pressure, 2)} MPa), the bolted closure’s weakest check (${r.governing.name.toLowerCase()}) has a safety factor of ${fmt(r.factor, 2)}, below its design factor of ${fmt(cl.designFactor, 2)}${r.factor < 1 ? ': it would yield' : ''}.`
    : null;
  const made = r.problems.length ? `The bolted closure cannot be made as it is: ${r.problems.map((p) => p.short).join('; ')}.` : null;
  return {
    text: `${[made, low].filter(Boolean).join(' ')} Change it on Bolted Closure.`,
    status: made ? 'bolted closure cannot be made as it is' : 'bolted closure below its design factor',
  };
}

const MPA_PSI = (v) => `${fmt(v, 2)} MPa (${fmt(v * PSI_PER_MPA, 0)} psi)`;
/** What makes each check stronger. */
const STRONGER = {
  boltShear: 'more bolts, bigger ones, or stronger ones',
  casingBearing: 'more bolts, bigger ones, a thicker casing wall, or a ring inside the casing under the bolts',
  tearOut: 'bolts farther from the casing’s end, or more of them',
  netTension: 'fewer or smaller holes, or a thicker or stronger casing',
  closureBearing: 'more thread in the closure (longer bolts, up to its thickness), bigger bolts, or a stronger closure',
};

function closureSheet() {
  const cl = closureModel();
  const mine = () => {
    cl.set = true;
  };
  const cell = (key) => numCell(`closure.${key}`, { recalc: false, onChange: mine });
  const choose = (key, options, after = null) => selectCell(`closure.${key}`, options, {
    recalc: false,
    onChange: () => {
      mine();
      after?.();
      renderSheet();
    },
  });
  const grade = choose('grade', [...BOLT_GRADES.map((g) => [g.id, g.label]), ['other', 'Other bolts (enter their yield strength)']], () => {
    const g = boltGrade(cl.grade);
    if (g) Object.assign(cl, { sy: g.sy, su: g.su });
  });
  const material = choose('material', [...closureMaterials().map((m) => [m.id, materialLabel(m)]), ['other', 'Other material (enter its yield strength)']], () => {
    const p = materialProperties(cl.material);
    if (p) Object.assign(cl, { fty: p.fty, ftu: p.ftu });
  });
  // A strength typed in that is not the table's: the bolts or the material are now one's own.
  const own = (key, select, table) => numCell(`closure.${key}`, {
    recalc: false,
    onChange: () => {
      mine();
      const v = table()?.[key];
      if (v != null && v !== cl[key]) {
        cl[select.getAttribute('aria-label').split('.')[1]] = 'other';
        select.value = 'other';
      }
    },
  });
  const boltSy = own('sy', grade, () => boltGrade(cl.grade));
  const closureFty = own('fty', material, () => materialProperties(cl.material));
  const t = () => thread(cl.thread);
  const r = () => closureNow();
  const parts = () => closureParts();
  const nozzle = cl.end === 'nozzle';
  const entered = cl.depthFrom === 'entered';
  const from = {
    motor: 'This motor’s peak chamber pressure, above the air outside (as the casing holds it)',
    casing: 'The casing’s design pressure (Casing Design)',
    burst: 'The casing’s burst pressure (Casing Design): the joint is to hold until the casing would burst',
  };
  const left = [
    h('h3', { class: 'wb-heading' }, 'Bolted Closure Design'),
    h('p', { class: 'wb-note' }, 'The radial bolts that hold the forward closure (bulkhead) or the nozzle in the casing: the stresses in the bolts, and in the casing and the closure around them, at the design pressure, each against its material’s yield strength. How it is worked out, equation by equation: “Equations and method”, at the bottom.'),
    liveRegion(() => {
      try {
        const x = closureNow();
        const notes = [x.pressureNote, x.nozzleNote, ...x.notes].filter(Boolean);
        return [
          ...(x.problems.length ? [h('div', { class: 'wb-error', id: 'closure-problems' }, ...x.problems.map((p) => h('p', {}, p.text)))] : []),
          ...(notes.length ? [h('div', { class: 'wb-casing-notes', id: 'closure-notes' }, ...notes.map((n) => h('p', {}, n)))] : []),
        ];
      } catch (e) {
        return h('div', { class: 'wb-error', id: 'closure-error' }, `Error: ${e.message}`);
      }
    }),
    section('The load:'),
    row('Closure', [choose('end', [['forward', 'Forward closure (bulkhead)'], ['nozzle', 'Nozzle']]), hint('select')], '', 'Which end the bolts hold'),
    row('Pressure', [choose('pressureFrom', PRESSURE_FROM), hint('select')], '', 'The design pressure: the most the joint is to take'),
    cl.pressureFrom === 'entered'
      ? row('P', cell('pressure'), 'MPa', 'Design pressure (MEOP), above the air outside')
      : row('P', liveOut(() => parts().inputs.pressure, 2), 'MPa', from[cl.pressureFrom]),
    row('', liveOut(() => parts().inputs.pressure * PSI_PER_MPA, 0), 'psi', ''),
    row('D<sub>i</sub>', liveOut(() => closureCasing().inside, 2), 'mm', 'Casing inside diameter (Casing Design)'),
    row('D<sub>o</sub>', liveOut(() => closureCasing().outerDiameter, 2), 'mm', 'Casing outside diameter (Casing Design)'),
    row('t', liveOut(() => (closureCasing().outerDiameter - closureCasing().inside) / 2, 3), 'mm', 'Casing wall thickness'),
    ...(nozzle ? [row('D<sub>t</sub>', liveOut(() => motorThroat(), 2), 'mm', 'Nozzle throat diameter (the motor’s)')] : []),
    row('A', liveOut(() => r().area, 1), 'mm²', nozzle ? 'Area the pressure pushes the nozzle out by: the bore less the throat' : 'Area the pressure pushes the closure out by: the whole bore'),
    row('<b>F</b>', liveOut(() => r().force, 0, { cls: 'strong' }), 'N', h('b', {}, 'Force on the closure')),
    row('', liveOut(() => r().force * LBF_PER_N, 0), 'lbf', ''),
    row('F<sub>b</sub>', liveOut(() => r().perBolt, 0), 'N', 'Force on each bolt (shared equally)'),
    section('The bolts:'),
    row('N', cell('bolts'), '', 'Bolts in a row, around the casing'),
    row('R', cell('rows'), '', 'Rows of bolts'),
    row('Thread', [choose('thread', THREADS.map((x) => [x.id, x.label]), () => {
      cl.hole = Number(t().hole.toPrecision(6)); // the thread's clearance hole
    }), hint('select')], '', liveText(() => `Diameter ${fmt(t().d, 3)} mm, pitch ${fmt(t().pitch, 3)} mm, root diameter ${fmt(rootDiameter(t()), 3)} mm; clearance hole ${fmt(t().hole, 2)} mm`)),
    row('Bolts', [grade, hint('select')], '', liveText(() => {
      const g = boltGrade(cl.grade);
      return g ? `${g.source}: minimum tensile strength ${fmt(g.su, 0)} MPa, yield ${fmt(g.sy, 0)} MPa` : 'Your own bolts: their yield strength as entered.';
    })),
    row('S<sub>y</sub>', boltSy, 'MPa', 'Bolt yield strength (minimum)'),
    row('Shear plane', [choose('threadsInShear', [['yes', 'Through the thread'], ['no', 'Through the shank']]), hint('select')], '', 'Where the bolt crosses from the casing into the closure: the thread, unless the shank reaches into the closure'),
    row('A<sub>s</sub>', liveOut(() => r().shearArea, 2), 'mm²', 'Bolt area in shear'),
    section('The joint:'),
    row('d<sub>h</sub>', cell('hole'), 'mm', 'Hole in the casing (clearance)'),
    row('e', cell('edge'), 'mm', 'Edge distance: from the casing’s end to the middle of the holes'),
    row('L', cell('length'), 'mm', 'Bolt length, under its head: through the casing wall and into the closure'),
    row('L<sub>e</sub>', liveOut(() => r().engagement, 2), 'mm', liveText(() => (r().through
      ? `Thread engagement in the ${nozzle ? 'nozzle' : 'closure'}: its thickness under the bolts, which go through it (${fmt(r().reach, 2)} mm past the casing wall)`
      : `Thread engagement in the ${nozzle ? 'nozzle' : 'closure'}: the bolt past the casing wall (L − t)`))),
    row('s', liveOut(() => r().spacing, 2), 'mm', 'Spacing of the bolts, centre to centre'),
    row('e/d', liveOut(() => cl.edge / t().d, 2), '', 'Edge distance in bolt diameters (1.5 or more)'),
    row('s/d', liveOut(() => r().spacing / t().d, 2), '', 'Spacing in bolt diameters (3 or more)'),
    row('L<sub>e</sub>/d', liveOut(() => r().engagement / t().d, 2), '', 'Engagement in bolt diameters (1.5 or more)'),
    section(nozzle ? 'The tapped holes, and the nozzle under them:' : 'The tapped holes, and the closure under them:'),
    row('Tap', [choose('tap', TAPS.map((x) => [x.id, x.label])), hint('select')], '', liveText(() => {
      const tp = tap(cl.tap);
      return `Its tip cuts ${tp.id === 'plug' ? 'up to 5' : 'about 1½'} threads short: the hole is drilled ${fmt((tp.chamfer + 1) * t().pitch, 2)} mm past the full thread (those threads and a pitch more), then the drill’s point`;
    })),
    row(nozzle ? 'Nozzle' : 'Closure', [choose('depthFrom', nozzle
      ? [['shape', 'From Nozzle Design'], ['entered', 'Its thickness, as entered']]
      : [['shape', 'Solid'], ['entered', 'Its thickness, as entered']], () => {
      // Entered for the first time: start from the thickness it had.
      if (cl.depthFrom === 'entered' && !Number.isFinite(cl.thickness)) {
        try {
          const w = closureNow({ depthFrom: 'shape' }).hole?.wall;
          cl.thickness = Number.isFinite(w) ? Number(w.toFixed(2)) : null;
        } catch {
          cl.thickness = null;
        }
      }
    }), hint('select')], '', nozzle
      ? 'Its wall under the bolts: from its cones on Nozzle Design, or a housing’s wall as entered (around a graphite or phenolic insert)'
      : 'Under the bolts: solid to its middle, or the wall of a hollow or cup-shaped closure, as entered'),
    entered
      ? row('t<sub>c</sub>', cell('thickness'), 'mm', `${nozzle ? 'Nozzle' : 'Closure'} thickness under the bolts: from the casing’s inside to its ${nozzle ? 'bore' : 'hollow'}`)
      : row('t<sub>c</sub>', liveOut(() => r().hole?.wall, 2), 'mm', nozzle ? 'Nozzle thickness under the bolts: from the casing’s inside to its bore' : 'Closure thickness under the bolts: solid, to its middle'),
    ...(nozzle && !entered ? [
      row('x<sub>e</sub>', cell('exitOut'), 'mm', 'Nozzle’s exit past the casing’s end (0 if flush, less than 0 if inside)'),
      row('D<sub>n</sub>', liveOut(() => r().hole?.bore, 2), 'mm', 'Nozzle’s bore at the bolts (Nozzle Design)'),
    ] : []),
    row('H', liveOut(() => r().hole?.depth, 2), 'mm', 'Depth of each hole: the thread, past it, and the drill’s point'),
    row('m', liveOut(() => r().hole?.left, 2), 'mm', nozzle || entered ? 'Metal left under each hole (below 0: drilled and tapped through)' : 'Metal left under each hole, to the middle'),
    ...(nozzle || entered ? [row('L<sub>max</sub>', liveOut(() => r().hole?.maxLength, 2), 'mm', `Longest bolt that ends inside the ${nozzle ? 'nozzle' : 'closure'} (t + tc): a longer one adds no thread`)] : []),
    section('Materials and design factor:'),
    row('F<sub>ty</sub> casing', liveOut(() => closureCasing().fty, 1), 'MPa', liveText(() => {
      const c = closureCasing();
      return `Casing yield strength: ${c.material ? materialLabel(c.material) : 'your own material'}, at ${fmt(c.temperature, 0)} °C (Casing Design)`;
    })),
    row('Closure', [material, hint('select')], '', liveText(() => {
      const m = casingMaterial(cl.material);
      return m ? 'Nakka’s table (Casing Design), at room temperature' : 'Your own material: its yield strength as entered.';
    })),
    row('F<sub>ty</sub> closure', closureFty, 'MPa', 'Closure yield strength'),
    row('SF', cell('designFactor'), '', 'Design factor wanted on every check (MIT’s Rocket Team: 2 or more)'),
    section('The checks, at the design pressure:'),
    liveRegion(() => closureTable(closureNow())),
    row('<b class="wb-red">n</b>', liveOut(() => r().factor, 2, { cls: 'red strong' }), '', h('b', {}, 'Safety factor of the joint: its weakest check')),
    row('<b class="wb-red">P<sub>y</sub></b>', liveOut(() => r().yieldPressure, 2, { cls: 'red strong' }), '<b class="wb-red">MPa</b>', h('b', {}, 'Pressure at which the joint starts to yield')),
    row('', liveOut(() => r().yieldPressure * PSI_PER_MPA, 0, { cls: 'red' }), 'psi', ''),
  ];
  const right = [liveRegion(() => closureDrawings(), 'wb-closure-drawing'), liveRegion(() => closureBox(), 'wb-casing-motor')];
  return [h('div', { class: 'wb-cols' }, h('div', { class: 'wb-left' }, ...left), h('div', { class: 'wb-right' }, ...right))];
}

/** The five checks: stress, strength, safety factor and the pressure each yields at. */
function closureTable(r) {
  return h('div', { class: 'wb-scroll' }, h('table', { class: 'wb-table wb-closure-table', id: 'closure-checks' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Check'), h('th', {}, 'Stress, MPa'), h('th', {}, 'Strength, MPa'), h('th', {}, 'Safety factor'), h('th', {}, 'Yields at, MPa'))),
    h('tbody', {}, ...r.modes.map((m) => h('tr', { class: [m.factor < r.inputs.designFactor ? 'low' : '', m === r.governing ? 'weakest' : ''].join(' ').trim(), 'data-mode': m.id },
      h('td', {}, m.name), h('td', {}, fmt(m.stress, 1)), h('td', {}, fmt(m.allowable, 1)), h('td', {}, fmt(m.factor, 2)), h('td', {}, fmt(m.pressure, 2)))))));
}

/** The joint against what it is designed for, the motor and the casing. */
function closureBox() {
  let r;
  try {
    r = closureNow();
  } catch {
    return [];
  }
  const cl = model.closure;
  const weakest = r.governing.name.toLowerCase();
  const low = r.factor < cl.designFactor;
  const verdict = r.problems.length ? ['bad', `Cannot be made as it is: ${r.problems.map((p) => p.short).join('; ')}.`]
    : r.ok ? ['ok', `Holds the design factor: its weakest check, ${weakest}, has a safety factor of ${fmt(r.factor, 2)} (${fmt(cl.designFactor, 2)} wanted).`]
      : r.factor >= 1 ? ['bad', `Below the design factor: ${weakest} has a safety factor of ${fmt(r.factor, 2)} (${fmt(cl.designFactor, 2)} wanted).`]
        : ['bad', `It would yield: ${weakest} has a safety factor of ${fmt(r.factor, 2)}, under 1.`];
  const lines = [
    h('p', {}, 'Design pressure: ', h('b', {}, MPA_PSI(r.inputs.pressure)), `; force on the ${cl.end === 'nozzle' ? 'nozzle' : 'closure'}: `, h('b', {}, `${fmt(r.force, 0)} N (${fmt(r.force * LBF_PER_N, 0)} lbf)`), '.'),
    h('p', { class: `wb-verdict ${verdict[0]}`, id: 'closure-verdict' }, verdict[1]),
    h('p', {}, `The joint starts to yield at ${MPA_PSI(r.yieldPressure)}${r.problems.length ? `: its weakest check, ${weakest}, has a safety factor of ${fmt(r.factor, 2)} (${fmt(cl.designFactor, 2)} wanted)` : ''}.`),
  ];
  if (low) lines.push(h('p', {}, `To make ${weakest} stronger: ${STRONGER[r.governing.id]}.`));
  const peak = motorPeak();
  if (peak != null && cl.pressureFrom !== 'motor') lines.push(h('p', {}, `At this motor’s peak chamber pressure (${MPA_PSI(peak)}), the joint’s safety factor is ${fmt(r.yieldPressure / peak, 2)}.`));
  const c = r.casing;
  lines.push(h('p', {}, `The casing’s design pressure is ${MPA_PSI(c.designPressure)} and its burst pressure ${MPA_PSI(c.burstPressure)}: `,
    r.yieldPressure < c.burstPressure ? 'the joint yields before the casing would burst.' : 'the joint holds past the casing’s burst pressure.'));
  return box(null, ...lines);
}

/** The casing end on with its ring of holes, and one bolt in section, to scale. */
function closureDrawings() {
  let r;
  try {
    r = closureNow();
  } catch {
    return [];
  }
  const j = r.inputs;
  // End on: the casing's wall and the holes around it.
  const s = 240 / j.do;
  const end = svgEl('svg', { viewBox: '0 0 300 300', class: 'wb-drawing closure end', role: 'img', 'aria-label': 'The casing end on, with its bolt holes' });
  end.append(svgEl('circle', { cx: 150, cy: 150, r: (j.do / 2) * s, class: 'wall-ring' }), svgEl('circle', { cx: 150, cy: 150, r: (j.di / 2) * s, class: 'closure-face' }));
  if (r.dt > 0) end.append(svgEl('circle', { cx: 150, cy: 150, r: (r.dt / 2) * s, class: 'bore' }));
  const rm = (j.do + j.di) / 4 * s;
  const tight = r.spacing < 3 * j.d;
  for (let i = 0; i < j.bolts; i++) {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / j.bolts;
    end.append(svgEl('circle', { cx: 150 + rm * Math.cos(a), cy: 150 + rm * Math.sin(a), r: Math.max(1.2, (j.hole / 2) * s), class: tight ? 'hole tight' : 'hole' }));
  }
  // The hollow in the closure, or the nozzle's bore, under the bolts (hidden: dashed).
  const under = j.thickness != null ? j.di - 2 * j.thickness : j.end === 'nozzle' ? r.hole?.bore : 0;
  if (under > 0) end.append(svgEl('circle', { cx: 150, cy: 150, r: (under / 2) * s, class: 'hidden-line' }));
  return [end, closureSection(r), h('div', { class: 'wb-note center' }, closureDrawingNote(r))];
}

/** The bolts' size as it is bought: M5, ¼-20. */
function boltName() {
  const t = thread(closureModel().thread);
  return t ? (t.system === 'metric' ? t.id : t.label.replace(/ UN[CF]$/, '')) : '';
}

/** What the drawings show, under them. */
function closureDrawingNote(r) {
  const j = r.inputs;
  const parts = [`To scale: the casing end on with its ${j.bolts} holes${j.rows > 1 ? ` (in each of ${j.rows} rows)` : ''}, and one bolt in section, the casing’s end at the right (mm)`];
  const part = j.end === 'nozzle' ? 'nozzle' : 'closure';
  if (j.thickness != null) parts.push(`the ${part} ${fmt(j.thickness, 2)} mm thick under the bolts, as entered; its ${part === 'nozzle' ? 'bore' : 'hollow'} dashed, end on`);
  else if (j.end === 'nozzle') {
    if (j.nozzle) {
      const out = j.nozzle.exitOut;
      parts.push(`the nozzle as Nozzle Design draws it, its exit ${out === 0 ? 'flush with the casing’s end' : out > 0 ? `${fmt(out, 1)} mm past it` : `${fmt(-out, 1)} mm inside it`}`);
    } else parts.push('the nozzle’s shape once the motor is worked out');
  } else parts.push('the closure goes on, solid, to its middle');
  if (r.through) parts.push(`the bolt goes through the ${part}, into its ${part === 'nozzle' ? 'bore' : 'hollow'}: its thread holds over the ${part}’s ${fmt(r.engagement, 1)} mm`);
  else if (r.hole?.left < 0) parts.push(`the hole goes through the ${part}: drilled and tapped through`);
  if (r.problems.some((p) => p.id === 'offNozzle')) parts.push('red: the hole, past the nozzle');
  return `${parts.join('; ')}.`;
}

/**
 * One bolt in section, to scale: the casing's wall along the top, the closure (or the nozzle, along
 * its bore) under it as deep as it is, the casing's end at the right, and the tapped hole as it is
 * drilled: the thread, the tap drill past it, the drill's point.
 */
function closureSection(r) {
  const j = r.inputs;
  const hl = r.hole;
  const nozzle = j.end === 'nozzle';
  const le = r.engagement; // the thread that holds
  const reach = r.reach; // the bolt past the casing wall
  const H = hl ? hl.depth : reach + 0.8 * j.d;
  const zShow = H + 0.8 * j.d; // how far in from the casing's inside the drawing goes
  const k = Math.min(290 / (j.edge + 3 * j.d), 128 / (r.t + zShow));
  const x1 = 330;
  const x0 = 20; // as much of the casing as the drawing has room for
  const y0 = 46;
  const yc = y0 + r.t * k; // the casing's inside
  const yz = yc + zShow * k; // the drawing's bottom
  const X = (u) => x1 - u * k; // u: mm in from the casing's end
  const xb = X(j.edge);
  const uMax = (x1 - x0) / k;
  const sec = svgEl('svg', { viewBox: '0 0 384 200', class: 'wb-drawing closure section', role: 'img', 'aria-label': 'A bolt through the casing wall into the closure, in section' });
  sec.append(svgEl('defs', {}, svgEl('clipPath', { id: 'closure-section-clip' }, svgEl('rect', { x: 0, y: 0, width: 384, height: yz }))));
  const clip = { 'clip-path': 'url(#closure-section-clip)' };
  const label = (x, y, text, cls = 'dim-label', anchor = 'middle') => {
    const el = svgEl('text', { x, y, class: cls, 'text-anchor': anchor });
    el.textContent = text;
    return el;
  };
  const pts = (list) => list.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
  // The closure, down to its hollow (or its middle, past the drawing's bottom), or the nozzle as
  // thick as entered; or the nozzle from its exit to the chamber, down to its bore.
  const labels = [];
  let body = null; // the closure's (or the nozzle's) shape: a hole that goes through it ends where it does
  const gas = nozzle ? 'bore' : 'hollow';
  if (!nozzle || j.thickness != null) {
    const wall = j.thickness ?? j.di / 2;
    body = svgEl('rect', { x: x0, y: yc, width: x1 - x0, height: Math.min(wall, zShow + 5) * k, class: 'closure-body', ...clip });
    sec.append(body);
    if (wall > zShow) {
      // A long break line (a draughtsman's, with its Zs): the closure is cut off here in the
      // drawing, and goes on below, solid to its middle or to its hollow.
      const line = [[x0 - 6, yz]];
      for (const f of [0.55, 0.82]) {
        const xz = x0 + f * (xb - (j.d / 2) * k - 12 - x0);
        line.push([xz - 4, yz], [xz - 1.5, yz - 8], [xz + 1.5, yz + 8], [xz + 4, yz]);
      }
      line.push([x1 + 6, yz]);
      sec.append(svgEl('polyline', { points: pts(line), class: 'break' }));
      labels.push(label(x0 + 4, yz - 10, j.thickness != null ? `Goes on to its ${gas}, ${fmt(wall, 1)} mm in` : `Solid to its middle, ${fmt(wall, 1)} mm in`, 'part', 'start'));
    } else if ((zShow - wall) * k > 16) labels.push(label(x0 + 4, yc + wall * k + 14, nozzle ? 'Bore' : 'Hollow', 'part', 'start'));
    labels.push(label(x0 + 4, yc + 14, nozzle ? 'Nozzle' : 'Closure (bulkhead)', 'part', 'start'));
  } else if (j.nozzle) {
    const nz = j.nozzle;
    const length = nozzleLength(nz);
    const uExit = -nz.exitOut;
    const uThroat = (nz.exit - nz.throat) / 2 / Math.tan(nz.divergence * Math.PI / 180) - nz.exitOut;
    const uA = Math.max(uExit, -25 / k);
    const uB = Math.min(length - nz.exitOut, uMax);
    const wallAt = (u) => (j.di - Math.min(nozzleBore(nz, u) ?? nz.entrance, j.di)) / 2;
    if (uB > uA) {
      const us = [uA, ...(uThroat > uA && uThroat < uB ? [uThroat] : []), uB];
      body = svgEl('polygon', { points: pts([[X(uA), yc], [X(uB), yc], ...us.reverse().map((u) => [X(u), yc + Math.min(wallAt(u), zShow + 5) * k])]), class: 'closure-body', ...clip });
      sec.append(body);
      const uLabel = Math.min(Math.max(uThroat, uA), uB);
      if (wallAt(uLabel) * k > 16) labels.push(label(Math.min(Math.max(X(uLabel), x0 + 24), x1 - 24), yc + 14, 'Nozzle', 'part', 'middle'));
      const uGas = Math.max(uA, 0);
      if ((zShow - wallAt(uGas)) * k > 16) labels.push(label(X(uGas) - 4, Math.min(yz - 4, yc + wallAt(uGas) * k + 14), 'Bore', 'part', 'end'));
    }
    if (uB < uMax) labels.push(label(x0 + 4, yc + 14, 'Chamber', 'part', 'start'));
  } else labels.push(label(x0 + 4, yc + 14, 'Nozzle (its shape once the motor is worked out)', 'part', 'start'));
  // The tapped hole: the thread, d wide, to its end (the bolt's and the tap's chamfer); the tap
  // drill to the drilled depth; the drill's point. Drawn inside the closure only: one deeper than it
  // is thick goes through it (and is tapped through).
  if (hl) {
    const off = r.problems.some((p) => p.id === 'offNozzle');
    let inside = clip;
    if (body && !off) {
      sec.append(svgEl('defs', {}, svgEl('clipPath', { id: 'closure-body-clip' }, body.cloneNode())));
      inside = { 'clip-path': 'url(#closure-body-clip)' };
    }
    const zt = reach + hl.tap.chamfer * j.pitch;
    const a = (j.d / 2) * k;
    const b = (hl.tapDrill / 2) * k;
    sec.append(svgEl('polygon', {
      points: pts(hl.left < 0 && !off
        ? [[xb - a, yc], [xb + a, yc], [xb + a, yc + hl.depth * k], [xb - a, yc + hl.depth * k]] // tapped through: the thread all the way
        : [[xb - a, yc], [xb + a, yc], [xb + a, yc + zt * k], [xb + b, yc + zt * k], [xb + b, yc + hl.drillDepth * k], [xb, yc + hl.depth * k],
          [xb - b, yc + hl.drillDepth * k], [xb - b, yc + zt * k], [xb - a, yc + zt * k]]),
      class: off ? 'tap-hole through' : 'tap-hole', ...inside,
    }));
  }
  const head = 0.7 * j.d * k;
  sec.append(
    svgEl('rect', { x: x0, y: y0, width: x1 - x0, height: r.t * k, class: 'wall-ring' }),
    svgEl('rect', { x: xb - (j.hole / 2) * k, y: y0, width: j.hole * k, height: r.t * k, class: 'bore' }),
    svgEl('rect', { x: xb - (j.d / 2) * k, y: y0, width: j.d * k, height: (r.t + reach) * k, class: 'bolt' }),
    svgEl('rect', { x: xb - 0.8 * j.d * k, y: y0 - head, width: 1.6 * j.d * k, height: head, class: 'bolt' }),
    // e: from the bolt's axis to the casing's end; Le: the thread in the closure.
    svgEl('line', { x1: xb, y1: y0 - head - 8, x2: x1, y2: y0 - head - 8, class: 'dim' }),
    svgEl('line', { x1: x1, y1: y0 - head - 12, x2: x1, y2: y0 + r.t * k, class: 'dim' }),
    svgEl('line', { x1: xb - (j.d / 2) * k - 6, y1: yc, x2: xb - (j.d / 2) * k - 6, y2: yc + le * k, class: 'dim' }),
    label((xb + x1) / 2, y0 - head - 12, `e ${fmt(j.edge, 1)}`),
    label(xb - (j.d / 2) * k - 10, yc + (le / 2) * k + 4, `Le ${fmt(le, 1)}`, 'dim-label', 'end'),
    // The bolt, by its size and its length under the head.
    label(xb - 0.8 * j.d * k - 6, y0 - head / 2 + 4, `${boltName()} × ${fmt(j.length, 1)}`, 'part', 'end'),
    label(x0 + 4, y0 - 6, `Casing wall ${fmt(r.t, 2)} mm`, 'part', 'start'),
    ...labels,
  );
  // h: the closure under the bolt, to its bottom; or, past the break line, on down (an arrow).
  if (hl?.wall != null) {
    const x = xb + (j.d / 2) * k + 6;
    if (hl.wall <= zShow) {
      sec.append(svgEl('line', { x1: x, y1: yc, x2: x, y2: yc + hl.wall * k, class: 'dim' }), label(x + 4, yc + (hl.wall / 2) * k + 4, `tc ${fmt(hl.wall, 1)}`, 'dim-label', 'start'));
    } else {
      const y = yz + 12;
      sec.append(svgEl('line', { x1: x, y1: yc, x2: x, y2: y - 5, class: 'dim' }), svgEl('polygon', { points: pts([[x - 3.5, y - 7], [x + 3.5, y - 7], [x, y]]), class: 'dim-arrow' }),
        label(x + 4, yc + (zShow / 2) * k + 4, `tc ${fmt(hl.wall, 1)}`, 'dim-label', 'start'));
    }
  }
  return sec;
}
// ------------------------------------------------------------------ Bolted Closure: equations and method

function closureMethodSheet() {
  return [
    h('h3', { class: 'wb-heading' }, 'Bolted Closure: Equations and Method'),
    liveRegion(() => closureMethod(), 'wb-method'),
  ];
}

/** An equation, with this joint's numbers in it (when it is worked out) and why it is so. */
function eq(formula, numbers, why) {
  return h('div', { class: 'wb-eq' }, h('div', { class: 'f', html: formula }), numbers ? h('div', { class: 'n', html: numbers }) : null, why ? h('p', { class: 'why' }, why) : null);
}

function closureMethod() {
  let r = null;
  let error = null;
  try {
    r = closureNow();
  } catch (e) {
    error = e.message;
  }
  const j = r?.inputs;
  const n = (v, d) => fmt(v, d);
  const num = (f) => (r ? f() : null);
  const mode = (id) => r?.modes.find((m) => m.id === id);
  const metric = thread(closureModel().thread)?.system === 'metric';
  const checks = [
    ['boltShear', 'Bolt shear', 'τ<sub>b</sub> = F<sub>b</sub> / A<sub>s</sub>,   n = 0.577 S<sub>y</sub> / τ<sub>b</sub>',
      () => `τ<sub>b</sub> = ${n(r.perBolt, 1)} / ${n(r.shearArea, 3)} = ${n(mode('boltShear').stress, 1)} MPa;   n = 0.577 × ${n(j.boltSy, 1)} / ${n(mode('boltShear').stress, 1)} = <b>${n(mode('boltShear').factor, 2)}</b>`,
      'Each bolt is cut across where it passes from the casing into the closure. A metal yields in shear at about 0.577 of its tensile yield strength (the distortion-energy theory).'],
    ['casingBearing', 'Bearing on the casing', 'σ<sub>br</sub> = F<sub>b</sub> / (d · t),   n = F<sub>ty,casing</sub> / σ<sub>br</sub>',
      () => `σ<sub>br</sub> = ${n(r.perBolt, 1)} / (${n(j.d, 3)} × ${n(r.t, 3)}) = ${n(mode('casingBearing').stress, 1)} MPa;   n = ${n(j.casingFty, 1)} / ${n(mode('casingBearing').stress, 1)} = <b>${n(mode('casingBearing').factor, 2)}</b>`,
      'The bolt presses on the side of its hole in the casing wall, over its projected area (the bolt’s diameter by the wall’s thickness): the hole stretches oval when this passes the casing’s yield strength. In a thin wall this is often the weakest check.'],
    ['tearOut', 'Casing tear-out', 'τ<sub>to</sub> = F / (2 · N · t · (e − d<sub>h</sub>/2)),   n = 0.577 F<sub>ty,casing</sub> / τ<sub>to</sub>',
      () => `τ<sub>to</sub> = ${n(r.force, 0)} / (2 × ${j.bolts} × ${n(r.t, 3)} × ${n(r.tearLength, 3)}) = ${n(mode('tearOut').stress, 1)} MPa;   n = 0.577 × ${n(j.casingFty, 1)} / ${n(mode('tearOut').stress, 1)} = <b>${n(mode('tearOut').factor, 2)}</b>`,
      'Each bolt can push out the strip of casing between its hole and the casing’s end, shearing it along two lines. Their length is taken from the edge of the hole (e − dₕ/2, the clear distance of AISC 360 J3.10), not from its middle: the safer way. As in MIT’s calculation, one ring of bolts takes the whole load.'],
    ['netTension', 'Casing net tension', 'σ<sub>nt</sub> = F / (π/4 · (D<sub>o</sub><sup>2</sup> − D<sub>i</sub><sup>2</sup>) − N · d<sub>h</sub> · t),   n = F<sub>ty,casing</sub> / σ<sub>nt</sub>',
      () => `σ<sub>nt</sub> = ${n(r.force, 0)} / ${n(r.netArea, 2)} = ${n(mode('netTension').stress, 1)} MPa;   n = ${n(j.casingFty, 1)} / ${n(mode('netTension').stress, 1)} = <b>${n(mode('netTension').factor, 2)}</b>`,
      'The casing carries the whole force along its length; across the ring of holes, the holes take away part of its section.'],
    ['closureBearing', 'Bearing in the closure', 'σ<sub>bc</sub> = F<sub>b</sub> / (d · L<sub>e</sub>),   n = F<sub>ty,closure</sub> / σ<sub>bc</sub>',
      () => `σ<sub>bc</sub> = ${n(r.perBolt, 1)} / (${n(j.d, 3)} × ${n(r.engagement, 3)}) = ${n(mode('closureBearing').stress, 1)} MPa;   n = ${n(j.closureFty, 1)} / ${n(mode('closureBearing').stress, 1)} = <b>${n(mode('closureBearing').factor, 2)}</b>`,
      'The bolt presses the same way on its threaded hole in the closure, over the bolt’s diameter by the depth of thread engaged, Le: the bolt past the casing wall, up to the closure’s thickness under it (equation 14).'],
  ];
  const nozzle = closureModel().end === 'nozzle';
  return [
    ...(error ? [h('div', { class: 'wb-error', id: 'method-error' }, `The numbers show here once the joint can be worked out. ${error}`)] : []),
    h('h4', {}, 'How the calculator works'),
    h('p', {}, 'Chamber pressure pushes the forward closure (or the nozzle) out of the casing. Radial bolts through the casing wall into the closure hold it: each bolt is loaded across its length (in shear), the way Shigley treats a bolted joint loaded in shear. Such a joint can give way in five places, and the calculator checks each one: the bolts shear off; a bolt crushes the edge of its hole in the casing (bearing); a bolt tears the casing out between its hole and the casing’s end; the casing breaks across its ring of holes; or a bolt crushes its threaded hole in the closure.'),
    h('p', {}, 'For each, it works out the stress at the design pressure, and the strength of the material in that kind of loading: its yield strength, the stress at which it stretches for good (0.577 of it in shear). The safety factor is the strength divided by the stress. A joint is as strong as its weakest place, so the smallest of the five safety factors is the joint’s: it holds the design factor you ask for if it is at least that.'),
    h('p', {}, 'Every stress is the pressure times a number set by the joint’s shape, size and number of bolts. So the pressure at which the weakest place starts to yield is simply the design pressure times the smallest safety factor; it does not depend on the design pressure chosen.'),
    h('p', {}, 'It also works out where the bolts and their holes end. Each bolt goes through the casing wall into a tapped hole in the closure, drilled deeper than the bolt reaches. A nozzle is a ring around its gas passage, and a forward closure may be hollow or cup-shaped: a bolt longer than the closure is thick under it goes through it, and only the closure’s thickness of its thread holds; a hole deeper than that is drilled and tapped through. With the O-ring between the bolts and the chamber, no gas reaches them. Bolts that would meet toward the middle, or that miss the nozzle, keep the joint from being made.'),
    h('h4', {}, `The equations${r ? ', with this joint’s numbers' : ''} (mm, MPa, N)`),
    eq(nozzle ? '1. &nbsp;A = π/4 · (D<sub>i</sub><sup>2</sup> − D<sub>t</sub><sup>2</sup>)' : '1. &nbsp;A = π/4 · D<sub>i</sub><sup>2</sup>',
      num(() => (nozzle ? `A = π/4 × (${n(j.di, 2)}² − ${n(r.dt, 2)}²) = ${n(r.area, 1)} mm²` : `A = π/4 × ${n(j.di, 2)}² = ${n(r.area, 1)} mm²`)),
      nozzle ? 'The pressure pushes the nozzle out by all of the bore but the throat, where the gas leaves (an upper bound: the pressure falls through the converging part).' : 'The pressure pushes the forward closure out by the whole bore of the casing.'),
    eq('2. &nbsp;F = P · A', num(() => `F = ${n(j.pressure, 3)} × ${n(r.area, 1)} = ${n(r.force, 0)} N (${n(r.force * LBF_PER_N, 0)} lbf)`), 'The force on the closure: pressure times area (MPa × mm² = N).'),
    eq('3. &nbsp;F<sub>b</sub> = F / (N · R)', num(() => `F<sub>b</sub> = ${n(r.force, 0)} / (${j.bolts} × ${j.rows}) = ${n(r.perBolt, 1)} N`),
      'The force on each bolt, the bolts sharing it equally. (In a real joint the holes’ tolerances let a few bolts take more than their share: one reason for a design factor.)'),
    eq(j?.threadsInShear === false ? '4. &nbsp;A<sub>s</sub> = π/4 · d<sup>2</sup>' : `4. &nbsp;d<sub>r</sub> = d − ${metric ? '1.226869' : '1.299038'} · p,   A<sub>s</sub> = π/4 · d<sub>r</sub><sup>2</sup>`,
      num(() => (j.threadsInShear ? `d<sub>r</sub> = ${n(j.d, 3)} − ${metric ? '1.226869' : '1.299038'} × ${n(thread(closureModel().thread).pitch, 4)} = ${n(r.root, 4)} mm;   A<sub>s</sub> = ${n(r.shearArea, 3)} mm²` : `A<sub>s</sub> = π/4 × ${n(j.d, 3)}² = ${n(r.shearArea, 3)} mm²`)),
      'The bolt’s area in shear: where the thread crosses the joint, only the core of the bolt inside the thread’s roots (its root diameter, as Shigley’s Tables 8-1 and 8-2 work it out from the pitch p); the whole shank where the unthreaded shank does.'),
    ...checks.map(([id, title, formula, numbers, why], i) => eq(`${5 + i}. &nbsp;<b>${title}</b>: &nbsp;${formula}`, num(numbers), why)),
    eq('10. &nbsp;n = min(n<sub>bolt shear</sub>, n<sub>bearing</sub>, n<sub>tear-out</sub>, n<sub>net tension</sub>, n<sub>closure</sub>),   P<sub>y</sub> = P · n',
      num(() => `n = <b>${n(r.factor, 2)}</b> (${r.governing.name.toLowerCase()});   P<sub>y</sub> = ${n(j.pressure, 3)} × ${n(r.factor, 4)} = <b>${n(r.yieldPressure, 2)} MPa</b> (${n(r.yieldPressure * PSI_PER_MPA, 0)} psi);   ${r.ok ? `n ≥ SF (${n(j.designFactor, 2)}): it holds the design factor` : `n &lt; SF (${n(j.designFactor, 2)}): below the design factor`}`),
      'The joint’s safety factor, and the pressure at which its weakest place starts to yield.'),
    eq('11. &nbsp;s = π · (D<sub>o</sub> + D<sub>i</sub>)/2 / N;   e/d ≥ 1.5,   s/d ≥ 3,   L<sub>e</sub>/d ≥ 1.5',
      num(() => `s = π × ${n((j.do + j.di) / 2, 2)} / ${j.bolts} = ${n(r.spacing, 2)} mm;   e/d = ${n(j.edge / j.d, 2)},   s/d = ${n(r.spacing / j.d, 2)},   L<sub>e</sub>/d = ${n(r.engagement / j.d, 2)}`),
      'Rules from experience the sheet checks too: bolts at least 1.5 diameters from the casing’s end keep the holes from tearing out (Shigley; MIT’s minimum is 1.25); at least 3 diameters apart (AISC 360 J3.3 prefers 3, and asks at least 2⅔); and threaded at least 1.5 diameters deep in an aluminum closure (MIT’s Rocket Team).'),
    ...holeEquations(r),
    h('h4', {}, 'What it assumes'),
    h('ul', {},
      h('li', {}, 'A steady load at the design pressure: no shock from ignition, and no fatigue from many firings.'),
      h('li', {}, 'The bolts share the load equally, and the holes are drilled true. With several rows, tear-out and net tension are checked at one row taking the whole load, as MIT’s calculation does.'),
      h('li', {}, 'Bearing is checked against the yield strength, as Shigley and MIT do: holes carry more in bearing before they fail, so this is on the safe side.'),
      h('li', {}, 'The bolts’ tightening (preload) is not counted on: radial bolts hold the closure by shear, not by clamping it.'),
      h('li', {}, 'No stress concentration around the holes, and the casing’s hoop stress there is not added in: the design factor covers them.'),
      h('li', {}, 'The casing’s strength is Casing Design’s, at its temperature; the closure’s is at room temperature.'),
      h('li', {}, 'The seal (an O-ring) is on the chamber’s side of the bolts: a bolt or a hole that goes through into the closure’s hollow or the nozzle’s bore lets no gas past it.'),
      h('li', {}, 'The nozzle is as Nozzle Design draws it: straight cones, with no throat land, its outside the casing’s inside.'),
      h('li', {}, 'Not checked: whether the closure is long enough along the casing for its O-rings (which go between the pressure and the bolts), and the closure tearing out between its holes and its face toward the chamber.'),
      h('li', {}, 'Bolt strengths are the standards’ minimums. Bolts of unknown origin may be far weaker: buy them to a standard.')),
    h('p', { class: 'wb-note warn' }, 'Predictions, not guarantees. Pressure-test the casing with its closures and bolts with water (a hydrostatic test, safely above the design pressure) before a static fire, as MIT’s Rocket Team requires of every pressure vessel.'),
    h('h4', {}, 'References'),
    h('ol', { class: 'wb-refs' },
      h('li', {}, 'R. G. Budynas and J. K. Nisbett, ', h('i', {}, 'Shigley’s Mechanical Engineering Design'), ' (McGraw-Hill): chapter 8, “Bolted and Riveted Joints Loaded in Shear” (the ways such a joint fails, and 1.5 diameters from an edge); Tables 8-1 and 8-2 (thread root diameters and areas); chapter 5 (shear yield strength 0.577 Sy, distortion energy).'),
      h('li', {}, 'MIT Rocket Team, ', h('a', { href: 'https://wikis.mit.edu/confluence/display/RocketTeam/Lecture+5%3A+Hardware+Design+of+Cases+and+Bolts', target: '_blank', rel: 'noopener' }, 'Lecture 5: Hardware Design of Cases and Bolts'),
        ' (the radial bolt calculation: the closure’s force from the chamber pressure, bearing, shear and net tension of the case, a factor of safety of 2 or more, and an edge distance of at least 1.25 diameters), and its ', h('a', { href: 'https://wikis.mit.edu/confluence/display/RocketTeam/Rocket+Team+Bolt+Specifications', target: '_blank', rel: 'noopener' }, 'bolt specifications'), ' (thread engagement of at least 1.5 diameters).'),
      h('li', {}, 'AISC 360, ', h('i', {}, 'Specification for Structural Steel Buildings'), ': J3.3 (spacing of at least 2⅔ diameters, 3 preferred) and J3.10 (tear-out over the clear distance from the hole’s edge to the material’s edge).'),
      h('li', {}, 'Bolt strengths: ISO 898-1 (classes 4.6 to 12.9), ISO 3506-1 (stainless steel), SAE J429 (grades 2, 5 and 8), ASTM A574 (socket head cap screws). Threads: ISO 261 and ASME B1.1; clearance holes: ISO 273 (medium) and normal-fit drills for inch bolts.'),
      h('li', {}, 'Richard Nakka, CASING.XLS: the casing and closure materials, and the casing’s strength when hot (Casing Design).'),
      h('li', {}, h('i', {}, 'Machinery’s Handbook'), ' (Industrial Press): taps’ chamfers (a plug tap cuts 3 to 5 threads short, a bottoming tap about 1½) and tap drills; Kennametal, ',
        h('a', { href: 'https://kennametal.com/ru/en/resources/technical-tips/technical-tips--threading/tech-tip--65---chamfer-length-vs-tool-life-in-threading.html', target: '_blank', rel: 'noopener' }, 'Tech Tip 65: chamfer length vs. tool life in threading'),
        ' (a blind hole is drilled past its full thread by the tap’s chamfer and a pitch more).')),
  ];
}

/** Equations 12 to 15: the bolts and their holes against the closure under them, with this joint's numbers. */
function holeEquations(r) {
  const cl = closureModel();
  const nozzle = cl.end === 'nozzle';
  const j = r?.inputs;
  const hl = r?.hole;
  const n = (v, d) => fmt(v, d);
  const t = thread(cl.thread);
  const tp = tap(cl.tap) ?? tap('plug');
  const nz = j?.nozzle;
  const cone = nozzle && j?.thickness == null;
  const part = nozzle ? 'nozzle' : 'closure';
  const at = (x) => (j.di - nozzleBore(nz, x)) / 2;
  const sideX = () => (at(j.edge - j.d / 2) <= at(j.edge + j.d / 2) ? j.edge - j.d / 2 : j.edge + j.d / 2);
  const apart = (z) => 2 * (j.di / 2 - z) * Math.sin(Math.PI / j.bolts);
  const known = hl && hl.wall != null;
  const checked = nozzle || j?.thickness != null; // a solid forward closure goes on to its middle
  const thin = known ? Math.min(hl.wall, hl.sideWall) : null;
  const holeEnd = known ? Math.min(hl.drillDepth, thin) : null; // a hole that goes through ends at the hollow
  return [
    eq('12. &nbsp;d<sub>d</sub> = d − p,   L<sub>d</sub> = (L − t) + (c + 1) · p,   H = L<sub>d</sub> + 0.300 · d<sub>d</sub>',
      hl ? `L − t = ${n(j.length, 2)} − ${n(r.t, 3)} = ${n(r.reach, 2)} mm;   d<sub>d</sub> = ${n(j.d, 3)} − ${n(t.pitch, 4)} = ${n(hl.tapDrill, 3)} mm;   L<sub>d</sub> = ${n(r.reach, 2)} + (${tp.chamfer} + 1) × ${n(t.pitch, 4)} = ${n(hl.drillDepth, 2)} mm;   H = ${n(hl.drillDepth, 2)} + ${n(DRILL_POINT, 3)} × ${n(hl.tapDrill, 3)} = <b>${n(hl.depth, 2)} mm</b>` : null,
      'A bolt L long under its head goes through the casing wall (t) and reaches L − t into the closure. Its tapped hole is drilled with the tap drill (about d − p), past the bolt’s end by the threads the tap’s tip cuts short, its chamfer c (a plug tap up to 5, a bottoming tap about 1½: Machinery’s Handbook), and a pitch more (Kennametal’s rule for blind holes). A 118° drill’s point then goes (dd/2) / tan 59° = 0.300 dd further.'),
    cone
      ? eq('13. &nbsp;D<sub>n</sub> = D<sub>e</sub> − 2x · tan α (exit to throat), &nbsp;D<sub>t</sub> + 2(x − L<sub>div</sub>) · tan β (throat to chamber);   t<sub>c</sub> = (D<sub>i</sub> − D<sub>n</sub>)/2',
        known ? `x = e + x<sub>e</sub> = ${n(j.edge, 2)} + ${n(nz.exitOut, 2)} = ${n(hl.position, 2)} mm from the exit:   D<sub>n</sub> = ${n(hl.bore, 2)} mm;   t<sub>c</sub> = (${n(j.di, 2)} − ${n(hl.bore, 2)})/2 = <b>${n(hl.wall, 2)} mm</b>, ${n(hl.sideWall, 2)} mm at the hole’s side (${n(sideX() + nz.exitOut, 2)} mm from the exit)`
          : hl ? `The bolts miss the nozzle: the holes’ middle is ${n(hl.position, 2)} mm from its exit, and it is ${n(hl.length, 2)} mm long.` : null,
        'The nozzle’s thickness under the bolts. A nozzle is a ring around its gas passage; its bore at the bolts comes from Nozzle Design’s cones: from the exit (De) to the throat (Dt) at the divergence half-angle α, then to the chamber at the convergence half-angle β; x is measured in from the exit, which stands xe past the casing’s end. The wall is thinnest at the side of the hole toward the wider end of the cone. (A nozzle whose bolts go into a housing around an insert: enter the housing’s thickness instead.)')
      : eq(`13. &nbsp;t<sub>c</sub> = ${j?.thickness != null ? 'as entered' : 'D<sub>i</sub>/2'}`,
        known ? `t<sub>c</sub> = <b>${n(hl.wall, 2)} mm</b>${j.thickness != null ? '' : ` = ${n(j.di, 2)}/2 (solid: to its middle)`}` : null,
        `The ${nozzle ? 'nozzle’s' : 'closure’s'} thickness under the bolts, from the casing’s inside to its ${nozzle ? 'bore' : 'hollow'}: as entered, for a hollow or cup-shaped closure or a nozzle’s housing; a solid closure’s goes to its middle.`),
    eq(checked
      ? '14. &nbsp;L<sub>e</sub> = min(L − t, t<sub>c</sub>),   m = min(t<sub>c</sub> − H, &nbsp;t<sub>c,side</sub> − L<sub>d</sub>),   L<sub>max</sub> = t + t<sub>c</sub>'
      : '14. &nbsp;L<sub>e</sub> = L − t,   m = t<sub>c</sub> − H',
    known ? (checked
      ? `L<sub>e</sub> = min(${n(r.reach, 2)}, ${n(thin, 2)}) = <b>${n(r.engagement, 2)} mm</b>${r.through ? `: the bolts go through the ${part}` : ''};   m = min(${n(hl.wall, 2)} − ${n(hl.depth, 2)}, ${n(hl.sideWall, 2)} − ${n(hl.drillDepth, 2)}) = <b>${n(hl.left, 2)} mm</b>${hl.left < 0 ? ': drilled and tapped through' : ''};   L<sub>max</sub> = ${n(r.t, 3)} + ${n(thin, 2)} = <b>${n(hl.maxLength, 2)} mm</b>`
      : `L<sub>e</sub> = ${n(j.length, 2)} − ${n(r.t, 3)} = <b>${n(r.engagement, 2)} mm</b>;   m = ${n(hl.wall, 2)} − ${n(hl.depth, 2)} = <b>${n(hl.left, 2)} mm</b>`) : null,
    'The thread that holds the bolt in the closure is the bolt past the casing wall, up to the closure’s thickness under it: a longer bolt goes through, into the hollow (or the nozzle’s bore), and its end holds nothing. Lmax is the longest bolt that ends inside. m is the metal left under each hole, from the tip of the drill’s point at the hole’s middle and from the bottom of the drilled hole at its sides; below 0 the hole is drilled and tapped through. The O-ring, between the bolts and the chamber, keeps the gas from them.'),
    eq('15. &nbsp;s<sub>z</sub> = 2 · (D<sub>i</sub>/2 − z) · sin(180°/N):   s<sub>z</sub> ≥ d at z = L − t,   s<sub>z</sub> ≥ d<sub>d</sub> at the holes’ end',
      hl && j.bolts > 1 ? `at L − t: 2 × (${n(j.di / 2, 2)} − ${n(r.reach, 2)}) × sin(180°/${j.bolts}) = ${n(apart(r.reach), 2)} mm ${apart(r.reach) >= j.d ? '≥' : '&lt;'} ${n(j.d, 3)}${known ? `;   at ${n(holeEnd, 2)}: ${n(apart(holeEnd), 2)} mm ${apart(holeEnd) >= hl.tapDrill ? '≥' : '&lt;'} ${n(hl.tapDrill, 3)}` : ''}` : null,
      'Radial holes come together toward the middle: N of them around the closure are sz apart, centre to centre, z in from the casing’s inside. Bolts that would touch cannot be fitted; drilled holes that run into each other near their bottoms (or at the hollow, where they go through) are cautioned of.'),
  ];
}

function outputSheet() {
  const e = model.eng;
  const engRows = [
    row('Name', h('input', { class: 'wb-in wide', type: 'text', value: e.name ?? '', maxlength: 40, placeholder: calc?.out.designation ?? '', 'aria-label': 'eng.name', oninput: (ev) => { e.name = ev.target.value; markDirty(); fill(); } }), '', 'Motor name in OpenRocket (no spaces); empty: its class and average thrust'),
    row('D', numCell('eng.diameter', { recalc: false }), 'mm', 'Motor diameter (outside of the casing), as OpenRocket fits it in a motor mount'),
    row('L', numCell('eng.length', { recalc: false }), 'mm', 'Motor length, from the forward closure to the nozzle exit'),
    row('m <small>empty</small>', numCell('eng.hardwareMass', { recalc: false }), 'kg.', 'Motor mass without propellant (casing, nozzle, closures, liner)'),
    row('Delays', h('input', { class: 'wb-in', type: 'text', value: e.delays ?? 'P', maxlength: 30, 'aria-label': 'eng.delays', oninput: (ev) => { e.delays = ev.target.value; markDirty(); fill(); } }), '', 'Ejection delays in seconds (for example 4-6-8), or P for none'),
    row('Maker', h('input', { class: 'wb-in wide', type: 'text', value: e.manufacturer ?? 'Custom', maxlength: 40, 'aria-label': 'eng.manufacturer', oninput: (ev) => { e.manufacturer = ev.target.value; markDirty(); fill(); } }), '', 'Manufacturer, as OpenRocket groups motors (one word)'),
  ];
  const left = [
    h('h3', { class: 'wb-heading' }, 'Motor Output Data'),
    h('p', { class: 'wb-note' }, 'A summary of the motor’s performance, and its thrust curve for flight simulation.'),
    region((c) => h('table', { class: 'wb-summary' },
      h('tr', {}, h('td', { colspan: 3, class: 'wb-summary-title' }, model.title || '', h('br'), model.subtitle || '')),
      ...[['Grain mass', c.out.grainMass, 3, 'kg.'], ['', c.out.grainMassLb, 3, 'lb.'], ['Total impulse', c.out.totalImpulse, 1, 'N-sec.'], ['', c.out.totalImpulseLbs, 1, 'lb-sec.'],
        ['Average thrust', c.out.averageThrust, 1, 'N.'], ['', c.out.averageThrustLb, 1, 'lb.'], ['Thrust time', c.out.thrustTime, 3, 'sec.'], ['Specific Impulse', c.out.isp, 1, 'sec.']]
        .map(([l, v, d, u]) => h('tr', {}, h('td', {}, l), h('td', { class: 'num', title: String(v) }, h('b', {}, fmt(v, d))), h('td', {}, u))),
      h('tr', {}, h('td', {}, 'Motor Classification'), h('td', { class: 'num' }, h('b', {}, `${c.out.motorClass} ${fmt(c.out.averageThrust, 0)}`)), h('td', {})))),
    region((c) => h('table', { class: 'wb-summary wb-points' },
      h('tr', {}, h('td', { colspan: 4, class: 'wb-summary-title center' }, h('b', {}, 'Thrust-time data'), ' (approximates the curve)')),
      h('tr', {}, h('td', { colspan: 4 }, 'Time step ', h('b', { title: String(c.out.step) }, fmt(c.out.step, 4)), ' sec.')),
      h('tr', { class: 'units' }, h('th', {}, 'Data pt.'), h('th', { class: 'red' }, 'Time (sec.)'), h('th', { class: 'blue' }, 'Thrust (N.)'), h('th', { class: 'purple' }, 'Thrust (lb.)')),
      ...c.out.rows.map((r) => h('tr', {}, h('td', { class: 'num' }, String(r.n)), h('td', { class: 'num red', title: String(r.t) }, fmt(r.t, 3)),
        h('td', { class: 'num blue', title: String(r.thrust) }, fmt(r.thrust, 0)), h('td', { class: 'num purple' }, fmt(r.lbf, 0)))))),
  ];
  const fileNote = region((c) => {
    try {
      const f = engFile(c.result, model.eng, engNames());
      return h('p', { class: 'wb-note' }, `${f.filename}: ${f.points.length} points, ${fmt(f.impulse, 1)} N·s in the file (the design: ${fmt(f.designImpulse, 1)} N·s).`);
    } catch (err) {
      return h('p', { class: 'wb-note warn' }, err.message);
    }
  });
  const dl = h('button', { type: 'button', class: 'ghost' }, icon('download'), 'Download .eng');
  dl.onclick = downloadEng;
  const use = h('button', { type: 'button' }, 'Use in OpenRocket');
  use.onclick = useInOpenRocket;
  const right = [
    region((c) => xyChart({ title: 'Thrust vs time', x: { title: 'Time', unit: 'seconds' }, y: { title: 'Thrust', unit: 'Newtons' },
      series: [{ label: 'Thrust', color: 'var(--srm-blue)', markers: true, points: c.out.rows.map((r) => [r.t, r.thrust]) }] }, { height: 250 })),
    region((c) => xyChart({ title: '', x: { title: 'Time', unit: 'seconds' }, y: { title: 'Thrust', unit: 'Pounds' },
      series: [{ label: 'Thrust', color: 'var(--srm-purple)', markers: true, points: c.out.rows.map((r) => [r.t, r.lbf]) }] }, { height: 250 })),
    h('div', { class: 'wb-eng' }, h('h4', {}, 'Motor file for OpenRocket (.eng)'), ...engRows, fileNote, h('div', { class: 'wb-actions' }, dl, use)),
  ];
  return [h('div', { class: 'wb-cols' }, h('div', { class: 'wb-left' }, ...left), h('div', { class: 'wb-right' }, ...right))];
}

function propellantSheet() {
  const p = propellant(model.propellant);
  const props = [['Grain mass density, ideal', 'ρ<sub>p</sub>', 'g/cm³', 'density', 3], ['Ratio of specific heats, mixture', 'k', '–', 'k', 4],
    ['Effective molecular wt.', 'M', 'kg/kmol', 'M', 3], ['Chamber temperature', 'T<sub>o</sub>', 'K', 'T0', 0]];
  return [
    h('h3', { class: 'wb-heading' }, 'Propellant Data'),
    h('p', { class: 'wb-note' }, 'Propellant and combustion products, physical and thermochemical properties (SRM_2023). k is for the gas-particle mixture; M is the system mass divided by the number of gas moles; T', h('sub', {}, 'o'), ' is the adiabatic flame temperature.'),
    h('div', { class: 'wb-scroll' }, h('table', { class: 'wb-table wb-props' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Propellant type'), h('th', {}, 'symb.'), h('th', {}, 'units'), ...PROPELLANTS.map((x) => h('th', { class: x.name === p.name ? 'sel' : '' }, x.name)))),
      h('tbody', {}, ...props.map(([label, sym, unit, key, d]) => h('tr', {}, h('td', {}, label), h('td', { html: sym }), h('td', {}, unit),
        ...PROPELLANTS.map((x) => h('td', { class: `num ${x.name === p.name ? 'sel' : ''}` }, fmt(x[key], d)))))))),
    h('h4', { class: 'wb-subheading' }, `Burn rate: ${p.name}`),
    h('p', { class: 'wb-note' }, `${p.name} = ${p.note}. Burn rate r = a·P`, h('sup', {}, 'n'), ', r in mm/s and P in MPa.'),
    h('table', { class: 'wb-table wb-burn' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Pressure, MPa'), h('th', {}, 'a'), h('th', {}, 'n'))),
      h('tbody', {}, ...p.burn.map(([from, a, n], i) => h('tr', {}, h('td', {}, `${fmt(from, 3)} to ${fmt(p.burn[i + 1]?.[0] ?? p.burnUpTo, 3)}`),
        h('td', { class: 'num' }, fmt(a, 3)), h('td', { class: 'num' }, fmt(n, 4)))))),
    h('p', { class: 'wb-note' }, 'Conditions for these burn rates (SRM_2023, Burnrate worksheet): KNSB fine, KNDX, KNFR and KNSU with the oxidizer finely milled (mostly 60 to 125 µm); KNSB, KNMN and KNER coarse with it granular or lightly milled (mostly 150 to 250 µm); grain temperature 20 °C. Coarse burn rates courtesy Magnus Gudnason; KNPSB’s from static tests.'),
    h('p', { class: 'wb-note' }, 'Calculation: JSRM 3.3 (github.com/jbgust/jsrm), the Java version of Richard Nakka’s SRM_2023 spreadsheet that METEOR runs, with one change of ours that makes shaped grains quicker and leaves every result the same. Hollow-cylinder (BATES) grains are SRM’s own model; the other grain shapes are METEOR’s (JSRM’s geometry), which SRM does not cover. Predictions, not guarantees: test a motor statically before flying it.'),
  ];
}

// ------------------------------------------------------------------ drawings

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}, ...kids) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};

/** The nozzle's profile, as SRM's Nozzle Design worksheet draws it (to scale). */
function nozzleSvg(c) {
  const rc = c.m.chamber.diameter / 2;
  const rt = c.kn.dto / 2;
  const re = c.result.nozzle.exitDiameter / 2;
  const reo = c.result.nozzle.optimalExitDiameter / 2;
  const lc = c.noz.lconv;
  const lo = c.noz.overall;
  const lopt = lc + (reo - rt) / Math.tan(c.m.settings.divergence * Math.PI / 180);
  const W = Math.max(lo, lopt) * 1.08;
  const H = Math.max(rc, re, reo) * 2.3;
  const s = Math.min(560 / W, 300 / H);
  const ox = 30;
  const oy = 170;
  const X = (x) => ox + x * s;
  const Y = (y) => oy - y * s;
  const svg = svgEl('svg', { viewBox: '0 0 620 340', class: 'wb-drawing', role: 'img', 'aria-label': 'Nozzle profile' });
  svg.append(svgEl('line', { x1: X(0), y1: oy, x2: X(W), y2: oy, class: 'axis' }));
  svg.append(svgEl('line', { x1: X(0), y1: Y(rc) - 20, x2: X(0), y2: Y(-rc) + 20, class: 'axis' }));
  for (const sgn of [1, -1]) {
    svg.append(svgEl('polyline', { points: `${X(0)},${Y(sgn * rc)} ${X(lc)},${Y(sgn * rt)} ${X(lo)},${Y(sgn * re)}`, class: 'wall' }));
    svg.append(svgEl('line', { x1: X(lo), y1: Y(sgn * re), x2: X(lopt), y2: Y(sgn * reo), class: 'opt' }));
  }
  svg.append(svgEl('line', { x1: X(lo), y1: Y(re), x2: X(lo), y2: Y(-re), class: 'exit' }));
  svg.append(svgEl('line', { x1: X(lopt), y1: Y(reo), x2: X(lopt), y2: Y(-reo), class: 'opt dashed' }));
  const label = (x, y, text, anchor = 'start') => svgEl('text', { x, y, 'text-anchor': anchor }, text);
  svg.append(label(X(0) + 4, Y(-rc) + 34, 'entrance plane'), label(X(lc), Y(-rt) + 18, 'throat', 'middle'), label(X(lo) - 4, Y(-re) + 18, 'exit', 'end'),
    label(X(lopt) + 4, Y(reo) - 6, 'optimum exit'));
  return svg;
}

/** The grain's end, as seen down the motor: SRM's hollow cylinder, or the shape METEOR models. */
function grainSvg(g, chamberDiameter) {
  // Drawn once its dimensions are numbers (with an empty or bad cell, nothing yet).
  if (!(chamberDiameter > 0) || !(grainOuterDiameter(g) > 0) || GRAIN_FIELDS[g.type].some(([key]) => !(Number.isFinite(g[key]) && g[key] >= 0))) return null;
  const R = 130;
  const scale = R / (chamberDiameter / 2);
  const c = 150;
  const svg = svgEl('svg', { viewBox: '0 0 300 300', class: 'wb-drawing grain', role: 'img', 'aria-label': 'The grain, end on' });
  svg.append(svgEl('circle', { cx: c, cy: c, r: R, class: 'casing' }));
  const od = grainOuterDiameter(g) * scale / 2;
  const circle = (cx, cy, r) => `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
  const poly = (pts) => `M${pts.map((p) => p.map((v) => v.toFixed(2)).join(',')).join('L')}Z`;
  if (g.type === 'rodTube') {
    svg.append(svgEl('path', { d: `${circle(c, c, od)}${circle(c, c, g.tubeInnerDiameter * scale / 2)}`, class: 'grain', 'fill-rule': 'evenodd' }));
    svg.append(svgEl('circle', { cx: c, cy: c, r: g.rodDiameter * scale / 2, class: 'grain' }));
    return svg;
  }
  // The holes as JSRM builds them (grainHoles: millimetres from the centre, x to the right, y down).
  const at = (x, y) => [c + x * scale, c + y * scale];
  const holes = (grainHoles(g) ?? []).map((hole) => (hole.circle
    ? circle(...at(hole.circle[0], hole.circle[1]), hole.circle[2] * scale)
    : poly(hole.polygon.map(([x, y]) => at(x, y)))));
  // The grain with its holes cut out (the shapes may overlap, as METEOR's do: drawn as one path).
  const mask = svgEl('mask', { id: 'grain-holes' }, svgEl('rect', { x: 0, y: 0, width: 300, height: 300, fill: '#fff' }),
    ...holes.map((d) => svgEl('path', { d, fill: '#000' })));
  svg.append(svgEl('defs', {}, mask), svgEl('circle', { cx: c, cy: c, r: od, class: 'grain', mask: 'url(#grain-holes)' }));
  return svg;
}

// ------------------------------------------------------------------ the motor file

function engNames() {
  return { title: [model.title, model.subtitle].filter(Boolean).join(' '), propellantName: model.propellant, grainLabel: GRAINS[model.grain.type].label };
}

/** The .eng file for the motor on show, or null (and the Output worksheet, saying what is missing). */
function currentEng() {
  if (!calc) {
    toast(problem ? `The motor is not worked out yet: ${problem}` : 'Wait for the calculation to finish.');
    return null;
  }
  try {
    return engFile(calc.result, model.eng, engNames());
  } catch (e) {
    toast(e.message);
    engAsked = engMissing(model.eng).length > 0;
    if (view !== 'motor' || sheet !== 'output') {
      view = 'motor';
      sheet = 'output';
      renderSheet();
    } else markEngDetails();
    revealEngDetails();
    return null;
  }
}

function downloadEng() {
  const f = currentEng();
  if (f) saveFile(new TextEncoder().encode(f.text), f.filename);
}

let adding = false;

/**
 * Adds the motor to their custom motors and saves it, with the motor's id: the motor it added
 * before is removed once the new one is in and saved (never before, so a failure loses nothing).
 */
async function useInOpenRocket() {
  if (adding) return;
  const f = currentEng();
  if (!f) return;
  adding = true;
  const buttons = [$('#use-openrocket'), ...document.querySelectorAll('.wb-eng .wb-actions button')];
  buttons.forEach((b) => (b.disabled = true));
  try {
    const bytes = new TextEncoder().encode(f.text);
    const { motors, text } = readMotorFile(f.filename, Object.assign(bytes, { toString: () => f.text }));
    if (!(await motorName())) return; // asked first: nothing is added if they cancel
    const before = record?.motor_id ?? null;
    const added = await api('motors', { action: 'add', filename: f.filename, content: text, summary: JSON.stringify(motors), ...(before ? { replaces: before } : {}) });
    try {
      if (!(await save({ motorId: added.id, quiet: true }))) throw new Error('The motor could not be saved.');
    } catch (e) {
      await api('motors', { action: 'delete', id: added.id }).catch(() => {});
      throw e;
    }
    if (before && before !== added.id) await api('motors', { action: 'delete', id: before }).catch(() => {});
    addedDialog(motors[0]);
  } catch (e) {
    toast(e.message);
  } finally {
    adding = false;
    buttons.forEach((b) => (b.disabled = false));
  }
}

async function addedDialog(m) {
  const list = h('div', { class: 'list' }, h('div', { class: 'item sub' }, 'Loading your designs…'));
  const done = h('button', { type: 'button' }, 'Done');
  const { close } = modal('Added to OpenRocket', [
    h('p', {}, `${m.designation} (${m.manufacturer}) is now one of your custom motors. In a design, open Motors & Configuration, then Select a rocket motor: it is listed with the other motors, under ${m.manufacturer}. A design already open needs its page reloaded to see it. Once you choose it in a shared design, it goes with the design: everyone in it can see and use it, even without this motor design. Designs that used an earlier version of it switch to this one the next time they are opened.`),
    h('p', { class: 'hint' }, 'Open a design to use it now:'),
    list,
  ], [done]);
  done.onclick = close;
  try {
    const designs = (await api('designs', { action: 'list' })).sort((a, b) => a.name.localeCompare(b.name));
    list.replaceChildren(...(designs.length ? designs.map((d) => h('a', { class: 'item', href: `/design.html?id=${encodeURIComponent(d.id)}` }, icon('rocket'), h('div', { class: 'grow' }, d.name))) : [h('div', { class: 'item sub' }, 'No designs yet.')]));
  } catch {
    list.replaceChildren(h('a', { class: 'item', href: '/' }, icon('rocket'), h('div', { class: 'grow' }, 'Your designs')));
  }
}

// ------------------------------------------------------------------ saving

/** What a motor's card shows, kept with it: { designation, curve, impulse, isp, propellant, grain }. */
function cardOf() {
  if (!calc) return null;
  return {
    designation: calc.out.designation,
    curve: calc.out.rows.map((r) => [r.t, r.thrust]),
    impulse: calc.out.totalImpulse,
    isp: calc.out.isp,
    propellant: model.propellant,
    grain: GRAINS[model.grain.type].label,
  };
}

function summaryOf(card) {
  if (!card) return `${model.propellant} · ${GRAINS[model.grain.type].label}`;
  const segs = model.grain.segments > 1 ? ` × ${model.grain.segments}` : '';
  return `${card.designation} · ${card.propellant} · ${card.grain}${segs}`;
}

/** The motor's name: as typed above the sheets, else its title, else asked for (null if they cancel). */
async function motorName() {
  const name = $('#motor-name').value.trim() || model.title?.trim() || (await promptDialog('Save motor', 'Name', calc?.out.designation ?? 'My motor', 'Save'))?.trim();
  if (name) $('#motor-name').value = name;
  return name || null;
}

// Saves run one after another, so that two at once (Save, and Use in OpenRocket) make one motor.
let saving = Promise.resolve();

function save(options) {
  const run = saving.catch(() => {}).then(() => saveNow(options));
  saving = run;
  return run;
}

async function saveNow({ motorId, quiet = false } = {}) {
  const name = await motorName();
  if (!name) return null;
  const card = cardOf();
  const body = {
    name,
    summary: summaryOf(card),
    data: JSON.stringify({ v: 1, model, card }),
    ...(motorId !== undefined ? { motor_id: motorId } : {}),
  };
  const button = $('#save');
  button.disabled = true;
  try {
    if (record) {
      record = await api('motorDesigns', { action: 'update', id: record.id, ...body });
      if (record.name !== name) record = await api('motorDesigns', { action: 'rename', id: record.id, name });
    } else {
      record = await api('motorDesigns', { action: 'create', ...body });
      const url = new URL(location.href);
      url.search = `?id=${encodeURIComponent(record.id)}`;
      history.replaceState(null, '', url);
    }
    dirty = false;
    button.classList.remove('unsaved');
    if (!quiet) toast('Saved. It is with your motors.');
    return record;
  } catch (e) {
    toast(e.message);
    throw e;
  } finally {
    button.disabled = false;
  }
}

// ------------------------------------------------------------------ the workbook

function openWorkbook() {
  document.body.classList.add('workbook-page');
  $('#workbook').hidden = false;
  $('#motor-name').value = record?.name ?? '';
  $('#motor-name').oninput = markDirty;
  $('#save').onclick = () => save().catch(() => {});
  $('#download-eng').onclick = downloadEng;
  $('#use-openrocket').onclick = useInOpenRocket;
  for (const link of [$('#all-motors'), $('.topbar .crumb')]) {
    link.onclick = async (e) => {
      if (!dirty) return;
      e.preventDefault();
      if (await confirmDialog('Leave without saving?', 'Your changes to this motor are not saved.', 'Leave', true)) {
        dirty = false;
        location.href = link.href;
      }
    };
  }
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });
  renderTabs();
  renderSheet();
  startCalculator().catch((e) => status(e.message, 'error'));
  recalc();
}

/** A saved motor's worksheets, with anything a newer version added filled in from SRM's example. */
function modelOf(r) {
  const base = exampleMotor();
  const saved = JSON.parse(r.data).model ?? {};
  return {
    ...base, ...saved,
    chamber: { ...base.chamber, ...saved.chamber },
    throat: { ...base.throat, ...saved.throat },
    settings: { ...base.settings, ...saved.settings },
    eng: { ...base.eng, ...saved.eng },
    grain: saved.grain ?? base.grain,
    ...(saved.casing ? { casing: { ...suggestedCasing(saved.chamber?.diameter ?? base.chamber.diameter), ...saved.casing } } : {}),
    ...(saved.closure ? { closure: closureOf(saved, saved.chamber?.diameter ?? base.chamber.diameter) } : {}),
  };
}

/**
 * A saved closure, with what was added since filled in. One saved before bolts had a length kept
 * the thread they engage in the closure instead: the same bolt is that, plus the casing wall it
 * goes through first (the casing's then, Casing Design's or the one it suggested).
 */
function closureOf(saved, chamberDiameter) {
  const cl = { ...defaultClosure(), ...saved.closure };
  if (saved.closure.length == null && Number.isFinite(saved.closure.engagement)) {
    const casing = saved.casing?.set ? { ...suggestedCasing(chamberDiameter), ...saved.casing } : suggestedCasing(chamberDiameter);
    cl.length = Number((saved.closure.engagement + casing.wall).toPrecision(12));
  }
  delete cl.engagement;
  delete cl.hollow; // never published: the closure's thickness took its place
  return cl;
}

// ------------------------------------------------------------------ home: your motors

let motors = [];

let menusClose = false;

async function showMotors() {
  $('#motors').hidden = false;
  $('#motor-search').oninput = renderMotors;
  if (!menusClose) {
    menusClose = true;
    document.addEventListener('click', () => document.querySelectorAll('.menu').forEach((m) => (m.hidden = true)));
  }
  try {
    motors = await api('motorDesigns', { action: 'list' });
  } catch (e) {
    toast(e.message);
    motors = [];
  }
  renderMotors();
}

function renderMotors() {
  const q = $('#motor-search').value.trim().toLowerCase();
  const shown = motors.filter((m) => !q || m.name.toLowerCase().includes(q) || (m.summary ?? '').toLowerCase().includes(q));
  $('#motors-empty').hidden = motors.length > 0;
  $('#motor-grid').replaceChildren(...shown.map(motorCard));
}

function motorCard(r) {
  let card = null;
  try {
    card = JSON.parse(r.data).card;
  } catch {
    // shown without its curve
  }
  const open = () => { location.href = `/motor.html?id=${encodeURIComponent(r.id)}`; };
  const thumb = h('div', { class: 'thumb motor-thumb' }, curveSvg(card?.curve), card ? h('span', { class: 'motor-class' }, card.designation) : null);
  thumb.onclick = open;
  const more = h('button', { class: 'ghost icon', title: 'More', 'aria-label': `More actions for ${r.name}` }, icon('more'));
  const menu = h('div', { class: 'menu', hidden: true });
  const item = (ic, label, fn, cls) => {
    const b = h('button', { class: cls }, icon(ic), label);
    b.onclick = (e) => {
      e.stopPropagation();
      menu.hidden = true;
      fn();
    };
    return b;
  };
  menu.append(
    item('flame', 'Open', open),
    item('copy', 'Duplicate', () => duplicateMotor(r)),
    item('edit', 'Rename', () => renameMotor(r)),
    h('hr'),
    item('trash', 'Delete', () => deleteMotor(r), 'danger'),
  );
  more.onclick = (e) => {
    e.stopPropagation();
    document.querySelectorAll('.menu').forEach((m) => m !== menu && (m.hidden = true));
    menu.hidden = !menu.hidden;
    if (!menu.hidden) {
      menu.classList.remove('up');
      if (menu.getBoundingClientRect().bottom > window.innerHeight - 8) menu.classList.add('up');
    }
  };
  return h('article', { class: 'card', 'data-id': r.id },
    thumb,
    h('div', { class: 'body', onclick: open },
      h('h3', { title: r.name }, r.name),
      r.summary ? h('div', { class: 'meta' }, h('span', {}, r.summary)) : null,
      card ? h('div', { class: 'meta' }, h('span', {}, `${fmt(card.impulse, 1)} N·s · Isp ${fmt(card.isp, 1)} s`)) : null,
      r.motor_id ? h('div', { class: 'meta' }, h('span', { class: 'badge' }, 'In OpenRocket')) : null),
    h('div', { class: 'foot' },
      h('span', { class: 'hint' }, `Saved ${timeAgo(Date.parse(r.updated_date ?? r.created_date) || Date.now())}`),
      h('span', { class: 'spacer' }),
      h('span', { class: 'menu-wrap' }, more, menu)));
}

async function duplicateMotor(r) {
  const name = await promptDialog('Duplicate motor', 'Name of the copy', `${r.name} (copy)`, 'Duplicate');
  if (!name) return;
  try {
    const full = await api('motorDesigns', { action: 'get', id: r.id });
    await api('motorDesigns', { action: 'create', name, summary: full.summary, data: full.data });
    await showMotors();
  } catch (e) {
    toast(e.message);
  }
}

async function renameMotor(r) {
  const name = await promptDialog('Rename motor', 'Name', r.name, 'Rename');
  if (!name || name === r.name) return;
  try {
    await api('motorDesigns', { action: 'rename', id: r.id, name });
    await showMotors();
  } catch (e) {
    toast(e.message);
  }
}

async function deleteMotor(r) {
  const extra = r.motor_id ? ' It stays among your custom motors for OpenRocket: remove it there (Your designs, Motors) if you no longer use it.' : '';
  if (!(await confirmDialog('Delete motor?', `“${r.name}” will be deleted. This cannot be undone.${extra}`, 'Delete', true))) return;
  try {
    await api('motorDesigns', { action: 'delete', id: r.id });
    await showMotors();
  } catch (e) {
    toast(e.message);
  }
}

// ------------------------------------------------------------------ start

async function main() {
  me = await currentUser();
  if (!me) {
    $('#signed-out').hidden = false;
    return;
  }
  $('#me').replaceChildren(avatar(me), h('span', { class: 'name' }, me.name));
  $('#me').hidden = false;
  // Java starts at once, while their plan and their motor are looked up: each lookup is a round trip
  // to the site's server, a third of a second or more from far away, and Java's start is the long part.
  if (params.has('id') || params.has('new')) startCalculator().catch(() => {}); // openWorkbook says if it fails
  await requirePlan({ full: true }); // without a plan (or with OpenRocket only): the plans notice (src/plan.js)
  if (params.has('id')) {
    try {
      record = await api('motorDesigns', { action: 'get', id: params.get('id') });
      model = modelOf(record);
    } catch (e) {
      toast(e.message);
      return showMotors();
    }
    return openWorkbook();
  }
  if (params.has('new')) {
    model = exampleMotor();
    model.title = 'My rocket motor';
    model.subtitle = 'utilizing KNDX propellant.';
    return openWorkbook();
  }
  return showMotors();
}

main().catch((e) => toast(e.message));
