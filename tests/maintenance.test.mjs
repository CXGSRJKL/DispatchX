import test from 'node:test';
import assert from 'node:assert/strict';

import { loadProfile } from './helpers.mjs';
import { DEFECT_CATALOG, getDefectDefinition } from '../data/defects.js';
import {
  MEL_CATEGORY_DAYS, MX_STATUS, DEFECT_FREQUENCIES, rollPostFlightDefects, attemptFix, deferDefect,
  evaluateAircraft, signMaintenanceRelease, withMaintenance
} from '../engine/maintenance.js';
import { createInitialFleetState, createDefaultCareerState, recordCompletedFlight, importCareerJson } from '../engine/career.js';
import { estimateSectorDemand } from '../engine/demand-model.js';
import { buildDispatchRelease } from '../engine/loadsheet.js';
import { buildSimBriefUrl, formatMcduBriefing } from '../engine/simbrief.js';

const profile = loadProfile('cathay-a321neo');
const D1 = '2026-12-06';

/** rng that returns the given values in order, then 0.5 */
const seq = (...values) => { let i = 0; return () => (i < values.length ? values[i++] : 0.5); };
const fresh = () => withMaintenance(createInitialFleetState(profile)[0]);

/** Put a specific catalogue defect on the tail via the normal post-flight roll. */
function withDefect(code, ac = fresh()) {
  const idx = DEFECT_CATALOG.findIndex((d) => d.code === code);
  const total = DEFECT_CATALOG.reduce((s, d) => s + d.weight, 0);
  const before = DEFECT_CATALOG.slice(0, idx).reduce((s, d) => s + d.weight, 0);
  const pick = (before + DEFECT_CATALOG[idx].weight / 2) / total;
  const { aircraft, raised } = rollPostFlightDefects(ac, { rng: seq(0.0, pick), dateStr: D1, legId: 'L1', frequency: 'normal' });
  assert.equal(raised[0]?.code, code);
  return aircraft;
}

test('Defect catalogue is internally consistent', () => {
  const codes = new Set();
  for (const d of DEFECT_CATALOG) {
    assert.ok(!codes.has(d.code), `duplicate code ${d.code}`);
    codes.add(d.code);
    assert.ok(['MEL', 'NO_GO'].includes(d.kind));
    if (d.kind === 'MEL') assert.ok(MEL_CATEGORY_DAYS[d.category], `${d.code} needs a MEL category`);
    else assert.equal(d.category, null);
    // Weight 0 is allowed only for trigger-raised flight-data inspections (ATA 05), never rolled at random.
    assert.ok((d.weight > 0 || (d.weight === 0 && d.ata === '05')) && d.fixSuccess > 0 && d.fixSuccess < 1 && d.recurrence >= 0 && d.recurrence < 1);
    assert.ok(d.fixMinutes[0] > 0 && d.fixMinutes[1] >= d.fixMinutes[0]);
  }
  assert.ok(DEFECT_CATALOG.some((d) => d.kind === 'NO_GO'));
  assert.equal(getDefectDefinition('78-30-01').title, 'No.1 (left) thrust reverser inoperative');
  assert.ok(DEFECT_CATALOG.some((d) => d.code === '78-30-02' && /right/.test(d.title)));
});

