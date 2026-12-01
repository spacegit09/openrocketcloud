// The bolted closure: the forward closure (bulkhead) or the nozzle, held in the casing by radial
// bolts through the casing wall, worked out as a bolted joint loaded in shear. Its checks are
// Shigley's for such a joint (Budynas & Nisbett, Shigley's Mechanical Engineering Design, ch. 8,
// "Bolted and Riveted Joints Loaded in Shear": shear of the bolts, bearing, shear tear-out and
// tension of the member at its holes), with the load and conventions of the MIT Rocket Team's
// radial bolt calculation (Lecture 5, "Hardware Design of Cases and Bolts", boltcalcs.m: the
// chamber pressure on the closure's area, shared by the bolts; one ring of holes takes the whole load
// for tear-out and net tension; a factor of safety of 2 or more on every check).
//
// Every check is a stress at the design pressure against the material's yield strength in that kind
// of loading (in shear: 0.577 of the tensile yield strength, the distortion-energy theory); the
// safety factor is the one over the other. The smallest is the joint's. Stresses grow with the
// pressure, so the pressure at which the first part yields is the design pressure times it.
//
// The page's units: millimetres, MPa and newtons (MPa × mm² = N).

import { CASING_MATERIALS, MPA_PER_KSI, materialProperties } from './casing.js';

export const IN = 25.4; // mm
export const LBF_PER_N = 1 / 4.4482216152605;
/** Shear yield strength from tensile yield strength (distortion energy: Shigley, Ssy = 0.577 Sy). */
export const SHEAR_YIELD = 0.577;

/**
 * Threads: ISO metric coarse (ISO 261) and Unified (ASME B1.1), in mm. `hole` is the clearance hole
 * in the casing: ISO 273's medium series for metric; for inch, normal-fit drills (#30 for #4).
 */
const metric = (id, d, p, hole) => ({ id, label: `M${d} × ${p}`, system: 'metric', d, pitch: p, hole });
const unified = (id, label, d, tpi, hole) => ({ id, label, system: 'inch', d: d * IN, pitch: IN / tpi, tpi, hole: hole * IN });
export const THREADS = [
  metric('M3', 3, 0.5, 3.4), metric('M4', 4, 0.7, 4.5), metric('M5', 5, 0.8, 5.5), metric('M6', 6, 1, 6.6),
  metric('M8', 8, 1.25, 9), metric('M10', 10, 1.5, 11), metric('M12', 12, 1.75, 13.5),
  unified('4-40', '#4-40 UNC', 0.112, 40, 0.1285), unified('6-32', '#6-32 UNC', 0.138, 32, 0.144),
  unified('8-32', '#8-32 UNC', 0.164, 32, 0.1695), unified('10-24', '#10-24 UNC', 0.19, 24, 0.196),
  unified('10-32', '#10-32 UNF', 0.19, 32, 0.196), unified('1/4-20', '¼-20 UNC', 0.25, 20, 0.257),
  unified('1/4-28', '¼-28 UNF', 0.25, 28, 0.257), unified('5/16-18', '5⁄16-18 UNC', 0.3125, 18, 0.3281),
  unified('3/8-16', '⅜-16 UNC', 0.375, 16, 0.3906),
];
export const thread = (id) => THREADS.find((t) => t.id === id) ?? null;

/**
 * The thread's root (minor) diameter, as Shigley's tables of thread areas work it out: metric
 * d − 1.226 869 p (Table 8-1), Unified d − 1.299 038 p (Table 8-2). The bolt's area in shear where
 * the threads cross the shear plane.
 */
export function rootDiameter(t) {
  return t.d - (t.system === 'metric' ? 1.226869 : 1.299038) * t.pitch;
}

