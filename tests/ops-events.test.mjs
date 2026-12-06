import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadProfile, readProfileJson } from './helpers.mjs';
import { createAcarsServer } from '../bridge/server.mjs';
import {
  OPS_BUDGET,
  OPS_SCENARIOS,
  getOpsScenario,
  opsEventRates,
  regionsForRoute
} from '../data/ops-scenarios.js';
import { scheduleOpsEvents, rollOpsEffects } from '../engine/ops-events.js';
import {
  buildOpsEventMessage,
  opsEffectsSummary,
  resolveOpsDecision,
  sumOpsDelayMin,
  opsEventApplyKey
} from '../engine/ops-execution.js';
import { IocFlightMonitor } from '../engine/ioc-monitor.js';
import { makeMessage } from '../engine/ioc.js';
import { renderIocPanel } from '../ui/ioc-panel.js';
import {
  createInitialFleetState
} from '../engine/career.js';
import {
  spawnDefect,
  withMaintenance,
  evaluateAircraft,
  MX_STATUS
} from '../engine/maintenance.js';

const profile = loadProfile('cathay-a321neo');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HKG_NRT_JULY = {
  regions: regionsForRoute('VHHH', 'RJAA'),
  month: 7,
  aircraftType: 'A21N',
  sectorMin: 210
};
const HKG_SIN_APRIL = {
  regions: regionsForRoute('VHHH', 'WSSS'),
  month: 4,
  aircraftType: 'A21N',
  sectorMin: 225
};

const flight = {
  aircraftReg: 'B-HPA',
  flightNumber: 'CX464',
  orig: 'HKG',
  dest: 'TPE',
  destIcao: 'RCTP',
  altnIcao: 'VMMC',
  depGate: '24',
  dateStr: '2026-12-06',
  blockMin: 110,
  burnKgPerHr: 2400
};

function customScenario(id, { excludes = [], causes = [], effects = { minor: { holdMin: [5, 10] } } } = {}) {
  return {
    id,
    title: `Test ${id}`,
    implementationTier: 1,
    hooks: ['CRUISE'],
    severity: { minor: 1, moderate: 0, severe: 0 },
    effectsBySeverity: effects,
    gameRate: { realistic: 0.4, normal: 0.4, frequent: 0.4 },
    correlations: { excludes, causes, causedBy: [] },
    recurrence: { repeatChance: 0, windowFlights: 0 },
    pilotDecisions: [{ id: 'ACKNOWLEDGE', label: 'Acknowledge', consequences: 'Proceed.' }],
    messageTemplates: { ioc_initial: 'TEST {FLIGHT}', ioc_advice: 'ADVICE', ioc_resolution: 'DONE' },
    rateBasis: 'TEST'
  };
}

test('Ops scheduling: deterministic for a fixed rng, different seeds differ, off is empty', () => {
  let seedA = null;
  let a = [];
  for (let seed = 1; seed <= 100; seed += 1) {
    const events = scheduleOpsEvents({ rng: mulberry32(seed), frequency: 'frequent', flightHours: 3.5, ctx: HKG_NRT_JULY });
    if (events.length > 0) {
      seedA = seed;
      a = events;
      break;
    }
  }
  assert.ok(seedA != null && a.length > 0);
  const b = scheduleOpsEvents({ rng: mulberry32(seedA), frequency: 'frequent', flightHours: 3.5, ctx: HKG_NRT_JULY });
  assert.deepEqual(a, b);
  assert.deepEqual(scheduleOpsEvents({ rng: mulberry32(1), frequency: 'off', flightHours: 3.5, ctx: HKG_NRT_JULY }), []);

  let differed = false;
  for (let seed = seedA + 1; seed < seedA + 60; seed += 1) {
    const c = scheduleOpsEvents({ rng: mulberry32(seed), frequency: 'frequent', flightHours: 3.5, ctx: HKG_NRT_JULY });
    if (JSON.stringify(c) !== JSON.stringify(a)) differed = true;
  }
  assert.equal(differed, true, 'a different seed changes the sequence');
});

