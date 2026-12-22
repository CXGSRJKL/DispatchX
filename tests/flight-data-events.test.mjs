import test from 'node:test';
import assert from 'node:assert/strict';
import { createFdmMonitor, fdmInspections, fdmSummaryText, buildFdmReport } from '../engine/flight-data-events.js';
import { AcarsFlightTracker } from '../engine/acars-tracker.js';
import { createDefaultCareerState, recordCompletedFlight } from '../engine/career.js';
import { runMaintenanceControl } from '../engine/maintenance-control.js';
import { loadProfile } from './helpers.mjs';
import { renderFdmEvents } from '../ui/fdm-view.js';

const DT = 200; // the tracker's 5 Hz cadence

/**
 * Synthetic flight builder. Each segment is [seconds, fields] and fields may be functions of the
 * fraction through the segment. Missing optional fields stay absent (like the demo telemetry).
 */
function flight(segments, { start = 1_000_000, base = {} } = {}) {
  const out = [];
  let ts = start;
  for (const [seconds, fields] of segments) {
    const n = Math.max(1, Math.round((seconds * 1000) / DT));
    for (let i = 0; i < n; i += 1) {
      const f = i / n;
      const sample = { timestampMs: ts, lat: 22.3 + ts * 1e-9, lon: 113.9, simRate: 1, ...base };
      for (const [k, v] of Object.entries(fields)) sample[k] = typeof v === 'function' ? v(f, i) : v;
      out.push(sample);
      ts += DT;
    }
  }
  return out;
}

const FULL = { gForce: 1, pitchDeg: 2, bankDeg: 0, flapsIndex: 4, flapsPositions: 5, gearDown: true, overspeed: false, stallWarning: false };

function takeoff({ rotatePitch = 7 } = {}) {
  return [
    [10, { phase: 'TAXI_OUT', onGround: true, gsKt: 15, aglFt: 0, vsFpm: 0, hdgDeg: 70, pitchDeg: 0 }],
    [3, { phase: 'TAXI_OUT', onGround: true, gsKt: 140, aglFt: 0, vsFpm: 0, hdgDeg: 70, pitchDeg: (f) => f * rotatePitch }],
    [4, { phase: 'CLIMB', onGround: false, gsKt: 160, aglFt: (f) => 5 + f * 300, vsFpm: 2000, hdgDeg: 70, pitchDeg: rotatePitch, gearDown: false, flapsIndex: 1 }],
    [20, { phase: 'CLIMB', onGround: false, gsKt: 250, aglFt: (f) => 300 + f * 3000, vsFpm: 2000, hdgDeg: 70, pitchDeg: 12, gearDown: false, flapsIndex: 0 }]
  ];
}

function approach({ gearDown = true, flapsIndex = 4, sinkFpm = 750, from = 2500, to = 0, seconds = 40 } = {}) {
  return [[seconds, { phase: 'APPROACH', onGround: false, gsKt: 140, aglFt: (f) => from - f * (from - to), vsFpm: -sinkFpm, hdgDeg: 250, pitchDeg: 3, gearDown, flapsIndex }]];
}

function touchdown({ vsFpm = -150, g = 1.2, pitch = 4 } = {}) {
  return [
    [0.6, { phase: 'APPROACH', onGround: false, gsKt: 135, aglFt: (f) => 8 - f * 7, vsFpm, hdgDeg: 250, pitchDeg: pitch }],
    [0.2, { phase: 'TAXI_IN', onGround: true, gsKt: 130, aglFt: 0, vsFpm, hdgDeg: 250, pitchDeg: pitch, gForce: g }],
    [14, { phase: 'TAXI_IN', onGround: true, gsKt: (f) => 120 - f * 100, aglFt: 0, vsFpm: 0, hdgDeg: 250, pitchDeg: 0 }]
  ];
}

function run(samples, aircraftType = 'A21N') {
  const monitor = createFdmMonitor({ aircraftType });
  for (const s of samples) monitor.ingest(s, s.phase);
  return monitor.finish();
}

const byCode = (report, code) => report.events.filter((e) => e.code === code);

test('A normal flight is CLEAN with no events', () => {
  const report = run(flight([...takeoff(), ...approach(), ...touchdown()], { base: FULL }));
  assert.equal(report.grade, 'CLEAN');
  assert.equal(report.points, 0);
  assert.deepEqual(report.events, []);
  assert.match(fdmSummaryText(report), /^FDM CLEAN \(0 PTS\)$/);
});

