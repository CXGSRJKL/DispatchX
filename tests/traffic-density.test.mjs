import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readProfileJson } from './helpers.mjs';
import { createAcarsServer } from '../bridge/server.mjs';
import {
  ARRIVAL_BOOST,
  arrivalKeepProbability,
  combineMultipliers,
  departureTrafficMultipliers,
  summarizeAirportTraffic,
  trafficLevel,
  trafficText
} from '../engine/traffic-density.js';
import { OPS_BUDGET, regionsForRoute } from '../data/ops-scenarios.js';
import { scheduleOpsEvents } from '../engine/ops-events.js';
import { IocFlightMonitor } from '../engine/ioc-monitor.js';

const VHHH = { lat: 22.308, lon: 113.918 };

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

/** Fake traffic around a point: parked and taxiing on the field, inbound within 40 km below 8,000 ft. */
function trafficAround(point, { parked = 0, moving = 0, inbound = 0, far = 0 } = {}) {
  const out = [];
  for (let i = 0; i < parked; i += 1) out.push({ lat: point.lat + 0.001 * (i % 10), lon: point.lon, altFt: 30, gsKt: 0, onGround: true });
  for (let i = 0; i < moving; i += 1) out.push({ lat: point.lat, lon: point.lon + 0.002 * i, altFt: 30, gsKt: 15, onGround: true });
  for (let i = 0; i < inbound; i += 1) out.push({ lat: point.lat + 0.2, lon: point.lon + 0.05 * i, altFt: 6000, gsKt: 210, onGround: false });
  for (let i = 0; i < far; i += 1) out.push({ lat: point.lat + 1.2, lon: point.lon, altFt: 35000, gsKt: 450, onGround: false });
  return out;
}

test('Traffic summary counts parked, taxiing and inbound aircraft and ignores cruise traffic', () => {
  const summary = summarizeAirportTraffic(trafficAround(VHHH, { parked: 30, moving: 5, inbound: 7, far: 4 }), VHHH);
  assert.deepEqual(summary, { parked: 30, moving: 5, inbound: 7, seen: 46 });
  assert.equal(trafficLevel('gate', summary), 'BUSY');
  assert.equal(trafficLevel('movement', summary), 'VERY_BUSY');
  assert.equal(trafficLevel('arrival', summary), 'BUSY');
  assert.match(trafficText('VHHH', 'gate', summary), /^TRAFFIC VHHH BUSY: 30 PARKED, 5 TAXIING, 7 INBOUND$/);
});

test('No traffic in range means no traffic picture, not a quiet airport', () => {
  const empty = summarizeAirportTraffic([], VHHH);
  assert.equal(trafficLevel('gate', empty), null);
  assert.deepEqual(departureTrafficMultipliers(empty), {});
  assert.equal(arrivalKeepProbability(empty), 1 / ARRIVAL_BOOST);
  assert.equal(summarizeAirportTraffic(null, VHHH), null);
  // Traffic far from the airport (e.g. cruising past) reads as QUIET at the field.
  const passing = summarizeAirportTraffic(trafficAround(VHHH, { far: 3 }), VHHH);
  assert.equal(trafficLevel('arrival', passing), 'QUIET');
});

test('Traffic and Jev multipliers combine within the 0.25-3 bounds', () => {
  assert.deepEqual(combineMultipliers({ A: 2, B: 0.5 }, { A: 2.2, C: 0.4 }), { A: 3, B: 0.5, C: 0.4 });
  assert.deepEqual(combineMultipliers(null, { A: 0.4 }), { A: 0.4 });
  assert.equal(combineMultipliers({ A: 0.3 }, { A: 0.4 }).A, 0.25);
});

test('Aircraft with null or empty coordinates are skipped, not placed at 0,0', () => {
  const summary = summarizeAirportTraffic([{ lat: null, lon: 113.9, onGround: true }, { lat: '', lon: '' }, { lat: 22.3, lon: 113.9, onGround: true, gsKt: 0 }], VHHH);
  assert.equal(summary.seen, 1);
  assert.equal(summarizeAirportTraffic([{ lat: null, lon: null }], VHHH).seen, 0);
  assert.equal(trafficLevel('gate', { seen: 1 }), null);
  assert.equal(trafficLevel('gate', { seen: 1, parked: NaN, moving: 0, inbound: 0 }), null);
});

test('combineMultipliers clamps every key and ignores non-numeric factors', () => {
  assert.deepEqual(combineMultipliers({ A: 10, B: 0.01 }, {}), { A: 3, B: 0.25 });
  assert.deepEqual(combineMultipliers({ A: 1 }, { A: NaN, B: undefined, C: null }), { A: 1 });
  assert.deepEqual(combineMultipliers({ A: 2 }, { A: undefined }), { A: 2 });
});

const ctx = { regions: regionsForRoute('VHHH', 'RCTP'), month: 7, aircraftType: 'A21N', dayNight: 'DAY', sectorMin: 110 };

