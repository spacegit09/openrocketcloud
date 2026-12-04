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
// A bolt of length L (under its head) reaches L − t past the casing wall into the closure. A nozzle
// is a ring round its gas passage, and a forward closure may be hollow or cup-shaped: a bolt that
// reaches past its thickness under the bolts goes through, and only that thickness of its thread
// holds. Its tapped hole goes past the bolt by the threads the tap's tip cuts short and one pitch
// more (Machinery's Handbook's chamfers; Kennametal's rule for blind holes), and then the drill's
// 118° point; one deeper than the closure is drilled and tapped through. The seal (an O-ring) is
// taken to be on the chamber's side of the bolts, so a bolt or a hole that goes through lets no gas
// past it.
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

/**
 * Taps, with the threads their tip cuts short (the chamfer), the most of each kind's range in
 * Machinery's Handbook: plug taps 3 to 5 threads, bottoming taps about 1½.
 */
export const TAPS = [
  { id: 'plug', label: 'Plug tap (the usual)', chamfer: 5 },
  { id: 'bottoming', label: 'Bottoming tap', chamfer: 1.5 },
];
export const tap = (id) => TAPS.find((t) => t.id === id) ?? null;
/** A 118° drill's point is (D/2) / tan 59° long: 0.300 of the drill's diameter. */
export const DRILL_POINT = 0.5 / Math.tan(59 * Math.PI / 180);

