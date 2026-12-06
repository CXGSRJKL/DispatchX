import test from 'node:test';
import assert from 'node:assert/strict';

import { loadProfile } from './helpers.mjs';
import { DEFECT_CATALOG } from '../data/defects.js';
import {
  rollPostFlightDefects, withMaintenance, attemptFix, deferDefect, signMaintenanceRelease,
  evaluateAircraft, MX_STATUS
} from '../engine/maintenance.js';
import {
  runMaintenanceControl, advanceMaintenance, findReplacementTail, DEFAULT_MX_POLICY
} from '../engine/maintenance-control.js';
import { createInitialFleetState } from '../engine/career.js';

const profile = loadProfile('cathay-a321neo');
const D1 = '2026-12-06';

const seq = (...values) => { let i = 0; return () => (i < values.length ? values[i++] : 0.5); };
const fresh = () => withMaintenance(createInitialFleetState(profile)[0]);

function withDefect(code, ac = fresh()) {
  const idx = DEFECT_CATALOG.findIndex((d) => d.code === code);
  const total = DEFECT_CATALOG.reduce((s, d) => s + d.weight, 0);
  const before = DEFECT_CATALOG.slice(0, idx).reduce((s, d) => s + d.weight, 0);
  const pick = (before + DEFECT_CATALOG[idx].weight / 2) / total;
  const { aircraft, raised } = rollPostFlightDefects(ac, { rng: seq(0.0, pick), dateStr: D1, legId: 'L1', frequency: 'normal' });
  assert.equal(raised[0]?.code, code);
  return aircraft;
}

test('Maintenance Control: MEL defect fixed on the first attempt', () => {
  const ac = withDefect('78-30-01');
  const result = runMaintenanceControl(ac, { rng: seq(0, 0), dateStr: D1 });
  assert.equal(result.aircraft.defects.length, 0);
  assert.equal(result.aircraft.watch[0].code, '78-30-01');
  assert.equal(evaluateAircraft(result.aircraft, D1).status, MX_STATUS.SERVICEABLE);
  const info = result.messages.find((m) => m.kind === 'rectified');
  assert.ok(info);
  assert.equal(info.severity, 'INFO');
  assert.match(info.body, /AFTER 1 ATTEMPT/);
});

test('Maintenance Control: MEL defect fixed on the second attempt', () => {
  const ac = withDefect('78-30-01');
  const result = runMaintenanceControl(ac, { rng: seq(0, 0.99, 0, 0), dateStr: D1 });
  assert.equal(result.aircraft.defects.length, 0);
  const info = result.messages.find((m) => m.kind === 'rectified');
  assert.match(info.body, /AFTER 2 ATTEMPTS/);
  assert.equal(result.aircraft.techLog.some((l) => /could not be rectified/.test(l.text)), true);
});

test('Maintenance Control: failed MEL is deferred and the release is signed automatically', () => {
  const ac = withDefect('78-30-01');
  const result = runMaintenanceControl(ac, { rng: seq(0, 0.99, 0, 0.99), dateStr: D1 });
  const ev = evaluateAircraft(result.aircraft, D1);
  assert.equal(result.aircraft.defects.length, 1, 'still on the tech log, but deferred');
  assert.equal(result.aircraft.defects[0].status, 'DEFERRED');
  assert.equal(result.aircraft.defects[0].dueDate, '2026-12-16');
  assert.equal(ev.status, MX_STATUS.RELEASED);
  assert.equal(ev.dispatchable, true);
  assert.equal(result.aircraft.mxRelease.signedBy, 'Maintenance Control');

  const advisory = result.messages.find((m) => m.kind === 'deferred');
  assert.ok(advisory);
  assert.equal(advisory.severity, 'ADVISORY');
  assert.match(advisory.body, /CAT C/);
  assert.match(advisory.body, /2026-12-16/);
  assert.match(advisory.body, /RESTRICTIONS/);
});

test('Maintenance Control: a no-go defect that cannot be fixed grounds the tail AOG with a return date', () => {
  const ac = withDefect('29-11-01');
  const result = runMaintenanceControl(ac, { rng: seq(0, 0.99, 0, 0.99, 0, 0.99, 0), dateStr: D1 });
  assert.equal(result.aircraft.aogUntilDate, '2026-12-07');
  const ev = evaluateAircraft(result.aircraft, D1);
  assert.equal(ev.status, MX_STATUS.AOG);
  assert.equal(ev.dispatchable, false);
  assert.match(ev.blockers[0].reason, /awaiting parts until 2026-12-07/);
  const critical = result.messages.find((m) => m.kind === 'aog');
  assert.ok(critical);
  assert.equal(critical.severity, 'CRITICAL');
  assert.match(critical.body, /2026-12-07/);
  assert.match(critical.body, /REPLACEMENT TAIL/);
});