/** Bolt materials: minimum tensile (su) and yield (sy) strengths, MPa. */
const grade = (id, label, su, sy, source) => ({ id, label, su, sy, source });
const ksi = (v) => v * MPA_PER_KSI;
export const BOLT_GRADES = [
  grade('iso-4.6', 'Steel, class 4.6', 400, 240, 'ISO 898-1'),
  grade('iso-8.8', 'Steel, class 8.8', 800, 640, 'ISO 898-1 (to 16 mm)'),
  grade('iso-10.9', 'Alloy steel, class 10.9', 1040, 940, 'ISO 898-1'),
  grade('iso-12.9', 'Alloy steel, class 12.9 (socket head cap screws)', 1220, 1100, 'ISO 898-1'),
  grade('a2-70', 'Stainless steel, A2-70 or A4-70', 700, 450, 'ISO 3506-1'),
  grade('a4-80', 'Stainless steel, A2-80 or A4-80', 800, 600, 'ISO 3506-1'),
  grade('sae-2', 'Steel, SAE grade 2', ksi(74), ksi(57), 'SAE J429 (¼ to ¾ in)'),
  grade('sae-5', 'Steel, SAE grade 5', ksi(120), ksi(92), 'SAE J429 (¼ to 1 in)'),
  grade('sae-8', 'Alloy steel, SAE grade 8', ksi(150), ksi(130), 'SAE J429'),
  grade('a574', 'Alloy steel socket head cap screws (ASTM A574)', ksi(180), ksi(153), 'ASTM A574 (to ½ in)'),
];
export const boltGrade = (id) => BOLT_GRADES.find((g) => g.id === id) ?? null;

/** Where the design pressure comes from. */
export const PRESSURE_FROM = [
  ['motor', 'Motor’s peak pressure'],
  ['casing', 'Casing’s design pressure'],
  ['burst', 'Casing’s burst pressure'],
  ['entered', 'My own pressure'],
];

/** The bolted closure of a motor that has none yet: 8 M5 bolts, class 8.8, into a 6061-T6 closure. */
export function defaultClosure() {
  const closure = materialProperties('6061-t6');
  const g = boltGrade('iso-8.8');
  return {
    set: false, end: 'forward', pressureFrom: 'motor', pressure: null, designFactor: 2,
    bolts: 8, rows: 1, thread: 'M5', grade: g.id, sy: g.sy, su: g.su, threadsInShear: 'yes',
    hole: 5.5, edge: 8, engagement: 8, material: '6061-t6', fty: closure.fty, ftu: closure.ftu,
  };
}

/** The closure's material: Nakka's table (casing.js), or one's own ("other"), with Fty in MPa. */
export const closureMaterials = () => CASING_MATERIALS.filter((m) => m.fty != null && m.e != null && m.e > 1);

export const MODES = {
  boltShear: 'Bolt shear',
  casingBearing: 'Bearing on the casing',
  tearOut: 'Casing tear-out',
  netTension: 'Casing net tension',
  closureBearing: 'Bearing in the closure',
};

/**
 * The joint worked out: {
 *   area, force, perBolt, t, root, shearArea, spacing, netArea,
 *   modes: [{ id, name, stress, allowable, factor, pressure }], governing (a mode), factor (the
 *   smallest), yieldPressure, ok (factor ≥ the design factor), notes (cautions) }.
 * Throws for values that cannot be, in the site's words. Inputs (mm, MPa):
 *   end ('forward' or 'nozzle'), pressure, di and do (the casing's inside and outside diameters),
 *   dt (the throat, for the nozzle), casingFty, bolts, rows, d, root, threadsInShear, boltSy, hole,
 *   edge, engagement, closureFty, designFactor.
 *
 *   A   = π/4 Di²                       forward closure (the whole bore)
 *   A   = π/4 (Di² − Dt²)               nozzle (all but the throat)
 *   F   = P A                           the closure's load
 *   Fb  = F / (N R)                     each bolt's share (N bolts in each of R rows)
 *   As  = π/4 dr² (threads in the shear plane) or π/4 d² (the shank)
 *   τb  = Fb / As                       bolt shear              against 0.577 Sy (bolt)
 *   σbr = Fb / (d t)                    bearing on the casing   against Fty (casing)
 *   τto = F / (2 N t (e − dh/2))        casing tear-out         against 0.577 Fty (casing)
 *   σnt = F / (π/4 (Do² − Di²) − N dh t) casing net tension     against Fty (casing)
 *   σbc = Fb / (d Le)                   bearing in the closure  against Fty (closure)
 *   n   = allowable / stress;  P_yield = P × min n
 */