function meanEvents(options, freq = 'normal', n = 2000) {
  let total = 0;
  const byId = {};
  for (let seed = 1; seed <= n; seed += 1) {
    const events = scheduleOpsEvents({ rng: mulberry32(seed), frequency: freq, flightHours: 1.8, ctx, ...options });
    total += events.length;
    for (const e of events) byId[e.scenarioId] = (byId[e.scenarioId] || 0) + 1;
  }
  return { mean: total / n, byId };
}

test('Departure traffic shifts which events happen, not how many (budget holds)', () => {
  const off = meanEvents({});
  const busy = meanEvents({ rateMultipliers: departureTrafficMultipliers(summarizeAirportTraffic(trafficAround(VHHH, { parked: 60, moving: 10, inbound: 6 }), VHHH)) });
  const quiet = meanEvents({ rateMultipliers: departureTrafficMultipliers(summarizeAirportTraffic(trafficAround(VHHH, { far: 5 }), VHHH)) });
  const cap = OPS_BUDGET.expectedEventsPerFlight.normal;
  for (const run of [off, busy, quiet]) assert.ok(Math.abs(run.mean / cap - 1) < 0.15, `mean ${run.mean}`);
  // Both departure scenarios are boosted and the budget renormalises, so the gain is below the raw 2.2x.
  assert.ok(busy.byId.APT_GATE_CONFLICT > off.byId.APT_GATE_CONFLICT * 1.25, `busy ${busy.byId.APT_GATE_CONFLICT} vs ${off.byId.APT_GATE_CONFLICT}`);
  assert.ok(quiet.byId.APT_GATE_CONFLICT < off.byId.APT_GATE_CONFLICT * 0.6);
});

test('Arrival thinning keeps holding at base x traffic multiplier, and the boost alone changes nothing else', () => {
  const n = 4000;
  const base = meanEvents({}, 'frequent', n).byId.ATC_HOLDING_CONGESTION;
  let boosted = 0;
  let keptBusy = 0;
  let keptUnknown = 0;
  const busyKeep = arrivalKeepProbability(summarizeAirportTraffic(trafficAround(VHHH, { inbound: 7 }), VHHH));
  for (let seed = 1; seed <= n; seed += 1) {
    const events = scheduleOpsEvents({ rng: mulberry32(seed), frequency: 'frequent', flightHours: 1.8, ctx, rateBoost: { ATC_HOLDING_CONGESTION: ARRIVAL_BOOST } });
    const keepRng = mulberry32(seed * 7919);
    for (const e of events.filter((ev) => ev.scenarioId === 'ATC_HOLDING_CONGESTION')) {
      boosted += 1;
      const roll = keepRng();
      if (roll < busyKeep) keptBusy += 1;
      if (roll < 1 / ARRIVAL_BOOST) keptUnknown += 1;
    }
  }
  assert.ok(boosted > base * 1.6, `boost should arm more candidates (${boosted} vs ${base})`);
  // BUSY = 1.6x the base rate; unknown destination = the base rate (within sampling noise).
  assert.ok(Math.abs(keptBusy / (base * 1.6) - 1) < 0.2, `busy kept ${keptBusy} vs ${base * 1.6}`);
  assert.ok(Math.abs(keptUnknown / base - 1) < 0.2, `unknown kept ${keptUnknown} vs ${base}`);
});

function holdingEvent(extra = {}) {
  return {
    id: 'OPS-ATC_HOLDING_CONGESTION-1',
    type: 'OPS_SCENARIO',
    scenarioId: 'ATC_HOLDING_CONGESTION',
    severity: 'minor',
    hook: 'DESCENT',
    triggerProgressPct: 85,
    phase: 'DESCENT',
    preDeparture: false,
    fired: false,
    rolledEffects: { holdMin: 12, fuelPenaltyKg: 350 },
    trafficGate: { boost: ARRIVAL_BOOST, keepRoll: 0.5 },
    ...extra
  };
}

function armMonitor(monitor, events, trafficGate) {
  monitor.arm({
    events,
    flight: { flightNumber: 'CX464', orig: 'HKG', dest: 'TPE', origIcao: 'VHHH', destIcao: 'RCTP', dateStr: '2026-07-15', blockMin: 110 },
    settings: { allowUnknownOps: true },
    trafficGate
  });
}

const descentSample = { timestampMs: 1, lat: 24.5, lon: 120.9, fuelWeightKg: 3000, onGround: false, phase: 'DESCENT', progressPct: 90 };

test('Monitor: a busy destination keeps the holding event and names the traffic in the message', () => {
  const monitor = new IocFlightMonitor();
  armMonitor(monitor, [holdingEvent()], () => ({ keepProbability: 0.9, traffic: { kind: 'arrival', level: 'VERY_BUSY', text: 'TRAFFIC RCTP VERY BUSY: 40 PARKED, 6 TAXIING, 11 INBOUND' } }));
  const result = monitor.ingest(descentSample);
  assert.equal(result.fired.length, 1);
  assert.match(result.messages[0].body, /TRAFFIC RCTP VERY BUSY: 40 PARKED, 6 TAXIING, 11 INBOUND\./);
});