test('Ops scheduling: normal mean stays within the budget band and caps are respected', () => {
  const runs = 2000;
  for (const ctx of [HKG_NRT_JULY, HKG_SIN_APRIL]) {
    let total = 0;
    let maxEvents = 0;
    let severeFlights = 0;
    for (let seed = 0; seed < runs; seed += 1) {
      const events = scheduleOpsEvents({ rng: mulberry32(seed + 1), frequency: 'normal', flightHours: 3.5, ctx });
      total += events.length;
      maxEvents = Math.max(maxEvents, events.length);
      if (events.filter((e) => e.severity === 'severe').length > 1) severeFlights += 1;
    }
    const mean = total / runs;
    const budget = OPS_BUDGET.expectedEventsPerFlight.normal;
    // The budget band plus the small correlation-consequence allowance.
    assert.ok(mean >= budget * 0.85, `${mean} below ${budget * 0.85}`);
    assert.ok(mean <= budget * 1.15 + 0.08, `${mean} above ${budget * 1.15 + 0.08}`);
    assert.ok(maxEvents <= OPS_BUDGET.maxEventsPerFlight.normal, `max ${maxEvents}`);
    assert.equal(severeFlights, 0, 'at most one severe event');
  }
});

test('Ops scheduling: realistic is never above its budget', () => {
  const runs = 1000;
  let total = 0;
  for (let seed = 0; seed < runs; seed += 1) {
    total += scheduleOpsEvents({ rng: mulberry32(seed + 5), frequency: 'realistic', flightHours: 3.5, ctx: HKG_NRT_JULY }).length;
  }
  assert.ok(total / runs <= OPS_BUDGET.expectedEventsPerFlight.realistic);
});

test('Ops scheduling: typhoon closures stay out of winter and non-typhoon regions', () => {
  const feb = { ...HKG_NRT_JULY, month: 2 };
  const sinKul = {
    regions: regionsForRoute('WSSS', 'WMKK'),
    month: 8,
    aircraftType: 'A21N',
    sectorMin: 60
  };
  for (let seed = 0; seed < 300; seed += 1) {
    const winter = scheduleOpsEvents({ rng: mulberry32(seed + 100), frequency: 'frequent', flightHours: 3.5, ctx: feb });
    assert.equal(winter.some((e) => e.scenarioId === 'WX_TYPHOON_CLOSURE'), false, `seed ${seed} winter`);
    const tropics = scheduleOpsEvents({ rng: mulberry32(seed + 200), frequency: 'frequent', flightHours: 1, ctx: sinKul });
    assert.equal(tropics.some((e) => e.scenarioId === 'WX_TYPHOON_CLOSURE'), false, `seed ${seed} SIN-KUL`);
  }
});

test('Ops scheduling: mutually excluding scenarios never share a flight', () => {
  const catalogue = {
    scenarios: [
      customScenario('TEST_A', { excludes: ['TEST_B'] }),
      customScenario('TEST_B', { excludes: ['TEST_A'] })
    ]
  };
  let both = 0;
  for (let seed = 0; seed < 1000; seed += 1) {
    const events = scheduleOpsEvents({ rng: mulberry32(seed + 1000), frequency: 'normal', flightHours: 2, ctx: HKG_NRT_JULY, catalogue });
    const ids = new Set(events.map((e) => e.scenarioId));
    if (ids.has('TEST_A') && ids.has('TEST_B')) both += 1;
  }
  assert.equal(both, 0);
});

test('Ops scheduling: unknown scenarios, tier-2/3 entries and unknown effects are ignored safely', () => {
  const catalogue = {
    scenarios: [
      { ...customScenario('TEST_TIER1'), effectsBySeverity: { minor: { holdMin: [5, 10], mysteryEffect: { x: 1 } } } },
      { ...customScenario('TEST_TIER2'), implementationTier: 2 },
      { ...customScenario('TEST_TIER3'), implementationTier: 3 },
      { ...customScenario('TEST_DANGLING'), correlations: { excludes: [], causes: ['NOT_A_SCENARIO'], causedBy: [] } }
    ]
  };
  const events = scheduleOpsEvents({ rng: mulberry32(7), frequency: 'frequent', flightHours: 2, ctx: HKG_NRT_JULY, catalogue });
  assert.ok(events.every((e) => e.implementationTier === 1));
  assert.ok(events.every((e) => e.scenarioId !== 'TEST_TIER2' && e.scenarioId !== 'TEST_TIER3'));
  assert.doesNotThrow(() => opsEffectsSummary(events[0]?.rolledEffects || {}));
});

