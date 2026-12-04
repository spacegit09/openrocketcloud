// The motor designer's bolted closure (src/motor/closure.js): its thread areas against Shigley's
// tables, the MIT Rocket Team's radial bolt example (boltcalcs.m), a joint worked out by hand, and
// each limit and caution the page gives.
//   node --test test/closure.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOLT_GRADES, DRILL_POINT, IN, MODES, SHEAR_YIELD, THREADS, boltGrade, closureDesign, closureInputs, closureMaterials, defaultClosure, nozzleBore,
  nozzleLength, rootDiameter, thread,
} from '../src/motor/closure.js';
import { MPA_PER_KSI, casingResult, materialProperties, suggestedCasing } from '../src/motor/casing.js';

function near(actual, expected, rel = 1e-12, what = '') {
  const tol = Math.abs(expected) * rel || rel;
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} vs ${expected} (±${tol})`);
}
const mode = (r, id) => r.modes.find((m) => m.id === id);

test('root areas as Shigley’s Tables 8-1 (metric, mm²) and 8-2 (Unified, in²) list them', () => {
  const area = (id) => Math.PI / 4 * rootDiameter(thread(id)) ** 2;
  for (const [id, ar] of [['M5', 12.7], ['M6', 17.9], ['M8', 32.8], ['M10', 52.3], ['M12', 76.3]]) {
    assert.ok(Math.abs(area(id) - ar) <= 0.06, `${id}: ${area(id)} mm² vs ${ar}`);
  }
  for (const [id, ar] of [['10-24', 0.0145], ['10-32', 0.0175], ['1/4-20', 0.0269], ['1/4-28', 0.0326], ['5/16-18', 0.0454], ['3/8-16', 0.0678]]) {
    const inch2 = area(id) / IN ** 2;
    assert.ok(Math.abs(inch2 - ar) <= 0.00006, `${id}: ${inch2} in² vs ${ar}`);
  }
  // Every thread: a root inside the bolt, a clearance hole wider than it.
  for (const t of THREADS) {
    assert.ok(rootDiameter(t) > 0.7 * t.d && rootDiameter(t) < t.d, t.id);
    assert.ok(t.hole > t.d && t.hole < 1.2 * t.d, `${t.id}: hole ${t.hole}`);
  }
});

test('bolt grades: the standards’ minimum strengths, yield below tensile', () => {
  assert.deepEqual([boltGrade('iso-8.8').su, boltGrade('iso-8.8').sy], [800, 640]);
  assert.deepEqual([boltGrade('iso-12.9').su, boltGrade('iso-12.9').sy], [1220, 1100]);
  assert.deepEqual([boltGrade('a2-70').su, boltGrade('a2-70').sy], [700, 450]);
  near(boltGrade('sae-5').sy, 92 * MPA_PER_KSI, 1e-15, 'grade 5 yield');
  near(boltGrade('a574').su, 180 * MPA_PER_KSI, 1e-15, 'A574 tensile');
  for (const g of BOLT_GRADES) assert.ok(g.sy < g.su, g.id);
  // The closure's materials: Nakka's metals, each with a yield strength.
  assert.ok(closureMaterials().every((m) => m.fty > 0));
  assert.ok(!closureMaterials().some((m) => ['pvc40', 'abs', 'paperboard'].includes(m.id)));
});

// MIT's boltcalcs.m: 1500 psi, a 6 in × 5.5 in case, 2 rows of 16 ¼ in bolts, e = 1.25 d, 6061 at
// 40 ksi. Their bearing ("compressive") check is this one, exactly; their net tension takes the
// head's diameter (0.531 in) off the case, as this one does with that as the hole.
const MIT = {
  end: 'forward', pressure: 1500, di: 5.5, do: 6, casingFty: 40000, bolts: 16, rows: 2, d: 0.25, pitch: 1 / 20, root: 0.25 - 1.299038 / 20,
  threadsInShear: true, boltSy: 130000, hole: 0.531, edge: 1.25 * 0.25 + 0.3, length: 0.625, tap: 'plug', thickness: null, closureFty: 40000, designFactor: 2,
};

test('MIT’s radial bolt example: the force, the bearing and net tension factors of safety', () => {
  const r = closureDesign(MIT);
  near(r.force, 1500 * Math.PI * 2.75 ** 2, 1e-15, 'F = P π ri²');
  assert.equal(Math.round(r.force * 10) / 10, 35637.4);
  near(mode(r, 'casingBearing').factor, 40000 / (r.force / (2 * 16 * 0.25 * 0.25)), 1e-14, 'bearing');
  assert.equal(mode(r, 'casingBearing').factor.toFixed(2), '2.24'); // MIT: FoSc 2.24 (2.25 rounded up)
  // MIT: Ac = (ro² − ri²) π − N t dh; FoSt = 40000 / (F / Ac) = 2.685.
  near(mode(r, 'netTension').factor, 40000 / (r.force / ((3 ** 2 - 2.75 ** 2) * Math.PI - 16 * 0.25 * 0.531)), 1e-14, 'net tension');
  assert.equal(mode(r, 'netTension').factor.toFixed(3), '2.685');
});

test('a joint worked out by hand: 8 M5 class 8.8 bolts in a 78.3 × 1.651 mm 6061-T6511 casing', () => {
  const tube = suggestedCasing(75); // Nakka's example tube around a 75 mm chamber
  const casing = { ...casingResult(tube), outerDiameter: tube.outerDiameter };
  const cl = { ...defaultClosure(), edge: 8, length: 8 + 1.651 }; // 8 mm past the casing wall
  const { inputs, pressureNote } = closureInputs(cl, { casing, peak: 5 });
  assert.equal(pressureNote, null);
  const r = closureDesign(inputs);
  // By hand: A = π/4 × 75² = 4417.8647 mm²; F = 5 × A = 22089.32 N; Fb = F/8 = 2761.17 N.
  near(r.area, Math.PI / 4 * 75 ** 2, 1e-12, 'A');
  near(r.force, 22089.3234, 1e-8, 'F');
  near(r.perBolt, 2761.1654, 1e-7, 'Fb');
  const t = 1.651;
  near(r.t, t, 1e-12, 't');
  // dr = 5 − 1.226869 × 0.8 = 4.0185048 mm; As = 12.6828 mm²; τb = 217.71 MPa; 0.577 × 640 = 369.28.
  near(r.shearArea, Math.PI / 4 * 4.0185048 ** 2, 1e-12, 'As');
  near(mode(r, 'boltShear').stress, 2761.1654 / (Math.PI / 4 * 4.0185048 ** 2), 1e-7, 'τb');
  near(mode(r, 'boltShear').allowable, 369.28, 1e-12, '0.577 Sy');
  // σbr = Fb / (d t) = 2761.17 / (5 × 1.651) = 334.48 MPa, against Fty 241.325: n = 0.7215.
  near(mode(r, 'casingBearing').stress, 2761.1654 / (5 * t), 1e-7, 'σbr');
  near(mode(r, 'casingBearing').factor, 241.325 / (2761.1654 / (5 * t)), 1e-7, 'n bearing');
  // τto = F / (2 N t (e − dh/2)) = 22089.32 / (2 × 8 × 1.651 × 5.25) = 159.28 MPa, against 0.577 Fty.
  near(mode(r, 'tearOut').stress, 22089.3235 / (2 * 8 * t * (8 - 5.5 / 2)), 1e-7, 'τto');
  near(mode(r, 'tearOut').allowable, 0.577 * 241.325, 1e-12, '0.577 Fty');
  // σnt = F / (π/4 (78.302² − 75²) − 8 × 5.5 × 1.651): the casing's ring less its holes.
  near(mode(r, 'netTension').stress, 22089.3235 / (Math.PI / 4 * (78.302 ** 2 - 75 ** 2) - 8 * 5.5 * t), 1e-7, 'σnt');
  // σbc = Fb / (d Le) = 2761.17 / 40 = 69.03 MPa, against the 6061-T6 closure's 241.325.
  near(mode(r, 'closureBearing').stress, 2761.1654 / 40, 1e-7, 'σbc');
  near(mode(r, 'closureBearing').allowable, 35 * MPA_PER_KSI, 1e-12, 'closure Fty');
  // The weakest: bearing on the thin casing wall, which yields at 5 MPa × 0.7215.
  assert.equal(r.governing.id, 'casingBearing');
  near(r.factor, mode(r, 'casingBearing').factor, 0, 'n');
  near(r.yieldPressure, 5 * r.factor, 1e-15, 'P yield');
  assert.equal(r.ok, false);
  near(r.spacing, Math.PI * (78.302 + 75) / 2 / 8, 1e-12, 'spacing');
  assert.equal(r.modes.length, Object.keys(MODES).length);
  assert.match(r.notes.join(' '), /thinner than half a bolt diameter/);
});

test('every stress grows with the pressure: twice the pressure, half the safety factors', () => {
  const r1 = closureDesign(MIT);
  const r2 = closureDesign({ ...MIT, pressure: 3000 });
  for (const m of r1.modes) near(mode(r2, m.id).factor, m.factor / 2, 1e-13, m.id);
  near(r2.yieldPressure, r1.yieldPressure, 1e-13, 'the joint yields at the same pressure');
});

test('the nozzle: the bore less the throat; the shank in shear; more bolts, smaller stresses', () => {
  const fwd = closureDesign(MIT);
  const noz = closureDesign({ ...MIT, end: 'nozzle', dt: 2 });
  near(noz.force, 1500 * Math.PI / 4 * (5.5 ** 2 - 2 ** 2), 1e-14, 'F nozzle');
  assert.ok(noz.factor > fwd.factor);
  assert.equal(closureDesign({ ...MIT, end: 'nozzle', dt: 0 }).force, fwd.force, 'no throat: the whole bore');
  const shank = closureDesign({ ...MIT, threadsInShear: false });
  near(shank.shearArea, Math.PI / 4 * 0.25 ** 2, 1e-15, 'shank area');
  near(mode(shank, 'boltShear').factor / mode(fwd, 'boltShear').factor, (0.25 / MIT.root) ** 2, 1e-12, 'shank vs root');
  assert.match(shank.notes.join(' '), /shank \(not its thread\)/);
  near(mode(closureDesign({ ...MIT, rows: 4 }), 'boltShear').stress, mode(fwd, 'boltShear').stress / 2, 1e-14, 'twice the bolts');
  near(SHEAR_YIELD, 0.577, 0, 'Shigley’s shear yield');
});

test('what a joint cannot be, in the site’s words', () => {
  const bad = (change, re) => assert.throws(() => closureDesign({ ...MIT, ...change }), re, JSON.stringify(change));
  bad({ pressure: 0 }, /Enter the design pressure/);
  bad({ pressure: null }, /Enter the design pressure/);
  bad({ di: 6 }, /The casing has no wall/);
  bad({ bolts: 2.5 }, /number of bolts must be a whole number from 1 to 200/);
  bad({ bolts: 0 }, /number of bolts/);
  bad({ rows: 11 }, /number of rows must be a whole number from 1 to 10/);
  bad({ hole: 0.2 }, /hole in the casing is narrower than the bolt/);
  bad({ edge: 0.2 }, /holes reach the casing’s end/);
  bad({ bolts: 40 }, /holes would run into each other: 40 holes of 0\.53 mm/);
  bad({ length: 0 }, /Enter the bolts’ length \(under the head\)/);
  bad({ length: 0.25 }, /The bolts do not reach the closure: 0\.25 mm long, under the head, through a casing wall 0\.25 mm thick/);
  bad({ casingFty: NaN }, /Enter the casing’s yield strength/);
  bad({ end: 'nozzle', dt: 5.5 }, /throat is as wide as the casing’s inside/);
  bad({ designFactor: -1 }, /Enter the design factor/);
  bad({ pitch: 0 }, /Enter the thread’s pitch/);
  bad({ tap: 'spiral' }, /Choose the tap the holes are threaded with/);
  bad({ thickness: -1 }, /Enter the closure’s thickness under the bolts/);
  bad({ thickness: NaN }, /Enter the closure’s thickness under the bolts/);
  bad({ thickness: 3 }, /The closure is more than 2\.75 mm thick under the bolts: more than solid to its middle/);
  bad({ end: 'nozzle', thickness: 0 }, /Enter the nozzle’s thickness under the bolts/);
  bad({ end: 'nozzle', nozzle: { entrance: 5.5, throat: 1, exit: 3, convergence: 35, divergence: 12, exitOut: null } }, /how far the nozzle’s exit stands out/);
});

test('cautions: edge distance, spacing, engagement, design factor, rows', () => {
  const notes = (change) => closureDesign({ ...MIT, ...change }).notes.join(' ');
  assert.match(notes({ edge: 0.35, hole: 0.257 }), /1\.40 bolt diameters from the casing’s end: less than the 1\.5/);
  assert.doesNotMatch(notes({ edge: 0.35, hole: 0.257 }), /MIT’s minimum of 1\.25/);
  assert.match(notes({ edge: 0.3, hole: 0.257 }), /and less than MIT’s minimum of 1\.25/);
  assert.match(notes({ bolts: 30, hole: 0.257 }), /bolt diameters apart, centre to centre: less than the 3 preferred \(AISC 360 J3\.3/);
  assert.match(notes({ length: 0.55 }), /1\.20 bolt diameters \(0\.30 mm of the bolt past the casing wall\): less than the 1\.5 MIT’s Rocket Team asks for in tapped aluminum\. Use longer bolts\./);
  assert.match(notes({ designFactor: 1.2 }), /below 1\.5/);
  assert.match(notes({ designFactor: 0.9 }), /below 1: the joint would yield/);
  assert.match(notes({}), /more than one row/);
  assert.doesNotMatch(notes({ rows: 1, edge: 0.6, hole: 0.257, length: 0.75, bolts: 12 }), /./);
});

test('the page’s closure: pressure from the motor, the casing or one’s own; the throat from the motor', () => {
  const casing = { ...casingResult(suggestedCasing(75)), outerDiameter: suggestedCasing(75).outerDiameter };
  const cl = defaultClosure();
  assert.throws(() => closureInputs(cl, { casing, peak: null }), /peak chamber pressure shows here once the motor is worked out/);
  assert.equal(closureInputs(cl, { casing, peak: 4.2 }).inputs.pressure, 4.2);
  assert.equal(closureInputs({ ...cl, pressureFrom: 'casing' }, { casing }).inputs.pressure, casing.designPressure);
  assert.equal(closureInputs({ ...cl, pressureFrom: 'burst' }, { casing }).inputs.pressure, casing.burstPressure);
  assert.equal(closureInputs({ ...cl, pressureFrom: 'entered', pressure: 7 }, { casing }).inputs.pressure, 7);
  assert.throws(() => closureDesign(closureInputs({ ...cl, pressureFrom: 'entered', pressure: null }, { casing }).inputs), /Enter the design pressure/);
  const noz = closureInputs({ ...cl, end: 'nozzle' }, { casing, peak: 5 });
  assert.match(noz.pressureNote, /taken as closing the whole bore/);
  assert.equal(closureInputs({ ...cl, end: 'nozzle' }, { casing, peak: 5, throat: 20 }).inputs.dt, 20);
  assert.equal(closureInputs(cl, { casing, peak: 5, throat: 20 }).inputs.dt, null, 'the forward closure has no throat');
  assert.throws(() => closureInputs({ ...cl, thread: 'M7' }, { casing, peak: 5 }), /Choose the bolts’ thread/);
  assert.equal(closureInputs({ ...cl, threadsInShear: 'no' }, { casing, peak: 5 }).inputs.threadsInShear, false);
  // The default closure: 6061-T6 (Nakka's table), M5 class 8.8 in 5.5 mm holes.
  assert.deepEqual([cl.fty, cl.sy, cl.hole, thread(cl.thread).d], [materialProperties('6061-t6').fty, 640, 5.5, 5]);
});

// 8 M5 × 11 bolts (pitch 0.8, tap drill 4.2) through a 3 mm wall: 8 mm of thread, in a 75 mm bore.
const JOINT = {
  end: 'forward', pressure: 5, di: 75, do: 81, casingFty: 400, bolts: 8, rows: 1, d: 5, pitch: 0.8, root: 5 - 1.226869 * 0.8,
  threadsInShear: true, boltSy: 640, hole: 5.5, edge: 10, length: 11, tap: 'plug', thickness: null, closureFty: 241.325, designFactor: 2,
};
const POINT = 4.2 * 0.5 / Math.tan(59 * Math.PI / 180); // 1.2617 mm: a 118° drill's point

test('the tapped holes: drilled past the thread by the tap’s chamfer and a pitch, then the drill’s point', () => {
  near(DRILL_POINT, 0.30044, 1e-4, '118° point / diameter');
  near(closureDesign(JOINT).engagement, 8, 1e-15, 'Le = L − t');
  const plug = closureDesign(JOINT).hole;
  near(plug.tapDrill, 4.2, 1e-12, 'tap drill d − p');
  near(plug.past, 6 * 0.8, 1e-12, 'plug: 5 threads of chamfer and one pitch');
  near(plug.drillDepth, 12.8, 1e-12, 'Ld');
  near(plug.depth, 12.8 + POINT, 1e-12, 'H');
  near(plug.wall, 37.5, 1e-12, 'a solid closure: to its middle');
  const bottoming = closureDesign({ ...JOINT, tap: 'bottoming' }).hole;
  near(bottoming.drillDepth, 8 + 2.5 * 0.8, 1e-12, 'bottoming: 1½ threads and one pitch');
  const r = closureDesign(JOINT);
  assert.deepEqual(r.problems, []);
  assert.equal(r.notes.join(' '), '', 'a solid closure 75 mm across: nothing to say');
});

test('a hollow or cup-shaped forward closure: its thread no more than its thickness', () => {
  // The O-ring is on the chamber's side of the bolts: a hole or a bolt that goes through into the
  // hollow lets no gas past, and is no problem. Past the closure, a bolt holds nothing.
  // 12.5 mm thick, under holes 14.06 deep: drilled and tapped through; the bolts, 8 mm in, end inside.
  let r = closureDesign({ ...JOINT, thickness: 12.5 });
  near(r.hole.wall, 12.5, 1e-12, 'tc');
  near(r.hole.left, 12.5 - 12.8 - POINT, 1e-12, 'm: below 0, through');
  near(r.hole.maxLength, 3 + 12.5, 1e-12, 'the longest bolt that ends inside it');
  assert.deepEqual([r.reach, r.engagement, r.through], [8, 8, false]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.notes.join(' '), '', 'nothing to say: no leak, no thin metal under the holes');
  // 4.5 mm thick: the bolts go through it, into the hollow, and only 4.5 mm of thread holds.
  r = closureDesign({ ...JOINT, thickness: 4.5 });
  assert.deepEqual([r.reach, r.engagement, r.through], [8, 4.5, true]);
  assert.deepEqual(r.problems, []);
  near(r.modes.find((m) => m.id === 'closureBearing').stress, r.perBolt / (5 * 4.5), 1e-12, 'bearing over the 4.5 mm that holds');
  assert.equal(r.notes.join(' '), 'The thread engagement in the closure is 0.90 bolt diameters: the bolts go through the closure, which is 4.50 mm thick under them. That is less than the 1.5 MIT’s Rocket Team asks for in tapped aluminum: use a thicker closure, or smaller bolts.');
  // A longer bolt, past the closure, holds no more.
  const at = (x) => closureDesign({ ...JOINT, ...x }).modes.find((m) => m.id === 'closureBearing').factor;
  near(at({ thickness: 7.5, length: 20 }), at({ thickness: 7.5, length: 10.5 }), 1e-12, 'L 20 as L 10.5');
  near(at({ thickness: 7.5, length: 20 }), at({ length: 10.5 }), 1e-12, 'as a solid closure’s 7.5 mm of thread');
  assert.ok(at({ thickness: 7.5, length: 9 }) < at({ thickness: 7.5, length: 10.5 }), 'shorter: less thread');
  assert.equal(closureDesign({ ...JOINT, thickness: 7.5, length: 20 }).notes.join(' '), '', '1.5 diameters: enough');
});

// A nozzle as Nozzle Design draws it: 75 mm entrance, 20 mm throat, 50 mm exit, 35° in, 12° out.
const NOZZLE = { entrance: 75, throat: 20, exit: 50, convergence: 35, divergence: 12, exitOut: 0 };
const tan12 = Math.tan(12 * Math.PI / 180);

test('the nozzle’s bore along it, from its exit to the chamber', () => {
  const ldiv = 15 / tan12;
  const lconv = 27.5 / Math.tan(35 * Math.PI / 180);
  near(nozzleLength(NOZZLE), ldiv + lconv, 1e-12, 'length');
  near(nozzleBore(NOZZLE, 0), 50, 1e-12, 'the exit');
  near(nozzleBore(NOZZLE, 8), 50 - 16 * tan12, 1e-12, 'in the divergent cone');
  near(nozzleBore(NOZZLE, ldiv), 20, 1e-12, 'the throat');
  near(nozzleBore(NOZZLE, ldiv + 10), 20 + 20 * Math.tan(35 * Math.PI / 180), 1e-12, 'in the convergent cone');
  near(nozzleBore(NOZZLE, ldiv + lconv), 75, 1e-12, 'the entrance');
  assert.equal(nozzleBore(NOZZLE, ldiv + lconv + 0.1), null, 'the chamber');
  assert.equal(nozzleBore(NOZZLE, -0.1), null, 'behind the exit');
  near(nozzleBore({ ...NOZZLE, exitOut: 5 }, 3), 50 - 16 * tan12, 1e-12, 'its exit 5 mm out: 8 mm from it');
});

test('a nozzle’s wall under the bolts: thinnest at the holes’ side toward the exit', () => {
  const noz = { ...JOINT, end: 'nozzle', dt: 20, edge: 8, nozzle: NOZZLE };
  let r = closureDesign(noz);
  near(r.hole.bore, 50 - 16 * tan12, 1e-12, 'bore at the bolts');
  near(r.hole.wall, (75 - 50 + 16 * tan12) / 2, 1e-12, 'h at the middle');
  near(r.hole.sideWall, (75 - 50 + 11 * tan12) / 2, 1e-12, 'h at the side toward the exit');
  near(r.hole.left, Math.min(r.hole.wall - 12.8 - POINT, r.hole.sideWall - 12.8), 1e-12, 'm');
  near(r.hole.maxLength, 3 + r.hole.sideWall, 1e-12, 'the longest bolt that ends inside it');
  assert.ok(r.hole.left > 0 && r.hole.left < 1, `left ${r.hole.left}`);
  assert.equal(r.notes.join(' '), '', 'a thin floor under the holes: nothing to say');
  // 10 mm of thread: the holes go through into the bore (tapped through); the bolts end inside.
  r = closureDesign({ ...noz, length: 13 });
  assert.ok(r.hole.left < 0);
  assert.deepEqual([r.engagement, r.through, r.problems, r.notes], [10, false, [], []]);
  // 15 mm: each bolt goes 1.33 mm into the nozzle's bore. Nothing said (the O-ring is on the
  // chamber's side of the bolts); only the nozzle's 13.67 mm of thread holds.
  // nozzle's 13.67 mm holds.
  r = closureDesign({ ...noz, length: 18 });
  assert.deepEqual(r.problems, []);
  assert.equal(r.through, true);
  near(r.engagement, r.hole.sideWall, 1e-12, 'Le: the nozzle’s thinnest under the hole');
  assert.equal(r.notes.join(' '), '');
  near(r.hole.maxLength, 16.66906, 1e-5, 'Lmax');
  near(r.modes.find((m) => m.id === 'closureBearing').stress, r.perBolt / (5 * r.hole.sideWall), 1e-12, 'bearing over the nozzle’s wall');
  // Off the nozzle: behind its exit, or past its entrance.
  r = closureDesign({ ...noz, nozzle: { ...NOZZLE, exitOut: -10 } });
  assert.deepEqual(r.problems.map((p) => p.id), ['offNozzle']);
  assert.match(r.problems[0].text, /the holes are behind the nozzle’s exit, which is 10\.00 mm inside the casing’s end/);
  assert.equal(r.engagement, 8, 'not known: the bolt past the casing wall');
  r = closureDesign({ ...noz, edge: 115 });
  assert.match(r.problems[0].text, /the middle of the holes is 115\.00 mm in from the nozzle’s exit, and the nozzle \(Nozzle Design\) runs 109\.84 mm from its exit to the chamber/);
  assert.equal(r.ok, false);
  // A nozzle in a housing, 6 mm thick as entered: the 8 mm the bolts reach goes through it; its
  // cones are not looked at (not even with its exit inside the casing).
  r = closureDesign({ ...noz, thickness: 6, nozzle: { ...NOZZLE, exitOut: -10 } });
  assert.deepEqual(r.problems, []);
  assert.deepEqual([r.engagement, r.through], [6, true]);
  near(r.hole.wall, 6, 0, 'as entered');
  assert.doesNotMatch(r.notes.join(' '), /bore/);
  assert.match(r.notes.join(' '), /The thread engagement in the nozzle is 1\.20 bolt diameters: the bolts go through the nozzle, which is 6\.00 mm thick under them\. That is less than the 1\.5 MIT’s Rocket Team asks for in tapped aluminum: use a thicker nozzle, or smaller bolts\./);
  // Not known yet: no check of the holes.
  r = closureDesign({ ...noz, nozzle: null });
  assert.equal(r.hole, null);
  assert.deepEqual(r.problems, []);
});

test('radial holes come together toward the middle of a small closure', () => {
  // 12 M5 bolts in a 30 mm bore: 8 mm in, their tips 3.62 mm apart, centre to centre.
  const small = { ...JOINT, di: 30, do: 33, bolts: 12, edge: 8, length: 9.5 }; // 8 mm past a 1.5 mm wall
  let r = closureDesign(small);
  assert.deepEqual(r.problems.map((p) => p.id), ['boltsMeet']);
  assert.match(r.problems[0].text, /12 bolts 8\.00 mm into a closure 30\.00 mm across come within 3\.62 mm of each other/);
  // 5 mm in, the bolts clear; their drilled holes, 9.8 deep, do not.
  r = closureDesign({ ...small, length: 6.5 });
  assert.deepEqual(r.problems, []);
  assert.match(r.notes.join(' '), /drilled holes run into each other near their bottoms: 12 holes 9\.80 mm deep/);
  // Two bolts opposite each other, past the middle.
  assert.match(closureDesign({ ...small, bolts: 2, length: 17.5 }).problems[0].text, /reach past its middle/);
});

test('the page’s closure: the bolts’ length, the tap, the closure’s thickness and the nozzle’s shape', () => {
  const casing = { ...casingResult(suggestedCasing(75)), outerDiameter: suggestedCasing(75).outerDiameter };
  const cl = defaultClosure();
  assert.deepEqual([cl.length, cl.tap, cl.depthFrom, cl.thickness, cl.exitOut], [10, 'plug', 'shape', null, 0]);
  near(closureDesign(closureInputs(cl, { casing, peak: 5 }).inputs).engagement, 10 - 1.651, 1e-12, 'M5 × 10 through Nakka’s 1.651 mm wall');
  assert.equal(closureInputs(cl, { casing, peak: 5 }).inputs.thickness, null, 'solid');
  assert.equal(closureInputs({ ...cl, depthFrom: 'entered', thickness: 12 }, { casing, peak: 5 }).inputs.thickness, 12);
  assert.throws(() => closureDesign(closureInputs({ ...cl, depthFrom: 'entered', thickness: null }, { casing, peak: 5 }).inputs), /Enter the closure’s thickness under the bolts/);
  assert.equal(closureInputs({ ...cl, end: 'nozzle', depthFrom: 'entered', thickness: 8 }, { casing, peak: 5 }).nozzleNote, null, 'a housing’s thickness needs no Nozzle Design');
  const fwd = closureInputs(cl, { casing, peak: 5, nozzle: NOZZLE });
  assert.equal(fwd.inputs.nozzle, null, 'the forward closure has no nozzle');
  assert.equal(fwd.nozzleNote, null);
  assert.equal(fwd.inputs.pitch, 0.8);
  const noz = closureInputs({ ...cl, end: 'nozzle', exitOut: 3 }, { casing, peak: 5, throat: 20, nozzle: { ...NOZZLE, exitOut: undefined } });
  assert.deepEqual(noz.inputs.nozzle, { ...NOZZLE, exitOut: 3 });
  const unknown = closureInputs({ ...cl, end: 'nozzle' }, { casing, peak: 5 });
  assert.match(unknown.nozzleNote, /nozzle’s shape comes from Nozzle Design once the motor is worked out/);
  assert.equal(closureDesign(unknown.inputs).hole, null);
});