test('Monitor: a quiet destination drops the holding event once and never re-checks it', () => {
  let calls = 0;
  const monitor = new IocFlightMonitor();
  armMonitor(monitor, [holdingEvent()], () => { calls += 1; return { keepProbability: 0.18 }; });
  assert.equal(monitor.ingest(descentSample).fired.length, 0);
  assert.equal(monitor.ingest({ ...descentSample, progressPct: 95 }).fired.length, 0);
  assert.equal(calls, 1);
  assert.equal(monitor.getSnapshot().opsDelayMin, 0);
});

test('Monitor: with no gate or no traffic picture the keep probability is 1 / boost', () => {
  const kept = new IocFlightMonitor();
  armMonitor(kept, [holdingEvent({ trafficGate: { boost: ARRIVAL_BOOST, keepRoll: 0.4 } })], null);
  assert.equal(kept.ingest(descentSample).fired.length, 1); // 0.4 < 1/2.2
  const dropped = new IocFlightMonitor();
  armMonitor(dropped, [holdingEvent({ trafficGate: { boost: ARRIVAL_BOOST, keepRoll: 0.5 } })], () => null);
  assert.equal(dropped.ingest(descentSample).fired.length, 0); // 0.5 >= 1/2.2
});

// ---------------------------------------------------------------------------------------------
// Bridge: arm-time origin picture.
// ---------------------------------------------------------------------------------------------
const profileJson = readProfileJson('cathay-a321neo');

async function startBridge(trafficSource, tmpDir = null) {
  const tmp = tmpDir || await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-traffic-'));
  const profilesDir = path.join(tmp, 'profiles');
  await fs.mkdir(profilesDir, { recursive: true });
  await fs.writeFile(path.join(profilesDir, 'cathay-a321neo.json'), JSON.stringify(profileJson));
  const bridge = createAcarsServer({
    port: 0,
    host: '127.0.0.1',
    careerFilePath: path.join(tmp, 'career.json'),
    profilesDir,
    openflightsDir: path.join(tmp, 'of'),
    enableSimConnect: false,
    trafficSource,
    trafficPollMs: 0
  });
  const info = await bridge.start();
  return { bridge, tmp, base: `http://${info.host}:${info.port}` };
}

async function armFlight(base, extra = {}) {
  const resp = await fetch(`${base}/api/acars/arm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profileId: 'cathay-a321neo',
      flightNumber: 'CX464',
      legId: 'TRAFFIC-1',
      orig: 'HKG',
      origIcao: 'VHHH',
      dest: 'TPE',
      destIcao: 'RCTP',
      scheduledBlockMin: 110,
      aircraftReg: 'B-HPA',
      aircraftType: 'A21N',
      dateStr: '2026-07-15',
      altnIcao: 'VMMC',
      dayNight: 'DAY',
      iocFrequency: 'frequent',
      trafficAwareOps: true,
      ...extra
    })
  });
  assert.equal(resp.status, 200);
  return resp.json();
}

function fakeSource(aircraft) {
  const source = async () => { source.calls += 1; return aircraft; };
  source.calls = 0;
  return source;
}

test('Bridge: busy origin traffic is read once, saved per flight, and reused after a restart', async () => {
  const source = fakeSource(trafficAround(VHHH, { parked: 60, moving: 12, inbound: 8 }));
  const first = await startBridge(source);
  let schedule;
  try {
    const payload = await armFlight(first.base);
    assert.equal(payload.ioc.traffic.reason, 'ready');
    assert.equal(payload.ioc.traffic.level.gate, 'VERY_BUSY');
    assert.ok(payload.ioc.traffic.multipliers.APT_GATE_CONFLICT > 1);
    schedule = JSON.stringify(payload.ioc.events);
    await armFlight(first.base);
    assert.equal(source.calls, 1);
  } finally {
    await first.bridge.close();
  }
  const changed = fakeSource([]);
  const second = await startBridge(changed, first.tmp);
  try {
    const payload = await armFlight(second.base);
    assert.equal(changed.calls, 0, 'a restart reuses the saved origin picture');
    assert.equal(JSON.stringify(payload.ioc.events), schedule);
  } finally {
    await second.bridge.close();
    await fs.rm(first.tmp, { recursive: true, force: true });
  }
});

test('Bridge: setting off, or no traffic in the sim, gives exactly the traffic-unaware schedule', async () => {
  const source = fakeSource([]);
  const { bridge, tmp, base } = await startBridge(source);
  try {
    const off = await armFlight(base, { trafficAwareOps: false });
    assert.equal(source.calls, 0);
    assert.equal(off.ioc.traffic.reason, 'off');
    const empty = await armFlight(base, { legId: 'TRAFFIC-1' });
    assert.equal(source.calls, 1);
    assert.equal(empty.ioc.traffic.reason, 'no-traffic-seen');
    assert.deepEqual(empty.ioc.events, off.ioc.events);
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
