import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readProfileJson } from './helpers.mjs';
import { createAcarsServer } from '../bridge/server.mjs';
import {
  WEATHER_BOOST,
  WEATHER_SCENARIOS,
  normalizeObservation,
  weatherKeepProbability,
  weatherLevel,
  weatherMultipliers,
  weatherText
} from '../engine/weather-conditions.js';
import { IocFlightMonitor } from '../engine/ioc-monitor.js';

const CLEAR = { windKt: 5, windDirDeg: 90, visM: 20000, tempC: 24, precipMask: 2, pressureHpa: 1013, inCloud: false };
const FOG = { windKt: 3, windDirDeg: 180, visM: 400, tempC: 8, precipMask: 2, pressureHpa: 1020, inCloud: true };
const GALE_RAIN = { windKt: 42, windDirDeg: 250, visM: 2500, tempC: 26, precipMask: 4, pressureHpa: 985, inCloud: true };

test('Observation normalises the simulator reading and rejects empty ones', () => {
  assert.equal(normalizeObservation(null), null);
  assert.equal(normalizeObservation({}), null);
  const obs = normalizeObservation(GALE_RAIN);
  assert.equal(obs.precip, 'RAIN');
  assert.equal(normalizeObservation({ ...CLEAR, precipMask: 8 }).precip, 'SNOW');
  assert.equal(normalizeObservation({ ...CLEAR, windDirDeg: -90 }).windDirDeg, 270);
});

test('Null or empty readings are missing data, not zeros', () => {
  assert.equal(normalizeObservation({ windKt: null, visM: null, tempC: null, windDirDeg: null }), null);
  const obs = normalizeObservation({ windKt: 5, visM: null, tempC: null, windDirDeg: '' });
  assert.equal(obs.visM, 99999);
  assert.equal(obs.tempC, null);
  assert.equal(obs.windDirDeg, null);
  assert.equal(weatherLevel('visibility', obs), 'FAIR');
});

test('Visibility text rounds before choosing 10KM+', () => {
  assert.match(weatherText('X', normalizeObservation({ windKt: 5, visM: 9999 })), /VIS 10KM\+/);
  assert.match(weatherText('X', normalizeObservation({ windKt: 5, visM: 9900 })), /VIS 9900M/);
});

test('Storm and cyclone grades use cloud, rain and wind', () => {
  assert.equal(weatherLevel('storm', normalizeObservation({ windKt: 5, precip: 'RAIN', inCloud: true })), 'POOR');
  assert.equal(weatherLevel('storm', normalizeObservation({ windKt: 30, precipMask: 8 })), 'FAIR');
  assert.equal(weatherLevel('cyclone', normalizeObservation({ windKt: 45, precipMask: 2 })), 'POOR');
  assert.equal(weatherLevel('cyclone', normalizeObservation({ windKt: 20, precipMask: 4 })), 'MARGINAL');
});

test('Weather levels grade fog, wind, storm and cyclone from the reading', () => {
  const clear = normalizeObservation(CLEAR);
  const fog = normalizeObservation(FOG);
  const gale = normalizeObservation(GALE_RAIN);
  assert.equal(weatherLevel('visibility', clear), 'FAIR');
  assert.equal(weatherLevel('visibility', fog), 'SEVERE');
  assert.equal(weatherLevel('wind', gale), 'SEVERE');
  assert.equal(weatherLevel('storm', gale), 'SEVERE');
  assert.equal(weatherLevel('storm', clear), 'FAIR');
  assert.equal(weatherLevel('cyclone', gale), 'SEVERE');
  assert.equal(weatherLevel('cyclone', clear), 'FAIR');
  assert.equal(weatherLevel('wind', null), null);
  const mult = weatherMultipliers(gale);
  assert.deepEqual(Object.keys(mult).sort(), Object.keys(WEATHER_SCENARIOS).sort());
  assert.ok(mult.WX_CROSSWIND_WINDSHEAR >= 2 && mult.WX_THUNDERSTORM_CONVECTION >= 2);
  assert.deepEqual(weatherMultipliers(null), {});
});

test('Keep probability follows multiplier / boost and an unknown picture keeps the base rate', () => {
  const fog = normalizeObservation(FOG);
  const clear = normalizeObservation(CLEAR);
  assert.equal(weatherKeepProbability('WX_LOW_VIS_CAT23', fog), 1);
  assert.ok(weatherKeepProbability('WX_LOW_VIS_CAT23', clear) < 1 / WEATHER_BOOST);
  assert.equal(weatherKeepProbability('WX_LOW_VIS_CAT23', null), 1 / WEATHER_BOOST);
  assert.equal(weatherKeepProbability('NOT_WEATHER', fog), 1 / WEATHER_BOOST);
});

test('Weather text reads like an IOC line', () => {
  assert.equal(weatherText('vhhh', normalizeObservation(GALE_RAIN)), 'SIM WX VHHH: WIND 250/42KT, VIS 2500M, RAIN, 26C, QNH 985');
  assert.equal(weatherText('', null), '');
});