export function closureDesign(j) {
  const pos = (v, what) => {
    if (!(Number.isFinite(v) && v > 0)) throw new Error(`Enter ${what} (more than 0).`);
  };
  const count = (v, what, most) => {
    if (!(Number.isInteger(v) && v >= 1 && v <= most)) throw new Error(`The ${what} must be a whole number from 1 to ${most}.`);
  };
  pos(j.pressure, 'the design pressure');
  pos(j.do, 'the casing’s outside diameter');
  pos(j.di, 'the casing’s inside diameter');
  if (!(j.di < j.do)) throw new Error('The casing has no wall: its inside diameter is not less than its outside. Check the casing on Casing Design.');
  pos(j.casingFty, 'the casing’s yield strength, Fty');
  count(j.bolts, 'number of bolts', 200);
  count(j.rows, 'number of rows', 10);
  pos(j.d, 'the bolt diameter');
  pos(j.root, 'the bolt’s root diameter');
  pos(j.boltSy, 'the bolt’s yield strength, Sy');
  pos(j.hole, 'the hole diameter');
  pos(j.edge, 'the edge distance');
  pos(j.engagement, 'the thread engagement in the closure');
  pos(j.closureFty, 'the closure’s yield strength, Fty');
  pos(j.designFactor, 'the design factor');
  if (j.hole < j.d) throw new Error('The hole in the casing is narrower than the bolt. Enter the hole’s diameter (the bolt’s, or more).');
  if (j.edge <= j.hole / 2) throw new Error('The holes reach the casing’s end: the edge distance (from the casing’s end to the middle of a hole) must be more than half the hole. Move the bolts farther from the end.');
  const t = (j.do - j.di) / 2;
  const dm = (j.do + j.di) / 2;
  const spacing = Math.PI * dm / j.bolts; // centre to centre, around the casing's mid-wall
  if (spacing <= j.hole) throw new Error(`The holes would run into each other: ${j.bolts} holes of ${fmt(j.hole, 2)} mm do not fit around the casing (${fmt(spacing, 2)} mm apart, centre to centre). Use fewer or smaller bolts.`);
  let dt = 0;
  if (j.end === 'nozzle') {
    dt = Number.isFinite(j.dt) && j.dt > 0 ? j.dt : 0;
    if (dt >= j.di) throw new Error('The throat is as wide as the casing’s inside: the nozzle would hold no pressure. Check the motor’s throat and chamber.');
  }
  const area = Math.PI / 4 * (j.di ** 2 - dt ** 2);
  const force = j.pressure * area;
  const n = j.bolts * j.rows;
  const perBolt = force / n;
  const shearArea = Math.PI / 4 * (j.threadsInShear ? j.root : j.d) ** 2;
  const netArea = Math.PI / 4 * (j.do ** 2 - j.di ** 2) - j.bolts * j.hole * t;
  if (!(netArea > 0)) throw new Error('The bolt holes leave no casing between them. Use fewer or smaller bolts.');
  const tearLength = j.edge - j.hole / 2; // from the hole's edge to the casing's end
  const mode = (id, stress, allowable) => {
    const factor = allowable / stress;
    return { id, name: MODES[id], stress, allowable, factor, pressure: j.pressure * factor };
  };
  const modes = [
    mode('boltShear', perBolt / shearArea, SHEAR_YIELD * j.boltSy),
    mode('casingBearing', perBolt / (j.d * t), j.casingFty),
    mode('tearOut', force / (2 * j.bolts * t * tearLength), SHEAR_YIELD * j.casingFty),
    mode('netTension', force / netArea, j.casingFty),
    mode('closureBearing', perBolt / (j.d * j.engagement), j.closureFty),
  ];
  const governing = modes.reduce((a, b) => (b.factor < a.factor ? b : a));
  const notes = [];
  if (j.designFactor < 1) notes.push('The design factor is below 1: the joint would yield below its design pressure.');
  else if (j.designFactor < 1.5) notes.push('The design factor is below 1.5. MIT’s Rocket Team asks for 2 or more on every check of a bolted closure.');
  if (j.edge < 1.5 * j.d) {
    notes.push(`The bolts are ${fmt(j.edge / j.d, 2)} bolt diameters from the casing’s end: less than the 1.5 that keeps a hole from tearing out (Shigley)${j.edge < 1.25 * j.d ? ', and less than MIT’s minimum of 1.25' : ''}. Move them farther from the end.`);
  }
  if (spacing < 3 * j.d) notes.push(`The bolts are ${fmt(spacing / j.d, 2)} bolt diameters apart, centre to centre: less than the 3 preferred (AISC 360 J3.3; at least 2⅔).`);
  if (j.engagement < 1.5 * j.d) notes.push(`The thread engagement in the closure is ${fmt(j.engagement / j.d, 2)} bolt diameters: less than the 1.5 MIT’s Rocket Team asks for in tapped aluminum.`);
  if (j.rows > 1) notes.push('With more than one row, the bolts are taken to share the load equally; tear-out and net tension are checked at one row with the whole load, as MIT’s calculation does.');
  if (!j.threadsInShear) notes.push('The bolt’s shank (not its thread) is taken across the joint between casing and closure: only so if the thread starts inside the closure.');
  if (t < 0.5 * j.d) notes.push('The casing wall is thinner than half a bolt diameter: bearing on the casing tends to govern. A thicker wall, more bolts or a ring inside the casing spreads the load.');
  return {
    area, force, perBolt, t, dt, root: j.root, shearArea, spacing, netArea, tearLength, modes, governing,
    factor: governing.factor, yieldPressure: governing.pressure, ok: governing.factor >= j.designFactor, notes,
  };
}