test('Post-flight roll: respects frequency, never duplicates a defect, resets technical delay', () => {
  const ac = { ...fresh(), techDelayMin: 45 };
  const off = rollPostFlightDefects(ac, { rng: () => 0, dateStr: D1, frequency: 'off' });
  assert.equal(off.raised.length, 0);
  assert.equal(off.aircraft.techDelayMin, 0, 'engineering delay is absorbed by the flight');

  const miss = rollPostFlightDefects(ac, { rng: () => DEFECT_FREQUENCIES.normal + 0.01, dateStr: D1, frequency: 'normal' });
  assert.equal(miss.raised.length, 0);
  const hit = rollPostFlightDefects(ac, { rng: seq(0.01, 0.0), dateStr: D1, legId: 'L1', frequency: 'normal' });
  assert.equal(hit.raised.length, 1);
  assert.equal(hit.aircraft.defects[0].status, 'OPEN');
  assert.equal(hit.aircraft.defects[0].id, `${ac.reg}-001`);
  assert.match(hit.aircraft.techLog[0].text, /Defect reported/);

  // A second defect on the same tail is never the same one
  const again = rollPostFlightDefects(hit.aircraft, { rng: seq(0.01, 0.0), dateStr: D1, frequency: 'normal' });
  assert.notEqual(again.raised[0].code, hit.raised[0].code);

  // Reversers do not exist on turboprops
  const tp = rollPostFlightDefects({ ...fresh(), fleet: 'AT76' }, { rng: seq(0.01, 0.0), dateStr: D1, frequency: 'normal', fleetCode: 'AT76' });
  assert.ok(!tp.raised[0].code.startsWith('78-30'));
});

test('Lifecycle: open defect needs action, deferral sets the MEL due date, release is required, expiry grounds the aircraft', () => {
  let ac = withDefect('78-30-01');
  let ev = evaluateAircraft(ac, D1);
  assert.equal(ev.status, MX_STATUS.ACTION_REQUIRED);
  assert.equal(ev.dispatchable, false);

  ac = deferDefect(ac, ac.defects[0].id, D1).aircraft;
  assert.equal(ac.defects[0].dueDate, '2026-12-16', 'category C gives 10 days');
  ev = evaluateAircraft(ac, D1);
  assert.equal(ev.status, MX_STATUS.RELEASE_REQUIRED);
  assert.equal(ev.dispatchable, false);
  assert.equal(ev.effects.landingDistFactor, 1.15);
  assert.equal(ev.effects.mlwPenaltyKg, 1500);

  assert.throws(() => signMaintenanceRelease(withDefect('78-30-01'), { signedBy: 'X', dateStr: D1 }), /resolve every open defect/);
  ac = signMaintenanceRelease(ac, { signedBy: 'R. CHAN\u0007', dateStr: D1 }).aircraft;
  ev = evaluateAircraft(ac, '2026-12-16');
  assert.equal(ev.status, MX_STATUS.RELEASED);
  assert.equal(ev.dispatchable, true);
  assert.equal(ev.release.signedBy, 'R. CHAN');
  assert.equal(ev.deferred[0].daysLeft, 0);

  ev = evaluateAircraft(ac, '2026-12-17');
  assert.equal(ev.status, MX_STATUS.AOG, 'repair interval expired');
  assert.match(ev.blockers[0].reason, /interval expired/);
});

test('No-go defects cannot be deferred and ground the aircraft; a new defect invalidates the signed release', () => {
  const nogo = withDefect('29-11-01');
  assert.equal(evaluateAircraft(nogo, D1).status, MX_STATUS.AOG);
  assert.throws(() => deferDefect(nogo, nogo.defects[0].id, D1), /must be rectified before dispatch/);

  let ac = withDefect('21-51-01');
  ac = signMaintenanceRelease(deferDefect(ac, ac.defects[0].id, D1).aircraft, { signedBy: 'Eng', dateStr: D1 }).aircraft;
  assert.equal(evaluateAircraft(ac, D1).status, MX_STATUS.RELEASED);
  const second = rollPostFlightDefects(ac, { rng: seq(0.0, 0.0), dateStr: D1, frequency: 'normal' });
  const ev = evaluateAircraft(deferDefect(second.aircraft, second.raised[0].id, D1).aircraft, D1);
  assert.equal(ev.status, MX_STATUS.RELEASE_REQUIRED, 'the earlier signature no longer covers the deferred set');
});