test('Ops defect spawn creates exactly one defect per ATA chapter with MEL/NO_GO semantics', () => {
  let ac = withMaintenance(createInitialFleetState(profile)[0]);
  const mel = spawnDefect(ac, { ataChapter: '21', kind: 'MEL', melCategory: 'C', dateStr: '2026-12-06', legId: 'OPS-1' });
  assert.ok(mel.defect);
  assert.equal(mel.defect.ata, '21');
  assert.equal(mel.defect.kind, 'MEL');
  assert.equal(mel.defect.category, 'C');
  ac = mel.aircraft;
  assert.equal(ac.defects.length, 1);

  const duplicate = spawnDefect(ac, { ataChapter: '21', kind: 'MEL', melCategory: 'C', dateStr: '2026-12-06' });
  assert.equal(duplicate.reason, 'duplicate-ata');
  assert.equal(duplicate.aircraft.defects.length, 1);

  const nogo = spawnDefect(ac, { ataChapter: '36', kind: 'NO_GO', dateStr: '2026-12-06' });
  assert.ok(nogo.defect);
  assert.equal(nogo.defect.kind, 'NO_GO');
  assert.equal(evaluateAircraft(nogo.aircraft, '2026-12-06').status, MX_STATUS.AOG);

  const bird = spawnDefect(ac, { ataChapter: '52', kind: 'NO_GO', dateStr: '2026-12-06' });
  assert.ok(bird.defect);
  assert.equal(bird.defect.kind, 'NO_GO');
});

test('Ops divert advice: probability 1 posts a ranked list, probability 0 never does', () => {
  const airports = {
    ...profile.airports,
    RCSS: { iata: 'TSA', icao: 'RCSS', lat: 25.0694, lon: 121.5519, city: 'Taipei Songshan' }
  };
  const airportOps = {
    RCTP: { longestRunwayM: 3800, arffCategory: 9 },
    RCSS: { longestRunwayM: 2605, arffCategory: 7 }
  };
  const ctx = {
    flight,
    sample: { lat: 21, lon: 118, fuelWeightKg: 6000 },
    airports,
    airportOps,
    settings: { allowUnknownOps: true, minRunwayM: 1800 },
    severity: 'severe'
  };
  const base = {
    id: 'OPS-X-1',
    type: 'OPS_SCENARIO',
    scenarioId: 'ATC_HOLDING_CONGESTION',
    severity: 'severe',
    hook: 'DESCENT',
    rolledEffects: { fuelPenaltyKg: 1400, holdMin: 45, divertAdvice: { candidateCriteria: 'nearestSuitable', probability: 1, triggered: true } }
  };
  const armed = buildOpsEventMessage(base, ctx);
  assert.ok(armed);
  assert.match(armed.body, /DIVERSION ADVICE/);
  assert.match(armed.body, /CANDIDATES:/);
  assert.match(armed.body, /ETA \d+ MIN/);
  assert.ok(armed.meta.rateBasis);

  const notArmed = buildOpsEventMessage({
    ...base,
    rolledEffects: { ...base.rolledEffects, divertAdvice: { candidateCriteria: 'nearestSuitable', probability: 0, triggered: false } }
  }, ctx);
  assert.match(notArmed.body, /NOT TRIGGERED/);
  assert.doesNotMatch(notArmed.body, /CANDIDATES:/);

  assert.equal(rollOpsEffects({ divertAdvice: { probability: 1 } }, () => 0.999).divertAdvice.triggered, true);
  assert.equal(rollOpsEffects({ divertAdvice: { probability: 0 } }, () => 0).divertAdvice.triggered, false);
});