/**
 * The closure as the page holds it (`cl`: see defaultClosure), with what it takes from the rest of
 * the motor: `casing` (casingResult, with its outerDiameter), the motor's peak chamber pressure
 * `peak` (MPa above the air outside, or null if not worked out) and its `throat` (mm, or null).
 * Returns { inputs, pressureNote } for closureDesign, or throws in the site's words.
 */
export function closureInputs(cl, { casing, peak = null, throat = null }) {
  let pressure;
  if (cl.pressureFrom === 'motor') {
    if (!(Number.isFinite(peak) && peak > 0)) throw new Error('The motor’s peak chamber pressure shows here once the motor is worked out. Or choose another design pressure.');
    pressure = peak;
  } else if (cl.pressureFrom === 'casing') pressure = casing.designPressure;
  else if (cl.pressureFrom === 'burst') pressure = casing.burstPressure;
  else pressure = cl.pressure;
  const t = thread(cl.thread);
  if (!t) throw new Error('Choose the bolts’ thread.');
  let pressureNote = null;
  if (cl.end === 'nozzle' && !(Number.isFinite(throat) && throat > 0)) {
    pressureNote = 'The throat comes from the motor once it is worked out: until then the nozzle is taken as closing the whole bore (more load).';
  }
  return {
    pressureNote,
    inputs: {
      end: cl.end, pressure, di: casing.inside, do: casing.outerDiameter, dt: cl.end === 'nozzle' ? throat : null, casingFty: casing.fty,
      bolts: cl.bolts, rows: cl.rows, d: t.d, root: rootDiameter(t), threadsInShear: cl.threadsInShear !== 'no', boltSy: cl.sy,
      hole: cl.hole, edge: cl.edge, engagement: cl.engagement, closureFty: cl.fty, designFactor: cl.designFactor,
    },
  };
}

function fmt(v, digits) {
  return Number.isFinite(v) ? v.toFixed(digits) : '–';
}