test('Engineer fix: takes time, can fail, gets likelier to work with each attempt', () => {
  let ac = withDefect('78-30-01'); // fixSuccess 0.55
  const id = ac.defects[0].id;
  const fail = attemptFix(ac, id, { rng: seq(0.5, 0.99), dateStr: D1 });
  assert.equal(fail.outcome, 'NOT_FIXED');
  assert.equal(fail.delayMin, 80, '45 + 0.5 * 65 rounded to 5 minutes');
  assert.equal(fail.aircraft.defects[0].attempts, 1);
  assert.equal(fail.aircraft.techDelayMin, 80);
  assert.equal(evaluateAircraft(fail.aircraft, D1).techDelayMin, 80);

  // 0.60 fails on the first attempt (needs < 0.55) but succeeds on the second (needs < 0.70)
  assert.equal(attemptFix(ac, id, { rng: seq(0.5, 0.6), dateStr: D1 }).outcome, 'NOT_FIXED');
  assert.equal(attemptFix(fail.aircraft, id, { rng: seq(0.5, 0.6), dateStr: D1 }).outcome, 'FIXED');

  const ok = attemptFix(ac, id, { rng: seq(0, 0), dateStr: D1 });
  assert.equal(ok.outcome, 'FIXED');
  assert.equal(ok.delayMin, 45);
  assert.equal(ok.aircraft.defects.length, 0);
  assert.equal(ok.aircraft.watch[0].code, '78-30-01');
  assert.equal(evaluateAircraft(ok.aircraft, D1).status, MX_STATUS.SERVICEABLE);
  assert.throws(() => attemptFix(ac, 'nope', { dateStr: D1 }), /not found/);
});

test('A fixed defect can reappear on the next flight, flagged as a repeat, and repeats are harder to cure', () => {
  let ac = withDefect('49-10-01'); // APU, recurrence 0.35
  const fixed = attemptFix(ac, ac.defects[0].id, { rng: seq(0, 0), dateStr: D1 }).aircraft;

  const quiet = rollPostFlightDefects(fixed, { rng: seq(0.99), dateStr: D1, frequency: 'off' });
  assert.equal(quiet.raised.length, 0);
  assert.equal(quiet.aircraft.watch.length, 0, 'watch ends after one flight');

  const back = rollPostFlightDefects(fixed, { rng: seq(0.1), dateStr: '2026-12-07', legId: 'L2', frequency: 'off' });
  assert.equal(back.raised.length, 1);
  assert.equal(back.raised[0].code, '49-10-01');
  assert.equal(back.raised[0].repeat, true);
  assert.equal(back.raised[0].recurrences, 1);
  assert.match(back.aircraft.techLog[0].text, /REPEAT DEFECT/);

  // The second cure is harder (0.5 - 0.1) and the next recurrence likelier (0.35 + 0.1)
  const second = attemptFix(back.aircraft, back.raised[0].id, { rng: seq(0, 0.45), dateStr: '2026-12-07' });
  assert.equal(second.outcome, 'NOT_FIXED');
  const third = attemptFix(back.aircraft, back.raised[0].id, { rng: seq(0, 0.35), dateStr: '2026-12-07' });
  assert.equal(third.outcome, 'FIXED');
  assert.ok(Math.abs(third.aircraft.watch[0].chance - 0.45) < 1e-9);
});

function releaseFor(ac, maintenance = null) {
  const rot = profile.rotations.find((r) => r.dest === 'SIN') || profile.rotations[0];
  const demand = estimateSectorDemand({ profile, rotation: rot, direction: 'outbound', dateStr: D1, aircraftVariant: ac.variant });
  const leg = {
    legId: 'T', fltNumDigits: rot.outFlt, orig: 'HKG', dest: rot.dest, dateStr: D1, arrDateStr: D1,
    stdLocal: rot.depHubLocal, staLocal: '14:00', blockMin: rot.outBlockMin
  };
  return buildDispatchRelease({ profile, leg, aircraft: ac, demand, extraFuelKg: 0, maintenance });
}