test('Ops medical scenario preserves the existing diversion behaviour and carries provenance/decisions', () => {
  const monitor = new IocFlightMonitor({ now: () => 0 });
  monitor.arm({
    events: [{
      id: 'OPS-MED-1',
      type: 'OPS_SCENARIO',
      scenarioId: 'MED_INFLIGHT_EMERGENCY',
      severity: 'severe',
      hook: 'CRUISE',
      triggerProgressPct: 50,
      phase: 'CRUISE',
      preDeparture: false,
      fired: false,
      rolledEffects: {
        divertAdvice: { candidateCriteria: 'hospitalAccess_24h', probability: 0.5, triggered: true },
        enrouteDelayMin: 60
      }
    }],
    flight: { ...flight, origIcao: 'VHHH', destIcao: 'RCTP' },
    airports: profile.airports,
    airportOps: {},
    settings: { allowUnknownOps: true },
    rng: mulberry32(1)
  });
  const result = monitor.ingest({ timestampMs: 60000, lat: 22.3, lon: 118, fuelWeightKg: 6000, onGround: false, phase: 'CRUISE', progressPct: 55 });
  assert.equal(result.fired.length, 1);
  assert.equal(result.fired[0].scenarioId, 'MED_INFLIGHT_EMERGENCY');
  assert.equal(result.messages.length, 1);
  const message = result.messages[0];
  assert.equal(message.body, message.body.toUpperCase());
  assert.match(message.body, /MEDICAL EMERGENCY/);
  assert.equal(message.meta.scenarioId, 'MED_INFLIGHT_EMERGENCY');
  assert.equal(message.meta.rateBasis, 'SOURCED');
  assert.ok(message.meta.decisions.some((d) => d.id === 'DIVERT_MED' && d.implemented));
  assert.ok(monitor.getSnapshot().opsDelayMin >= 60);
});

test('Ops decision follow-ups label unimplemented consequences instead of faking them', () => {
  const event = {
    id: 'OPS-COMM-1',
    type: 'OPS_SCENARIO',
    scenarioId: 'COMM_PAX_MISCONNECT_HOLD',
    severity: 'moderate',
    hook: 'GROUND_OUT',
    preDeparture: true,
    rolledEffects: { departureDelayMin: 25, revenueUsd: 3500 }
  };
  const message = buildOpsEventMessage(event, { flight, sample: {}, airports: profile.airports, settings: { allowUnknownOps: true } });
  assert.ok(message);
  assert.ok(message.meta.decisions.every((d) => d.implemented === false));
  assert.ok(message.meta.decisions.every((d) => /advice only/.test(d.label)));
  const resolved = resolveOpsDecision(message, 'HOLD_PAX', { dateStr: '2026-12-06' });
  assert.ok(resolved);
  assert.match(resolved.followUp.body, /NO SIMULATED CONSEQUENCE/);
  assert.equal(resolved.updated.meta.decision.id, 'HOLD_PAX');
});