test('Maintenance Control: AOG expiry returns the tail to service and puts the item on watch', () => {
  const ac = withDefect('29-11-01');
  const grounded = runMaintenanceControl(ac, { rng: seq(0, 0.99, 0, 0.99, 0, 0.99, 0), dateStr: D1 }).aircraft;
  const advanced = advanceMaintenance([grounded], '2026-12-07', { rng: seq() });
  const fixed = advanced.fleetState[0];
  assert.equal(fixed.aogUntilDate, null);
  assert.equal(fixed.defects.length, 0);
  assert.equal(fixed.watch[0].code, '29-11-01');
  assert.equal(evaluateAircraft(fixed, '2026-12-07').status, MX_STATUS.SERVICEABLE);
  assert.ok(advanced.messages.some((m) => m.kind === 'aog-cleared' && /RETURNED TO SERVICE/.test(m.title)));
});

test('Maintenance Control: an expired MEL is worked automatically, and a failure grounds the tail', () => {
  const ac = withDefect('78-30-01');
  const deferred = deferDefect(ac, ac.defects[0].id, D1).aircraft;
  const ok = advanceMaintenance([deferred], '2026-12-16', { rng: seq(0, 0) });
  assert.equal(ok.fleetState[0].defects.length, 0);
  assert.ok(ok.messages.some((m) => m.kind === 'mel-rectified'));

  const failed = advanceMaintenance([deferred], '2026-12-16', { rng: seq(0, 0.99, 0, 0.99, 0) });
  assert.equal(failed.fleetState[0].aogUntilDate, '2026-12-17');
  assert.equal(evaluateAircraft(failed.fleetState[0], '2026-12-16').status, MX_STATUS.AOG);
  assert.ok(failed.messages.some((m) => m.kind === 'mel-aog' && m.severity === 'CRITICAL'));
});

test('Maintenance Control: replacement-tail search is at the same station, prefers the same variant and skips AOG', () => {
  const fleet = createInitialFleetState(profile);
  const first = fleet[0];
  const otherVariant = first.variant === '32Q' ? '32P' : '32Q';
  const grounded = withDefect('29-11-01', withMaintenance(first));
  const pool = fleet.map((ac, i) => {
    if (ac.reg === first.reg) return grounded;
    if (i === 1) return { ...ac, variant: otherVariant };
    if (i === 2) return { ...ac, variant: first.variant };
    return ac;
  });
  const replacement = findReplacementTail(pool, first.reg, {
    station: first.currentStation,
    dateStr: D1,
    variantPreference: first.variant
  });
  assert.ok(replacement);
  assert.notEqual(replacement.reg, first.reg);
  assert.equal(replacement.variant, first.variant, 'same variant preferred');
  assert.equal(evaluateAircraft(replacement, D1).dispatchable, true);
  assert.equal(findReplacementTail(pool, first.reg, { station: 'XXX', dateStr: D1 }), null);
  assert.equal(DEFAULT_MX_POLICY.melAttempts, 2);
});

test('Maintenance Control: repeat defects raise a warning and engineering messages are de-duplicable', () => {
  const ac = withDefect('78-30-01');
  const repeat = { ...ac, defects: ac.defects.map((d) => ({ ...d, repeat: true, recurrences: 1 })) };
  const result = runMaintenanceControl(repeat, { rng: seq(0, 0), dateStr: D1 });
  const warning = result.messages.find((m) => m.kind === 'repeat');
  assert.ok(warning);
  assert.equal(warning.severity, 'WARNING');
  assert.match(warning.body, /RECURRED/);
  assert.ok(result.messages.some((m) => m.kind === 'rectified'));
});

test('Maintenance Control: an expired MEL warning is produced inside the two-day window', () => {
  const ac = withDefect('78-30-01');
  const deferred = deferDefect(ac, ac.defects[0].id, D1).aircraft;
  const advanced = advanceMaintenance([deferred], '2026-12-14', { rng: seq() });
  assert.ok(advanced.messages.some((m) => m.kind === 'mel-expiring' && m.severity === 'WARNING'));
});

test('Maintenance Control: manual primitives still behave exactly as before', () => {
  const ac = withDefect('78-30-01');
  const id = ac.defects[0].id;
  assert.equal(attemptFix(ac, id, { rng: seq(0, 0), dateStr: D1 }).outcome, 'FIXED');
  const deferred = deferDefect(ac, id, D1).aircraft;
  assert.equal(signMaintenanceRelease(deferred, { signedBy: 'Line Maintenance', dateStr: D1 }).aircraft.mxRelease.signedBy, 'Line Maintenance');
});