test('Deferred defects change the dispatch release: fuel, landing weight, cruise level, usable fuel and restrictions', () => {
  const base = fresh();
  const clean = releaseFor(base, evaluateAircraft(base, D1));
  assert.equal(clean.maintenance.status, 'SERVICEABLE');
  assert.equal(clean.maintenance.restrictions.length, 0);

  const defer = (code) => {
    let ac = withDefect(code);
    ac = deferDefect(ac, ac.defects[0].id, D1).aircraft;
    return signMaintenanceRelease(ac, { signedBy: 'Eng', dateStr: D1 }).aircraft;
  };

  const rev = defer('78-30-01');
  const r1 = releaseFor(rev, evaluateAircraft(rev, D1));
  assert.equal(r1.weights.mlwKg, clean.weights.mlwKg - 1500);
  assert.equal(r1.maintenance.landingDistFactor, 1.15);
  assert.equal(r1.maintenance.status, 'RELEASED');
  assert.match(r1.maintenance.restrictions[0], /landing distance by 15%/);

  const pack = defer('21-51-01');
  const r2 = releaseFor(pack, evaluateAircraft(pack, D1));
  assert.ok(r2.cruise.fl <= 310 && r2.cruise.fl >= 290, `cruise ${r2.cruise.fl}`);
  assert.equal(r2.cruise.fl % 20 === 10 || r2.cruise.fl % 20 === 0, true);
  assert.ok(r2.fuel.mxPenaltyKg > 0);
  assert.equal(r2.fuel.tripFuelKg, clean.fuel.tripFuelKg + r2.fuel.mxPenaltyKg);

  const pump = defer('28-22-01');
  const r3 = releaseFor(pump, evaluateAircraft(pump, D1));
  assert.equal(r3.fuel.maxFuelKg, clean.fuel.maxFuelKg - 2500);
  assert.ok(r3.fuel.blockFuelKg <= r3.fuel.maxFuelKg);

  // The restriction appears in the SimBrief remarks and the MCDU brief
  assert.match(decodeURIComponent(buildSimBriefUrl(r1, {})), /MEL\+NO\.1\+\(LEFT\)\+THRUST\+REVERSER\+INOPERATIVE/);
  assert.match(formatMcduBriefing(r1), /MEL RESTRICTION: No\.1 reverser inop/);
  assert.doesNotMatch(formatMcduBriefing(clean), /MEL/);
});

test('Career: flights roll the tech log once, defects are logged, old saves are upgraded', () => {
  let state = createDefaultCareerState(D1, profile);
  state = { ...state, pilot: { ...state.pilot, defectFrequency: 'frequent' } };
  const reg = state.fleetState[0].reg;
  const pirep = { legId: 'LEG1', dateStr: D1, flightNumber: 'CX464', orig: 'HKG', dest: 'TPE', destIcao: 'RCTP', aircraftReg: reg, variantCode: 'A21N', actualBlockMin: 100 };

  const after = recordCompletedFlight(state, pirep, profile, { rng: seq(0.0, 0.0) });
  assert.equal(after.logbook[0].defectsRaised.length, 1);
  assert.equal(after.fleetState[0].defects.length, 1);
  assert.equal(after.fleetState[0].defects[0].openedLegId, 'LEG1');

  // Re-logging the same leg must not roll (or raise) anything else
  const relogged = recordCompletedFlight(after, pirep, profile, { rng: seq(0.0, 0.0) });
  assert.equal(relogged.logbook[0].defectsRaised.length, 0);
  assert.equal(relogged.fleetState[0].defects.length, 1);

  // Other tails are untouched
  assert.equal(after.fleetState[1].defects.length, 0);

  // Off means off
  const quiet = recordCompletedFlight({ ...state, pilot: { ...state.pilot, defectFrequency: 'off' } }, pirep, profile, { rng: () => 0 });
  assert.equal(quiet.fleetState[0].defects.length, 0);

  // A save from before the maintenance system loads with empty tech logs and the default frequency
  const legacy = JSON.parse(JSON.stringify(state));
  legacy.fleetState = legacy.fleetState.map(({ defects, watch, techLog, techDelayMin, defectCounter, mxRelease, ...rest }) => rest);
  delete legacy.pilot.defectFrequency;
  const imported = importCareerJson(legacy, profile);
  assert.equal(imported.fleetState[0].defects.length, 0);
  assert.equal(imported.pilot.defectFrequency, 'normal');
});