test('Ops inbox rendering escapes text, shows provenance and labels unimplemented decisions', () => {
  const message = makeMessage({
    source: 'IOC',
    severity: 'WARNING',
    title: '<script>alert(1)</script>',
    body: '<b>unsafe</b>',
    dateStr: '2026-12-06',
    meta: {
      scenarioId: 'TEST',
      rateBasis: 'SOURCED',
      effectsText: 'HOLD 10 MIN',
      decisions: [{ id: 'DO', label: 'Do <thing>', implemented: false, consequences: '' }]
    }
  });
  const root = { innerHTML: '', querySelectorAll: () => [] };
  renderIocPanel(root, { messages: [message], onMarkRead: () => {}, onDecision: () => {} });
  assert.match(root.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(root.innerHTML, /SOURCED/);
  assert.match(root.innerHTML, /HOLD 10 MIN/);
  assert.match(root.innerHTML, /advice only/);
  assert.match(root.innerHTML, /data-ioc-decision="DO"/);
  assert.doesNotMatch(root.innerHTML, /<script>alert/);
});

test('Ops armed events survive a re-arm with the same seed without rerolling', () => {
  const first = scheduleOpsEvents({ rng: mulberry32(99), frequency: 'frequent', flightHours: 3.5, ctx: HKG_NRT_JULY });
  const second = scheduleOpsEvents({ rng: mulberry32(99), frequency: 'frequent', flightHours: 3.5, ctx: HKG_NRT_JULY });
  assert.deepEqual(first.map((e) => e.id), second.map((e) => e.id));
  assert.deepEqual(first, second);

  const monitorA = new IocFlightMonitor({ now: () => 0 });
  const monitorB = new IocFlightMonitor({ now: () => 0 });
  monitorA.arm({ events: first, flight, airports: profile.airports, settings: { allowUnknownOps: true } });
  monitorB.arm({ events: second, flight, airports: profile.airports, settings: { allowUnknownOps: true } });
  assert.deepEqual(monitorA.getSnapshot().events.map((e) => e.id), monitorB.getSnapshot().events.map((e) => e.id));
});

test('Ops effect helpers: delay totals and readable effect lines', () => {
  const effects = {
    departureDelayMin: 30,
    holdMin: 20,
    defectSpawn: { ataChapter: '21', kind: 'MEL', melCategory: 'C' },
    crewState: { sickCrew: 1, replacementDelayMin: 45, fdpExceeded: true },
    landingDistFactor: 1.15,
    maxCrosswindKt: 30,
    unknownKey: { x: 1 }
  };
  assert.equal(sumOpsDelayMin(effects), 50);
  const text = opsEffectsSummary(effects, { ftl: { signOnMin: 480, sectorCount: 2, ruleId: 'CAD371' } }).join(' | ');
  assert.match(text, /DEPARTURE DELAY 30 MIN/);
  assert.match(text, /HOLD 20 MIN/);
  assert.match(text, /ATA 21/);
  assert.match(text, /SICK CREW/);
  assert.match(text, /FDP LIMIT/);
  assert.match(text, /LANDING DISTANCE FACTOR/);
  assert.match(text, /CROSSWIND LIMIT/);

  const event = { id: 'OPS-APT_GATE_CONFLICT-1' };
  assert.equal(opsEventApplyKey(event, flight), opsEventApplyKey(event, flight));
  assert.notEqual(
    opsEventApplyKey(event, flight),
    opsEventApplyKey(event, { ...flight, dateStr: '2026-12-07' }),
    'event ids restart each flight, so the applied key is flight-scoped'
  );
});

test('Bridge: pre-departure ops events are armed, stored on the tracker and surfaced in the inbox', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-ops-bridge-'));
  const profilesDir = path.join(tmp, 'profiles');
  await fs.mkdir(profilesDir);
  await fs.writeFile(path.join(profilesDir, 'cathay-a321neo.json'), JSON.stringify(readProfileJson('cathay-a321neo')));
  const bridge = createAcarsServer({
    port: 0,
    host: '127.0.0.1',
    careerFilePath: path.join(tmp, 'career.json'),
    profilesDir,
    openflightsDir: path.join(tmp, 'of'),
    enableSimConnect: false
  });
  const info = await bridge.start();
  const base = `http://${info.host}:${info.port}`;
  const event = {
    id: 'OPS-CREW-1',
    type: 'OPS_SCENARIO',
    scenarioId: 'CREW_SICKNESS_PRE_REPORT',
    severity: 'minor',
    hook: 'PREFLIGHT',
    triggerProgressPct: 0,
    phase: 'PREFLIGHT',
    preDeparture: true,
    fired: false,
    rolledEffects: { departureDelayMin: 10, crewState: { sickCrew: 1, replacementDelayMin: 15 } }
  };
  const arm = async () => fetch(`${base}/api/acars/arm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profileId: 'cathay-a321neo',
      flightNumber: 'CX464',
      legId: 'OPS-BRIDGE-1',
      orig: 'HKG',
      origIcao: 'VHHH',
      dest: 'TPE',
      destIcao: 'RCTP',
      scheduledBlockMin: 110,
      aircraftReg: 'B-HPA',
      aircraftType: 'A21N',
      altnIcao: 'VMMC',
      dayNight: 'NIGHT',
      ftl: { signOnMin: 480, sectorCount: 2, ruleId: 'CAD371' },
      iocFrequency: 'normal',
      iocSchedule: [event]
    })
  });
  try {
    assert.equal((await arm()).status, 200);
    const snapshot = bridge.ioc.getSnapshot();
    assert.equal(snapshot.events.length, 1);
    assert.equal(snapshot.events[0].id, 'OPS-CREW-1');
    assert.ok(snapshot.fired.some((e) => e.id === 'OPS-CREW-1'));
    const message = snapshot.messages.find((m) => m.meta?.scenarioId === 'CREW_SICKNESS_PRE_REPORT');
    assert.ok(message);
    assert.equal(message.meta.rateBasis, 'ESTIMATE');
    assert.match(message.body, /DELAY 10 MIN/);
    assert.equal(bridge.tracker.getSnapshot().ioc.scheduled[0].id, 'OPS-CREW-1');
    assert.ok(bridge.tracker.getSnapshot().opsDelayMin >= 10);

    // Re-arm the same flight: the armed schedule is not rerolled.
    assert.equal((await arm()).status, 200);
    assert.deepEqual(bridge.ioc.getSnapshot().events.map((e) => e.id), ['OPS-CREW-1']);
    assert.equal(bridge.ioc.getSnapshot().messages.filter((m) => m.meta?.scenarioId === 'CREW_SICKNESS_PRE_REPORT').length, 1);
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