test('Hard landing by sink rate is a WARNING with a trace and an inspection', () => {
  const report = run(flight([...takeoff(), ...approach(), ...touchdown({ vsFpm: -720, g: 1.5 })], { base: FULL }));
  const [hard] = byCode(report, 'HARD_LANDING');
  assert.equal(hard.level, 'WARNING');
  assert.equal(hard.status, 'VALID');
  assert.equal(hard.value, -720);
  assert.ok(hard.trace.values.length > hard.trace.onsetIndex + 1, 'trace continues past the onset');
  assert.equal(report.grade, 'REPORTABLE');
  assert.deepEqual(fdmInspections(report).map((i) => i.code), ['05-51-01']);
});

test('Hard landing by g alone is detected even when the sink rate looks fine', () => {
  const report = run(flight([...takeoff(), ...approach(), ...touchdown({ vsFpm: -300, g: 2.7 })], { base: FULL }));
  const [hard] = byCode(report, 'HARD_LANDING');
  assert.equal(hard.level, 'WARNING');
  assert.equal(hard.param, 'gForce');
});

test('A bounce is its own event and the landing keeps the firmest contact', () => {
  const samples = flight([
    ...takeoff(),
    ...approach(),
    [1, { phase: 'APPROACH', onGround: false, aglFt: 3, vsFpm: -300, gsKt: 135, hdgDeg: 250 }],
    [0.4, { phase: 'TAXI_IN', onGround: true, aglFt: 0, vsFpm: -300, gsKt: 133, hdgDeg: 250 }],
    [2, { phase: 'TAXI_IN', onGround: false, aglFt: (f) => 4 + 8 * Math.sin(Math.PI * f), vsFpm: (f) => (f < 0.5 ? 300 : -500), gsKt: 130, hdgDeg: 250 }],
    [0.4, { phase: 'TAXI_IN', onGround: true, aglFt: 0, vsFpm: -520, gsKt: 128, hdgDeg: 250 }],
    [14, { phase: 'TAXI_IN', onGround: true, aglFt: 0, vsFpm: 0, gsKt: (f) => 120 - f * 100, hdgDeg: 250 }]
  ]);
  const report = run(samples);
  assert.equal(byCode(report, 'BOUNCED_LANDING').length, 1);
  const [hard] = byCode(report, 'HARD_LANDING');
  assert.equal(hard.level, 'CAUTION');
  assert.ok(hard.value <= -500);
});

test('Unstable approach: gear up at 1,000 ft is a CAUTION; still unstable at 500 ft is a WARNING', () => {
  const report = run(flight([...takeoff(), ...approach({ gearDown: false, sinkFpm: 1300 }), ...touchdown()], { base: FULL }));
  const [g1000] = byCode(report, 'UNSTABLE_APPROACH_1000');
  const [g500] = byCode(report, 'UNSTABLE_APPROACH_500');
  assert.equal(g1000.level, 'CAUTION');
  assert.ok(g1000.reasons.includes('GEAR NOT DOWN'));
  assert.ok(g1000.reasons.some((r) => /SINK RATE 13\d\d FPM/.test(r)));
  assert.equal(g500.level, 'WARNING');
});

test('A go-around from an unstable approach is credited, not penalised', () => {
  const samples = flight([
    ...takeoff(),
    ...approach({ gearDown: false, from: 2500, to: 400, seconds: 30 }),
    [12, { phase: 'APPROACH', onGround: false, gsKt: 160, aglFt: (f) => 400 + f * 1500, vsFpm: 1800, hdgDeg: 250, gearDown: false, flapsIndex: 3 }],
    ...approach({ from: 1900, to: 8 }),
    ...touchdown()
  ], { base: FULL });
  const report = run(samples);
  assert.equal(byCode(report, 'GO_AROUND').length, 1);
  for (const e of [...byCode(report, 'UNSTABLE_APPROACH_1000'), ...byCode(report, 'UNSTABLE_APPROACH_500')]) {
    assert.equal(e.status, 'RESOLVED');
  }
  assert.equal(report.points, 0);
  assert.equal(report.grade, 'CLEAN');
});