function crosswindEvent(extra = {}) {
  return {
    id: 'OPS-WX_CROSSWIND_WINDSHEAR-1',
    type: 'OPS_SCENARIO',
    scenarioId: 'WX_CROSSWIND_WINDSHEAR',
    severity: 'minor',
    hook: 'ARRIVAL',
    triggerProgressPct: 88,
    phase: 'DESCENT',
    preDeparture: false,
    fired: false,
    rolledEffects: {},
    weatherGate: { boost: WEATHER_BOOST, keepRoll: 0.5 },
    ...extra
  };
}
const descent = { timestampMs: 1, lat: 25, lon: 121, fuelWeightKg: 3000, onGround: false, phase: 'DESCENT', progressPct: 92 };
function armWx(monitor, events, weatherGate) {
  monitor.arm({
    events,
    flight: { flightNumber: 'CX464', orig: 'HKG', dest: 'TPE', origIcao: 'VHHH', destIcao: 'RCTP', dateStr: '2026-07-15', blockMin: 110 },
    settings: { allowUnknownOps: true },
    weatherGate
  });
}

test('Monitor: rough weather keeps the arrival event and names the conditions', () => {
  const monitor = new IocFlightMonitor();
  armWx(monitor, [crosswindEvent()], () => ({ keepProbability: 1, weather: { kind: 'wind', level: 'SEVERE', text: 'SIM WX RCTP: WIND 250/42KT, VIS 2500M' } }));
  const result = monitor.ingest(descent);
  assert.equal(result.fired.length, 1);
  assert.match(result.messages[0].body, /SIM WX RCTP: WIND 250\/42KT, VIS 2500M\./);
});

test('Monitor: calm weather drops the arrival event once; no gate result keeps 1 / boost', () => {
  let calls = 0;
  const calm = new IocFlightMonitor();
  armWx(calm, [crosswindEvent()], () => { calls += 1; return { keepProbability: 0.13 }; });
  assert.equal(calm.ingest(descent).fired.length, 0);
  assert.equal(calm.ingest({ ...descent, progressPct: 95 }).fired.length, 0);
  assert.equal(calls, 1);
  const kept = new IocFlightMonitor();
  armWx(kept, [crosswindEvent({ weatherGate: { boost: WEATHER_BOOST, keepRoll: 0.3 } })], () => null);
  assert.equal(kept.ingest(descent).fired.length, 1); // 0.3 < 1/3
  const dropped = new IocFlightMonitor();
  armWx(dropped, [crosswindEvent({ weatherGate: { boost: WEATHER_BOOST, keepRoll: 0.4 } })], null);
  assert.equal(dropped.ingest(descent).fired.length, 0); // 0.4 >= 1/3
});

// ---------------------------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------------------------
const profileJson = readProfileJson('cathay-a321neo');

async function startBridge(weatherSource, tmpDir = null) {
  const tmp = tmpDir || await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-wx-'));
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
    weatherSource,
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
      legId: 'WX-1',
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
      weatherAwareOps: true,
      ...extra
    })
  });
  assert.equal(resp.status, 200);
  return resp.json();
}

function fakeWeather(raw) {
  const source = () => { source.calls += 1; return raw ? { ...raw, atMs: Date.now() } : null; };
  source.calls = 0;
  return source;
}

test('Bridge: origin weather is read once, saved per flight, and reused after a restart', async () => {
  const source = fakeWeather(GALE_RAIN);
  const first = await startBridge(source);
  let schedule;
  try {
    const payload = await armFlight(first.base);
    assert.equal(payload.ioc.weather.reason, 'ready');
    assert.equal(payload.ioc.weather.origin.precip, 'RAIN');
    schedule = JSON.stringify(payload.ioc.events);
    await armFlight(first.base);
    assert.equal(source.calls, 1);
    // Every surviving weather event is either an arrival event waiting for live weather or carries the origin text.
    for (const e of payload.ioc.events.filter((ev) => WEATHER_SCENARIOS[ev.scenarioId])) {
      assert.ok(e.hook === 'ARRIVAL' ? e.weatherGate : /^SIM WX VHHH/.test(e.weather.text));
    }
  } finally {
    await first.bridge.close();
  }
  const second = await startBridge(fakeWeather(null), first.tmp);
  try {
    const payload = await armFlight(second.base);
    assert.equal(JSON.stringify(payload.ioc.events), schedule);
  } finally {
    await second.bridge.close();
    await fs.rm(first.tmp, { recursive: true, force: true });
  }
});

test('Bridge: setting off, or no weather from the sim, gives exactly the weather-unaware schedule', async () => {
  const source = fakeWeather(null);
  const { bridge, tmp, base } = await startBridge(source);
  try {
    const off = await armFlight(base, { weatherAwareOps: false });
    assert.equal(source.calls, 0);
    assert.equal(off.ioc.weather.reason, 'off');
    const none = await armFlight(base, { legId: 'WX-1' });
    assert.equal(source.calls, 1);
    assert.equal(none.ioc.weather.reason, 'simulator-unavailable');
    assert.deepEqual(none.ioc.events, off.ioc.events);
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('Weather: rough origin weather yields more weather events than calm weather over many flights', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-wx-many-'));
  const rough = fakeWeather(GALE_RAIN);
  const calm = fakeWeather(CLEAR);
  const countFor = async (source) => {
    const { bridge, base } = await startBridge(source, path.join(tmp, source === rough ? 'a' : 'b'));
    let n = 0;
    try {
      for (let i = 0; i < 40; i += 1) {
        const payload = await armFlight(base, { legId: `WX-${i}` });
        n += payload.ioc.events.filter((e) => WEATHER_SCENARIOS[e.scenarioId]).length;
      }
    } finally {
      await bridge.close();
    }
    return n;
  };
  const roughCount = await countFor(rough);
  const calmCount = await countFor(calm);
  await fs.rm(tmp, { recursive: true, force: true });
  assert.ok(roughCount > calmCount, `rough ${roughCount} vs calm ${calmCount}`);
});
