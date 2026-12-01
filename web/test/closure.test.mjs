// The motor designer's bolted closure (src/motor/closure.js): its thread areas against Shigley's
// tables, the MIT Rocket Team's radial bolt example (boltcalcs.m), a joint worked out by hand, and
// each limit and caution the page gives.
//   node --test test/closure.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOLT_GRADES, IN, MODES, SHEAR_YIELD, THREADS, boltGrade, closureDesign, closureInputs, closureMaterials, defaultClosure, rootDiameter, thread,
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
  end: 'forward', pressure: 1500, di: 5.5, do: 6, casingFty: 40000, bolts: 16, rows: 2, d: 0.25, root: 0.25 - 1.299038 / 20,
  threadsInShear: true, boltSy: 130000, hole: 0.531, edge: 1.25 * 0.25 + 0.3, engagement: 0.375, closureFty: 40000, designFactor: 2,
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
  const cl = { ...defaultClosure(), edge: 8, engagement: 8 };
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
  bad({ engagement: 0 }, /Enter the thread engagement in the closure/);
  bad({ casingFty: NaN }, /Enter the casing’s yield strength/);
  bad({ end: 'nozzle', dt: 5.5 }, /throat is as wide as the casing’s inside/);
  bad({ designFactor: -1 }, /Enter the design factor/);
});

test('cautions: edge distance, spacing, engagement, design factor, rows', () => {
  const notes = (change) => closureDesign({ ...MIT, ...change }).notes.join(' ');
  assert.match(notes({ edge: 0.35, hole: 0.257 }), /1\.40 bolt diameters from the casing’s end: less than the 1\.5/);
  assert.doesNotMatch(notes({ edge: 0.35, hole: 0.257 }), /MIT’s minimum of 1\.25/);
  assert.match(notes({ edge: 0.3, hole: 0.257 }), /and less than MIT’s minimum of 1\.25/);
  assert.match(notes({ bolts: 30, hole: 0.257 }), /bolt diameters apart, centre to centre: less than the 3 preferred \(AISC 360 J3\.3/);
  assert.match(notes({ engagement: 0.3 }), /1\.20 bolt diameters: less than the 1\.5/);
  assert.match(notes({ designFactor: 1.2 }), /below 1\.5/);
  assert.match(notes({ designFactor: 0.9 }), /below 1: the joint would yield/);
  assert.match(notes({}), /more than one row/);
  assert.doesNotMatch(notes({ rows: 1, edge: 0.6, hole: 0.257, engagement: 0.5, bolts: 12 }), /./);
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