test('Data quality: a pause or time warp near the event makes it INDETERMINATE (shown, not scored)', () => {
  const td = touchdown({ vsFpm: -800 });
  const paused = flight([...takeoff(), ...approach(), [1, { paused: true, phase: 'APPROACH', onGround: false, aglFt: 20, vsFpm: -800 }], ...td], { base: FULL });
  const report = run(paused);
  const [hard] = byCode(report, 'HARD_LANDING');
  assert.equal(hard.status, 'INDETERMINATE');
  assert.ok(hard.dataQuality.includes('PAUSED'));
  assert.equal(report.points, 0);
  assert.deepEqual(fdmInspections(report), []);

  const warped = flight([...takeoff(), ...approach(), ...td.map(([s, f]) => [s, { ...f, simRate: 4 }])], { base: FULL });
  assert.ok(byCode(run(warped), 'HARD_LANDING')[0].dataQuality.includes('SIM_RATE'));
});

test('Tail strike risk at rotation uses the type limit; a one-sample pitch spike is flagged as bad data', () => {
  const real = run(flight([...takeoff({ rotatePitch: 10.8 }), ...approach(), ...touchdown()], { base: FULL }));
  const [strike] = byCode(real, 'TAIL_STRIKE_RISK');
  assert.equal(strike.level, 'WARNING'); // A21N limit 9.7 deg
  assert.equal(strike.status, 'VALID');
  assert.equal(byCode(run(flight([...takeoff({ rotatePitch: 10.8 }), ...approach(), ...touchdown()], { base: FULL }), 'A20N'), 'TAIL_STRIKE_RISK')[0].level, 'CAUTION');

  const spiky = flight([
    ...takeoff({ rotatePitch: 7 }).slice(0, 2),
    [0.2, { phase: 'TAXI_OUT', onGround: true, gsKt: 140, aglFt: 0, vsFpm: 0, hdgDeg: 70, pitchDeg: 7 }],
    [0.2, { phase: 'TAXI_OUT', onGround: true, gsKt: 141, aglFt: 0, vsFpm: 0, hdgDeg: 70, pitchDeg: 16 }],
    [0.2, { phase: 'TAXI_OUT', onGround: true, gsKt: 142, aglFt: 0, vsFpm: 0, hdgDeg: 70, pitchDeg: 7.2 }],
    ...takeoff({ rotatePitch: 7 }).slice(2),
    ...approach(),
    ...touchdown()
  ], { base: FULL });
  const [spike] = byCode(run(spiky), 'TAIL_STRIKE_RISK');
  assert.equal(spike.status, 'INDETERMINATE');
  assert.ok(spike.dataQuality.includes('SPIKE'));
});

test('Sustained exceedances: one event per episode, upgraded when it worsens', () => {
  const samples = flight([
    ...takeoff(),
    [3, { phase: 'CRUISE', onGround: false, aglFt: 20000, vsFpm: 0, gsKt: 400, hdgDeg: 90, bankDeg: 38 }],
    [3, { phase: 'CRUISE', onGround: false, aglFt: 20000, vsFpm: 0, gsKt: 400, hdgDeg: 90, bankDeg: 50 }],
    [5, { phase: 'CRUISE', onGround: false, aglFt: 20000, vsFpm: 0, gsKt: 400, hdgDeg: 90, bankDeg: 0, overspeed: true }],
    [3, { phase: 'CRUISE', onGround: false, aglFt: 20000, vsFpm: 0, gsKt: 400, hdgDeg: 90 }],
    ...approach({ from: 2500, to: 1100, seconds: 10 }),
    [4, { phase: 'APPROACH', onGround: false, aglFt: (f) => 1000 - f * 100, vsFpm: -1600, gsKt: 160, hdgDeg: 250 }],
    ...approach({ from: 900, to: 8, seconds: 40 }),
    ...touchdown()
  ], { base: FULL });
  const report = run(samples);
  const bank = byCode(report, 'EXCESSIVE_BANK');
  assert.equal(bank.length, 1);
  assert.equal(bank[0].level, 'WARNING');
  const over = byCode(report, 'OVERSPEED');
  assert.equal(over.length, 1);
  assert.equal(over[0].level, 'WARNING');
  assert.equal(byCode(report, 'HIGH_SINK_RATE')[0].level, 'WARNING');
  assert.deepEqual(fdmInspections(report).map((i) => i.code), ['05-51-03']);
});

test('Fast taxi turns are a CAUTION; the landing roll-out is not taxi', () => {
  const samples = flight([
    ...takeoff(),
    ...approach(),
    ...touchdown(),
    [80, { phase: 'TAXI_IN', onGround: true, aglFt: 0, vsFpm: 0, gsKt: 15, hdgDeg: 250 }],
    [4, { phase: 'TAXI_IN', onGround: true, aglFt: 0, vsFpm: 0, gsKt: 34, hdgDeg: (f) => 250 + f * 60 }]
  ], { base: FULL });
  const [taxi] = byCode(run(samples), 'TAXI_SPEED');
  assert.equal(taxi.level, 'CAUTION');
  assert.ok(taxi.reasons.includes('FAST TURN'));
});