/** The bolted closure of a motor that has none yet: 8 M5 bolts, class 8.8, into a 6061-T6 closure. */
export function defaultClosure() {
  const closure = materialProperties('6061-t6');
  const g = boltGrade('iso-8.8');
  return {
    set: false, end: 'forward', pressureFrom: 'motor', pressure: null, designFactor: 2,
    bolts: 8, rows: 1, thread: 'M5', grade: g.id, sy: g.sy, su: g.su, threadsInShear: 'yes',
    hole: 5.5, edge: 8, length: 10, tap: 'plug', depthFrom: 'shape', thickness: null, exitOut: 0, material: '6061-t6', fty: closure.fty, ftu: closure.ftu,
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
 * The nozzle's gas passage across, mm, at `x` mm in from the casing's end, as Nozzle Design draws it:
 * a cone from the exit to the throat, at the divergence half-angle, and one from the throat to the
 * chamber at the convergence half-angle. `nz`: { entrance (the chamber's diameter), throat, exit,
 * convergence, divergence (degrees), exitOut (how far the exit stands out past the casing's end;
 * less than 0 inside it) }. Null where there is no nozzle: behind its exit, or past its entrance.
 */
export function nozzleBore(nz, x) {
  const s = x + nz.exitOut; // from the exit, forward
  const ta = Math.tan(nz.divergence * Math.PI / 180);
  const tb = Math.tan(nz.convergence * Math.PI / 180);
  const ldiv = (nz.exit - nz.throat) / 2 / ta;
  const lconv = (nz.entrance - nz.throat) / 2 / tb;
  if (!(s >= 0 && s <= ldiv + lconv)) return null;
  return s <= ldiv ? nz.exit - 2 * s * ta : nz.throat + 2 * (s - ldiv) * tb;
}

/** The nozzle's length from its exit to the chamber, mm (Nozzle Design's overall length). */
export function nozzleLength(nz) {
  return (nz.exit - nz.throat) / 2 / Math.tan(nz.divergence * Math.PI / 180) + (nz.entrance - nz.throat) / 2 / Math.tan(nz.convergence * Math.PI / 180);
}

/**
 * The joint worked out: {
 *   area, force, perBolt, t, root, shearArea, spacing, netArea,
 *   modes: [{ id, name, stress, allowable, factor, pressure }], governing (a mode), factor (the
 *   smallest), yieldPressure, reach (the bolt past the casing wall, L − t), engagement (its thread
 *   that holds in the closure: reach, up to the closure's thickness under it), through (the bolts go
 *   through the closure, into its hollow or the nozzle's bore), hole (the tapped holes in the
 *   closure, or null while the nozzle is not known: { tap, tapDrill, past, drillDepth, point, depth,
 *   wall, sideWall, bore, left, maxLength, position, length }),
 *   problems ([{ id, short, text }]: what keeps the joint from being made as it is), ok (factor ≥
 *   the design factor, and no problems), notes (cautions) }.
 * Throws for values that cannot be, in the site's words. Inputs (mm, MPa):
 *   end ('forward' or 'nozzle'), pressure, di and do (the casing's inside and outside diameters),
 *   dt (the throat, for the nozzle), casingFty, bolts, rows, d, pitch, root, threadsInShear, boltSy,
 *   hole, edge, length (the bolt's, under its head), tap, thickness (the closure's under the bolts,
 *   as entered; null: a solid forward closure, or the nozzle's cones), nozzle (for the nozzle: see
 *   nozzleBore; null while not known), closureFty, designFactor.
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
 *   Le  = min(L − t, tc)                the bolt's thread that holds in the closure (tc: below)
 *   σbc = Fb / (d Le)                   bearing in the closure  against Fty (closure)
 *   n   = allowable / stress;  P_yield = P × min n
 *
 *   dd  = d − p                         the tap drill
 *   Ld  = (L − t) + (c + 1) p           the drilled hole (c: the tap's chamfer, in threads)
 *   H   = Ld + 0.300 dd                 to the tip of the drill's point
 *   tc  = as entered, Di/2 (solid) or (Di − Dnozzle(x))/2   the closure's thickness under the bolts
 *   m   = min(tc(e) − H, tc(e ± d/2) − Ld)   metal left under a hole: below 0, drilled and tapped through
 *   Lmax = t + min(tc, tc,side)         the longest bolt that ends inside the closure
 * The seal (an O-ring) is taken to be on the chamber's side of the bolts: a bolt or a hole that goes
 * through into the closure's hollow or the nozzle's bore lets no gas past it. Past the closure, a
 * bolt holds nothing.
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
  pos(j.length, 'the bolts’ length (under the head)');
  pos(j.pitch, 'the thread’s pitch');
  const tp = tap(j.tap);
  if (!tp) throw new Error('Choose the tap the holes are threaded with.');
  const part = j.end === 'nozzle' ? 'nozzle' : 'closure';
  if (j.thickness != null) {
    pos(j.thickness, `the ${part}’s thickness under the bolts`);
    if (j.thickness > j.di / 2) throw new Error(`The ${part} is more than ${fmt(j.di / 2, 2)} mm thick under the bolts: more than solid to its middle. Enter its thickness from the casing’s inside to its ${part === 'nozzle' ? 'bore' : 'hollow'}.`);
  } else if (j.end === 'nozzle' && j.nozzle && !Number.isFinite(j.nozzle.exitOut)) {
    throw new Error('Enter how far the nozzle’s exit stands out past the casing’s end (0 if flush, less than 0 if inside).');
  }
  pos(j.closureFty, 'the closure’s yield strength, Fty');
  pos(j.designFactor, 'the design factor');
  if (j.hole < j.d) throw new Error('The hole in the casing is narrower than the bolt. Enter the hole’s diameter (the bolt’s, or more).');
  if (j.edge <= j.hole / 2) throw new Error('The holes reach the casing’s end: the edge distance (from the casing’s end to the middle of a hole) must be more than half the hole. Move the bolts farther from the end.');
  const t = (j.do - j.di) / 2;
  const reach = j.length - t; // the bolt past the casing wall
  if (!(reach > 0)) throw new Error(`The bolts do not reach the closure: ${fmt(j.length, 2)} mm long, under the head, through a casing wall ${fmt(t, 2)} mm thick. Use longer bolts.`);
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
  const notes = [];
  const problems = [];
  const hole = tappedHoles({ ...j, t, reach }, tp, notes, problems);
  // The thread that holds: the bolt past the casing wall, up to the closure's thickness under it
  // (a hollow closure's, or a nozzle's; a solid closure's bolts would meet before its middle).
  const thin = hole?.maxLength != null ? Math.min(hole.wall, hole.sideWall) : Infinity;
  const engagement = Math.min(reach, thin);
  const through = reach > thin;
  const mode = (id, stress, allowable) => {
    const factor = allowable / stress;
    return { id, name: MODES[id], stress, allowable, factor, pressure: j.pressure * factor };
  };
  const modes = [
    mode('boltShear', perBolt / shearArea, SHEAR_YIELD * j.boltSy),
    mode('casingBearing', perBolt / (j.d * t), j.casingFty),
    mode('tearOut', force / (2 * j.bolts * t * tearLength), SHEAR_YIELD * j.casingFty),
    mode('netTension', force / netArea, j.casingFty),
    mode('closureBearing', perBolt / (j.d * engagement), j.closureFty),
  ];
  const governing = modes.reduce((a, b) => (b.factor < a.factor ? b : a));
  if (j.designFactor < 1) notes.push('The design factor is below 1: the joint would yield below its design pressure.');
  else if (j.designFactor < 1.5) notes.push('The design factor is below 1.5. MIT’s Rocket Team asks for 2 or more on every check of a bolted closure.');
  if (j.edge < 1.5 * j.d) {
    notes.push(`The bolts are ${fmt(j.edge / j.d, 2)} bolt diameters from the casing’s end: less than the 1.5 that keeps a hole from tearing out (Shigley)${j.edge < 1.25 * j.d ? ', and less than MIT’s minimum of 1.25' : ''}. Move them farther from the end.`);
  }
  if (spacing < 3 * j.d) notes.push(`The bolts are ${fmt(spacing / j.d, 2)} bolt diameters apart, centre to centre: less than the 3 preferred (AISC 360 J3.3; at least 2⅔).`);
  if (engagement < 1.5 * j.d) {
    const cone = j.end === 'nozzle' && j.thickness == null;
    notes.push(through
      ? `The thread engagement in the ${part} is ${fmt(engagement / j.d, 2)} bolt diameters: the bolts go through the ${part}, which is ${fmt(engagement, 2)} mm thick under them. That is less than the 1.5 MIT’s Rocket Team asks for in tapped aluminum: ${cone ? 'use bolts nearer the throat, where the nozzle is thicker, or smaller bolts' : `use a thicker ${part}, or smaller bolts`}.`
      : `The thread engagement in the ${part} is ${fmt(engagement / j.d, 2)} bolt diameters (${fmt(engagement, 2)} mm of the bolt past the casing wall): less than the 1.5 MIT’s Rocket Team asks for in tapped aluminum. Use longer bolts.`);
  }
  if (j.rows > 1) notes.push('With more than one row, the bolts are taken to share the load equally; tear-out and net tension are checked at one row with the whole load, as MIT’s calculation does.');
  if (!j.threadsInShear) notes.push('The bolt’s shank (not its thread) is taken across the joint between casing and closure: only so if the thread starts inside the closure. Its thread engaged is then less than taken here.');
  if (t < 0.5 * j.d) notes.push('The casing wall is thinner than half a bolt diameter: bearing on the casing tends to govern. A thicker wall, more bolts or a ring inside the casing spreads the load.');
  return {
    area, force, perBolt, t, dt, root: j.root, shearArea, spacing, netArea, tearLength, modes, governing,
    factor: governing.factor, yieldPressure: governing.pressure, reach, engagement, through, hole, problems, ok: governing.factor >= j.designFactor && !problems.length, notes,
  };
}

/**
 * The tapped holes in the closure, and the closure under them (see closureDesign): pushes what
 * keeps the joint from being made onto `problems`, and cautions onto `notes`. Null while the
 * nozzle's shape is not known. `reach`: the bolt past the casing wall.
 */
function tappedHoles(j, tp, notes, problems) {
  if (j.end === 'nozzle' && !j.nozzle) return null;
  const nozzle = j.end === 'nozzle';
  const tapDrill = j.d - j.pitch;
  const past = (tp.chamfer + 1) * j.pitch; // drilled past the full thread
  const drillDepth = j.reach + past;
  const point = DRILL_POINT * tapDrill;
  const depth = drillDepth + point;
  const entered = j.thickness != null;
  const cone = nozzle && !entered; // the nozzle's wall from its cones on Nozzle Design
  const boreAt = (x) => (cone ? nozzleBore(j.nozzle, x) : entered ? j.di - 2 * j.thickness : 0);
  const wallAt = (x) => {
    const b = boreAt(x);
    return b == null ? null : (j.di - Math.min(b, j.di)) / 2;
  };
  const hole = { tap: tp, tapDrill, past, drillDepth, point, depth, wall: null, sideWall: null, bore: null, left: null, maxLength: null, position: null, length: null };
  if (cone) {
    hole.length = nozzleLength(j.nozzle);
    hole.position = j.edge + j.nozzle.exitOut;
    if ([j.edge - j.d / 2, j.edge, j.edge + j.d / 2].some((x) => wallAt(x) == null)) {
      const where = hole.position - j.d / 2 < 0
        ? (j.nozzle.exitOut < 0 ? `the holes are behind the nozzle’s exit, which is ${fmt(-j.nozzle.exitOut, 2)} mm inside the casing’s end` : 'the holes reach past the nozzle’s exit')
        : `the middle of the holes is ${fmt(hole.position, 2)} mm in from the nozzle’s exit, and the nozzle (Nozzle Design) runs ${fmt(hole.length, 2)} mm from its exit to the chamber`;
      problems.push({ id: 'offNozzle', short: 'its bolts miss the nozzle', text: `The bolts miss the nozzle: ${where}. Move the bolts onto the nozzle (the edge distance e), or change how far its exit stands out.` });
      return hole;
    }
  }
  hole.bore = boreAt(j.edge);
  hole.wall = wallAt(j.edge);
  hole.sideWall = cone ? Math.min(wallAt(j.edge - j.d / 2), wallAt(j.edge + j.d / 2)) : hole.wall;
  hole.left = Math.min(hole.wall - depth, hole.sideWall - drillDepth);
  const thin = Math.min(hole.wall, hole.sideWall);
  // The longest bolt that ends inside it. With the seal on the chamber's side of the bolts, one that
  // goes through into the closure's hollow or the nozzle's bore lets no gas past: nothing is said.
  if (nozzle || entered) hole.maxLength = j.t + thin;
  // Radial holes come together toward the middle: N of them around the closure, centre to centre z deep.
  if (j.bolts > 1) {
    const apart = (z) => 2 * (j.di / 2 - z) * Math.sin(Math.PI / j.bolts);
    if (apart(j.reach) < j.d) {
      problems.push({
        id: 'boltsMeet', short: 'its bolts run into each other inside the closure',
        text: `The bolts run into each other inside the closure: ${j.bolts} bolts ${fmt(j.reach, 2)} mm into a closure ${fmt(j.di, 2)} mm across ${apart(j.reach) > 0 ? `come within ${fmt(apart(j.reach), 2)} mm of each other, centre to centre, at their tips (each is ${fmt(j.d, 2)} mm across)` : 'reach past its middle'}. Use fewer bolts, or shorter ones.`,
      });
    } else if (apart(Math.min(drillDepth, thin)) < tapDrill) { // a hole that goes through ends at the hollow
      notes.push(`The drilled holes run into each other near their bottoms: ${j.bolts} holes ${fmt(drillDepth, 2)} mm deep in a closure ${fmt(j.di, 2)} mm across. Fewer bolts, shorter ones or a bottoming tap keeps them apart.`);
    }
  }
  return hole;
}

/**
 * The closure as the page holds it (`cl`: see defaultClosure), with what it takes from the rest of
 * the motor: `casing` (casingResult, with its outerDiameter), the motor's peak chamber pressure
 * `peak` (MPa above the air outside, or null if not worked out), its `throat` (mm, or null) and its
 * `nozzle` ({ entrance, throat, exit, convergence, divergence } from Nozzle Design, or null).
 * Returns { inputs, pressureNote, nozzleNote } for closureDesign, or throws in the site's words.
 */
export function closureInputs(cl, { casing, peak = null, throat = null, nozzle = null }) {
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
  const nozzleNote = cl.end === 'nozzle' && cl.depthFrom !== 'entered' && !nozzle ? 'The nozzle’s shape comes from Nozzle Design once the motor is worked out: until then the holes are not checked against its bore.' : null;
  return {
    pressureNote,
    nozzleNote,
    inputs: {
      end: cl.end, pressure, di: casing.inside, do: casing.outerDiameter, dt: cl.end === 'nozzle' ? throat : null, casingFty: casing.fty,
      bolts: cl.bolts, rows: cl.rows, d: t.d, pitch: t.pitch, root: rootDiameter(t), threadsInShear: cl.threadsInShear !== 'no', boltSy: cl.sy,
      hole: cl.hole, edge: cl.edge, length: cl.length, tap: cl.tap,
      thickness: cl.depthFrom === 'entered' ? (Number.isFinite(cl.thickness) ? cl.thickness : NaN) : null,
      nozzle: cl.end === 'nozzle' && nozzle ? { ...nozzle, exitOut: cl.exitOut } : null,
      closureFty: cl.fty, designFactor: cl.designFactor,
    },
  };
}

function fmt(v, digits) {
  return Number.isFinite(v) ? v.toFixed(digits) : '–';
}