test('Telemetry without g, pitch, flaps or gear (the demo) still works on sink rate alone', () => {
  const report = run(flight([...takeoff(), ...approach(), ...touchdown({ vsFpm: -650 })]).map((s) => {
    const { gForce, pitchDeg, bankDeg, flapsIndex, flapsPositions, gearDown, overspeed, stallWarning, ...rest } = s;
    return rest;
  }));
  assert.deepEqual(report.events.map((e) => e.code), ['HARD_LANDING']);
});

test('The tracker attaches the FDM report to the PIREP and its remarks', () => {
  const profile = loadProfile('cathay-a321neo');
  const tracker = new AcarsFlightTracker();
  tracker.arm({
    profileId: profile.id,
    legId: 'FDM-1',
    flightNumber: 'CX464',
    orig: 'HKG',
    dest: 'TPE',
    airports: profile.airports,
    aircraftType: 'A21N',
    scheduledBlockMin: 110,
    dateStr: '2026-07-15'
  });
  const hkg = profile.airports.HKG;
  const tpe = profile.airports.TPE;
  const at = (ap) => ({ lat: ap.lat, lon: ap.lon });
  const samples = flight([
    [2, { onGround: true, parkingBrake: true, enginesRunning: true, gsKt: 0, aglFt: 0, vsFpm: 0, fuelWeightKg: 8000, ...at(hkg) }],
    [10, { onGround: true, parkingBrake: false, enginesRunning: true, gsKt: 15, aglFt: 0, vsFpm: 0, fuelWeightKg: 7990, ...at(hkg) }],
    [4, { onGround: false, enginesRunning: true, gsKt: 160, aglFt: (f) => 100 + f * 2000, altFt: 3000, vsFpm: 2000, fuelWeightKg: 7900, ...at(hkg) }],
    [30, { onGround: false, enginesRunning: true, gsKt: 140, aglFt: (f) => 2000 - f * 1995, altFt: 1500, vsFpm: -700, fuelWeightKg: 5500, ...at(tpe) }],
    [0.4, { onGround: true, enginesRunning: true, gsKt: 130, aglFt: 0, vsFpm: -720, fuelWeightKg: 5490, ...at(tpe) }],
    [14, { onGround: true, enginesRunning: true, gsKt: 20, aglFt: 0, vsFpm: 0, fuelWeightKg: 5480, ...at(tpe) }],
    [2, { onGround: true, enginesRunning: false, gsKt: 0, aglFt: 0, vsFpm: 0, fuelWeightKg: 5470, ...at(tpe) }]
  ], { base: { gearDown: true } });
  let pirep = null;
  for (const s of samples) pirep = tracker.ingestTelemetry(s).justCompletedPirep || pirep;
  assert.ok(pirep, 'PIREP completed');
  assert.equal(pirep.fdm.grade, 'REPORTABLE');
  assert.match(pirep.remarks, /FDM REPORTABLE \(3 PTS\): HARD LANDING W 720 FPM/);
  assert.equal(tracker.getSnapshot().fdm.grade, 'REPORTABLE');
});

function pirepWith(report, extra = {}) {
  return {
    legId: 'FDM-LEG-1',
    dateStr: '2026-07-15',
    flightNumber: 'CX464',
    orig: 'HKG',
    dest: 'TPE',
    destIcao: 'RCTP',
    aircraftReg: null,
    actualBlockMin: 110,
    landingRateFpm: -720,
    source: 'MSFS_ACARS',
    fdm: report,
    ...extra
  };
}

test('Career: a WARNING hard landing raises the inspection, a review message and the safety record', () => {
  const profile = loadProfile('cathay-a321neo');
  const state = createDefaultCareerState('2026-07-15', profile);
  const reg = state.fleetState[0].reg;
  const report = run(flight([...takeoff(), ...approach(), ...touchdown({ vsFpm: -720 })], { base: FULL }));
  const after = recordCompletedFlight(state, pirepWith(report, { aircraftReg: reg }), profile, { rng: () => 0.99 });
  const aircraft = after.fleetState.find((ac) => ac.reg === reg);
  assert.ok(aircraft.defects.some((d) => d.code === '05-51-01'), 'hard landing inspection raised');
  const message = after.opsMessages.find((m) => m.source === 'FDM');
  assert.match(message.body, /HARD LANDING: WARNING/);
  assert.match(message.body, /MAINTENANCE NOTIFIED: 05-51-01/);
  assert.deepEqual(after.careerStats.fdm, { flights: 1, clean: 0, points: 3, warnings: 1, cautions: 0 });
  assert.equal(after.logbook[0].fdm.grade, 'REPORTABLE');

  const again = recordCompletedFlight(after, pirepWith(report, { aircraftReg: reg }), profile, { rng: () => 0.99 });
  assert.equal(again.careerStats.fdm.flights, 1, 're-logging the same leg does not count twice');
});

test('Career: demo flights are graded but never raise inspections or count', () => {
  const profile = loadProfile('cathay-a321neo');
  const state = createDefaultCareerState('2026-07-15', profile);
  const reg = state.fleetState[0].reg;
  const report = run(flight([...takeoff(), ...approach(), ...touchdown({ vsFpm: -720 })], { base: FULL }));
  const after = recordCompletedFlight(state, pirepWith(report, { aircraftReg: reg, source: 'MSFS_ACARS_DEMO' }), profile, { rng: () => 0.99 });
  assert.ok(!after.fleetState.find((ac) => ac.reg === reg).defects.some((d) => d.code === '05-51-01'));
  assert.equal(after.careerStats.fdm.flights, 0);
  assert.equal(after.logbook[0].fdm.grade, 'REPORTABLE');
});

test('FDM view escapes text and draws a sparkline', () => {
  const report = buildFdmReport([{
    id: 'X', code: 'HARD_LANDING', label: '<script>x</script>', level: 'WARNING', status: 'VALID', value: -700, unit: 'fpm', limit: -600,
    reasons: ['<b>'], dataQuality: [], trace: { param: 'vsFpm', onsetIndex: 2, values: [-200, -400, -700, -100, 0] }
  }]);
  const html = renderFdmEvents(report);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.match(html, /<svg [^>]*role="img"/);
  assert.match(renderFdmEvents({ events: [] }), /Clean flight/);
});

test('Pitch after lift-off is not a tail strike; a real one says whether it was takeoff or landing', () => {
  const steep = takeoff({ rotatePitch: 7 });
  steep[2][1].pitchDeg = 13;
  assert.deepEqual(byCode(run(flight([...steep, ...approach(), ...touchdown()], { base: FULL })), 'TAIL_STRIKE_RISK'), []);
  const [off] = byCode(run(flight([...takeoff({ rotatePitch: 10.8 }), ...approach(), ...touchdown()], { base: FULL })), 'TAIL_STRIKE_RISK');
  assert.deepEqual(off.reasons, ['ON TAKEOFF']);
  const [on] = byCode(run(flight([...takeoff(), ...approach(), ...touchdown({ pitch: 10 })], { base: FULL })), 'TAIL_STRIKE_RISK');
  assert.deepEqual(on.reasons, ['ON LANDING']);
});

test('Career: the inspection reports later, and no findings adds no delay', () => {
  const profile = loadProfile('cathay-a321neo');
  const state = createDefaultCareerState('2026-07-15', profile);
  state.pilot.engineeringMode = 'automatic';
  const reg = state.fleetState[0].reg;
  const report = run(flight([...takeoff(), ...approach(), ...touchdown({ vsFpm: -720 })], { base: FULL }));
  const nowMs = Date.now();
  const after = recordCompletedFlight(state, pirepWith(report, { aircraftReg: reg }), profile, { rng: () => 0.99, nowMs });
  const parked = after.fleetState.find((ac) => ac.reg === reg);
  assert.ok(parked.defects.some((d) => d.reportDueMs > nowMs), 'inspection still pending at on-blocks');
  assert.ok(!after.opsMessages.some((m) => m.source === 'MX'), 'no report yet');
  assert.match(after.opsMessages.find((m) => m.source === 'FDM').body, /REPORT EXPECTED IN ABOUT 35 MIN/);

  const later = runMaintenanceControl(parked, { rng: () => 0.99, dateStr: '2026-07-15', nowMs: nowMs + 36 * 60000 });
  assert.deepEqual(later.aircraft.defects, []);
  assert.equal(later.aircraft.techDelayMin, 0);
  assert.match(later.messages[0].body, /NO FINDINGS/);
});
