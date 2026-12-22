import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadProfile, readProfileJson } from './helpers.mjs';
import { ACARS_PHASES, AcarsFlightTracker } from '../engine/acars-tracker.js';
import { createAcarsServer } from '../bridge/server.mjs';

const profile = loadProfile('cathay-a321neo');
const HKG = profile.airports.HKG;
const TPE = profile.airports.TPE;
const KHH = profile.airports.KHH;

const FLIGHT_CTX = {
  profileId: 'cathay-a321neo',
  legId: 'LEG-CX464-20261206',
  flightNumber: 'CX464',
  orig: 'HKG',
  origIcao: 'VHHH',
  dest: 'TPE',
  destIcao: 'RCTP',
  scheduledBlockMin: 110,
  aircraftReg: 'B-HQD',
  variantCode: '32P',
  paxCount: 182,
  freightKg: 2400,
  loadFactorPct: 93,
  dateStr: '2026-12-06'
};
// Direct tracker use supplies the airport table itself; the bridge resolves it from profileId
const TRACKER_CTX = { ...FLIGHT_CTX, airports: profile.airports };

test('AcarsFlightTracker tracks full OOOI flight, captures pre-contact landing rate, protects hold-short, and emits PIREP', () => {
  const tracker = new AcarsFlightTracker();
  const baseMs = Date.UTC(2026, 11, 6, 4, 0, 0);

  let snap = tracker.arm(TRACKER_CTX);
  assert.equal(snap.phase, ACARS_PHASES.PREFLIGHT);

  // At gate with brake set: stays PREFLIGHT
  let res = tracker.ingestTelemetry({
    timestampMs: baseMs,
    lat: HKG.lat,
    lon: HKG.lon,
    altFt: 28,
    aglFt: 0,
    gsKt: 0,
    vsFpm: 0,
    onGround: true,
    parkingBrake: true,
    enginesRunning: false,
    fuelWeightKg: 8200
  });
  assert.equal(res.state.phase, ACARS_PHASES.PREFLIGHT);
  assert.equal(res.state.oooi.outMs, null);

  // Brake released & engines running -> OUT / TAXI_OUT
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 2 * 60_000,
    lat: HKG.lat,
    lon: HKG.lon,
    altFt: 28,
    aglFt: 0,
    gsKt: 6,
    vsFpm: 0,
    onGround: true,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 8140
  });
  assert.equal(res.state.phase, ACARS_PHASES.TAXI_OUT);
  assert.equal(res.state.oooi.outMs, baseMs + 2 * 60_000);
  assert.equal(res.state.fuel.outKg, 8140);

  // Single airborne tick stays TAXI_OUT (2-tick debounce)
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 10 * 60_000,
    lat: HKG.lat + 0.02,
    lon: HKG.lon + 0.03,
    altFt: 120,
    aglFt: 90,
    gsKt: 148,
    vsFpm: 1650,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 7980
  });
  assert.equal(res.state.phase, ACARS_PHASES.TAXI_OUT);
  assert.equal(res.state.oooi.offMs, null);

  // Second airborne tick -> OFF / CLIMB
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 10 * 60_000 + 2000,
    lat: HKG.lat + 0.03,
    lon: HKG.lon + 0.05,
    altFt: 350,
    aglFt: 320,
    gsKt: 162,
    vsFpm: 2200,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 7960
  });
  assert.equal(res.state.phase, ACARS_PHASES.CLIMB);
  assert.equal(res.state.oooi.offMs, baseMs + 10 * 60_000 + 2000);
  assert.equal(res.state.fuel.offKg, 7960);

  // Level at cruise -> CRUISE
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 35 * 60_000,
    lat: (HKG.lat + TPE.lat) / 2,
    lon: (HKG.lon + TPE.lon) / 2,
    altFt: 35000,
    aglFt: 35000,
    gsKt: 455,
    vsFpm: 0,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 6400
  });
  assert.equal(res.state.phase, ACARS_PHASES.CRUISE);

  // Initial descent -> DESCENT
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 68 * 60_000,
    lat: TPE.lat - 0.5,
    lon: TPE.lon - 0.8,
    altFt: 24000,
    aglFt: 23800,
    gsKt: 410,
    vsFpm: -1800,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4950
  });
  assert.equal(res.state.phase, ACARS_PHASES.DESCENT);

  // Inside 25 NM & < 4500 AGL -> APPROACH (capture pre-contact flare VS -165 fpm)
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 88 * 60_000,
    lat: TPE.lat - 0.05,
    lon: TPE.lon - 0.05,
    altFt: 1200,
    aglFt: 1100,
    gsKt: 138,
    vsFpm: -650,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4480
  });
  assert.equal(res.state.phase, ACARS_PHASES.APPROACH);

  tracker.ingestTelemetry({
    timestampMs: baseMs + 89 * 60_000 + 55_000,
    lat: TPE.lat - 0.005,
    lon: TPE.lon - 0.005,
    altFt: 135,
    aglFt: 35,
    gsKt: 133,
    vsFpm: -165,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4445
  });

  tracker.ingestTelemetry({
    timestampMs: baseMs + 90 * 60_000,
    lat: TPE.lat,
    lon: TPE.lon,
    altFt: 115,
    aglFt: 15,
    gsKt: 130,
    vsFpm: -155,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4440
  });

  // MSFS reports vsFpm = 0 on the exact touchdown tick: tracker uses pre-contact -165 fpm
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 90 * 60_000 + 2000,
    lat: TPE.lat,
    lon: TPE.lon,
    altFt: 100,
    aglFt: 0,
    gsKt: 125,
    vsFpm: 0,
    onGround: true,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4435
  });
  assert.equal(res.state.phase, ACARS_PHASES.TAXI_IN);
  assert.equal(res.state.landingRateFpm, -165);
  assert.equal(res.state.landedAtDestination, true);
  assert.equal(res.state.oooi.onMs, baseMs + 90 * 60_000 + 2000);

  // Brief soft bounce within 12s does NOT overwrite firmer -165 fpm
  tracker.ingestTelemetry({
    timestampMs: baseMs + 90 * 60_000 + 5000,
    lat: TPE.lat,
    lon: TPE.lon,
    altFt: 108,
    aglFt: 8,
    gsKt: 115,
    vsFpm: -90,
    onGround: false,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4432
  });
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 90 * 60_000 + 7000,
    lat: TPE.lat,
    lon: TPE.lon,
    altFt: 100,
    aglFt: 0,
    gsKt: 95,
    vsFpm: 0,
    onGround: true,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4430
  });
  assert.equal(res.state.landingRateFpm, -165);

  // Hold-short stop (gsKt: 0 with engines still running) must NOT end flight early
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 93 * 60_000,
    lat: TPE.lat,
    lon: TPE.lon,
    altFt: 100,
    aglFt: 0,
    gsKt: 0,
    vsFpm: 0,
    onGround: true,
    parkingBrake: false,
    enginesRunning: true,
    fuelWeightKg: 4380
  });
  assert.equal(res.state.phase, ACARS_PHASES.TAXI_IN);
  assert.equal(res.justCompletedPirep, null);

  // At gate, engines shut down, stationary -> ON_BLOCKS & completed PIREP
  res = tracker.ingestTelemetry({
    timestampMs: baseMs + 98 * 60_000,
    lat: TPE.lat,
    lon: TPE.lon,
    altFt: 100,
    aglFt: 0,
    gsKt: 0,
    vsFpm: 0,
    onGround: true,
    parkingBrake: true,
    enginesRunning: false,
    fuelWeightKg: 4310
  });
  assert.equal(res.state.phase, ACARS_PHASES.ON_BLOCKS);
  assert.ok(res.justCompletedPirep);
  assert.equal(res.justCompletedPirep.legId, FLIGHT_CTX.legId);
  assert.equal(res.justCompletedPirep.actualBlockMin, 96);
  assert.equal(res.justCompletedPirep.airTimeMin, 80);
  assert.equal(res.justCompletedPirep.fuelBurnKg, 8140 - 4310);
  assert.equal(res.justCompletedPirep.landingRateFpm, -165);
  assert.equal(res.justCompletedPirep.onTime, true);
  assert.equal(res.justCompletedPirep.diverted, false);
  assert.equal(res.justCompletedPirep.source, 'MSFS_ACARS');
  assert.ok(res.justCompletedPirep.oooi.outIso && res.justCompletedPirep.oooi.inIso);
});

test('AcarsFlightTracker captures firmer bounce rate and flags airport diversions', () => {
  const tracker = new AcarsFlightTracker();
  const baseMs = Date.UTC(2026, 11, 6, 8, 0, 0);
  tracker.arm(TRACKER_CTX);

  // Push / Taxi Out -> Airborne
  tracker.ingestTelemetry({ timestampMs: baseMs, lat: HKG.lat, lon: HKG.lon, altFt: 28, aglFt: 0, gsKt: 8, vsFpm: 0, onGround: true, parkingBrake: false, enginesRunning: true, fuelWeightKg: 8000 });
  tracker.ingestTelemetry({ timestampMs: baseMs + 60_000, lat: HKG.lat, lon: HKG.lon, altFt: 150, aglFt: 120, gsKt: 150, vsFpm: 1800, onGround: false, parkingBrake: false, enginesRunning: true, fuelWeightKg: 7900 });
  tracker.ingestTelemetry({ timestampMs: baseMs + 62_000, lat: HKG.lat, lon: HKG.lon, altFt: 400, aglFt: 370, gsKt: 165, vsFpm: 2000, onGround: false, parkingBrake: false, enginesRunning: true, fuelWeightKg: 7880 });

  // Approach & land at Kaohsiung (KHH) instead of Taipei (TPE)
  tracker.ingestTelemetry({ timestampMs: baseMs + 60 * 60_000, lat: KHH.lat, lon: KHH.lon, altFt: 120, aglFt: 90, gsKt: 132, vsFpm: -110, onGround: false, parkingBrake: false, enginesRunning: true, fuelWeightKg: 5100 });
  let res = tracker.ingestTelemetry({ timestampMs: baseMs + 60 * 60_000 + 2000, lat: KHH.lat, lon: KHH.lon, altFt: 31, aglFt: 0, gsKt: 120, vsFpm: 0, onGround: true, parkingBrake: false, enginesRunning: true, fuelWeightKg: 5095 });
  assert.equal(res.state.landingRateFpm, -110);
  assert.equal(res.state.landedAtDestination, false);

  // Firmer second contact (-240 fpm) within 12s bounce window replaces -110 fpm
  tracker.ingestTelemetry({ timestampMs: baseMs + 60 * 60_000 + 5000, lat: KHH.lat, lon: KHH.lon, altFt: 45, aglFt: 14, gsKt: 112, vsFpm: -240, onGround: false, parkingBrake: false, enginesRunning: true, fuelWeightKg: 5092 });
  res = tracker.ingestTelemetry({ timestampMs: baseMs + 60 * 60_000 + 7000, lat: KHH.lat, lon: KHH.lon, altFt: 31, aglFt: 0, gsKt: 88, vsFpm: 0, onGround: true, parkingBrake: false, enginesRunning: true, fuelWeightKg: 5090 });
  assert.equal(res.state.landingRateFpm, -240);

  // Engine shutdown at KHH
  res = tracker.ingestTelemetry({ timestampMs: baseMs + 65 * 60_000, lat: KHH.lat, lon: KHH.lon, altFt: 31, aglFt: 0, gsKt: 0, vsFpm: 0, onGround: true, parkingBrake: true, enginesRunning: false, fuelWeightKg: 5020 });
  assert.equal(res.state.phase, ACARS_PHASES.ON_BLOCKS);
  assert.ok(res.justCompletedPirep);
  assert.equal(res.justCompletedPirep.diverted, true);
  assert.equal(res.justCompletedPirep.destIcao, 'RCKH');
  assert.equal(res.justCompletedPirep.landingRateFpm, -240);
  assert.match(res.justCompletedPirep.remarks, /DIVERTED/);
});

test('ACARS Bridge HTTP/SSE server streams demo OOOI PIREP, proxies SimBrief, and persists career state', async () => {
  const careerFile = path.join(os.tmpdir(), `dispatchx-career-test-${Date.now()}.json`);
  const bridge = createAcarsServer({
    port: 0,
    host: '127.0.0.1',
    careerFilePath: careerFile,
    enableSimConnect: false,
    simbriefFetcher: async ({ username, userid }) => ({
      callsign: 'CPA464',
      orig: 'VHHH',
      dest: 'RCTP',
      route: 'ENVAR M750 DADON',
      cruiseFl: 'FL350',
      costIndex: '25',
      avgWind: '260/32KT',
      blockFuelKg: 7650,
      queriedBy: username || userid
    })
  });

  const sseAbort = new AbortController();

  try {
    const info = await bridge.start();
    const baseUrl = `http://${info.host}:${info.port}`;

    // 1. Static index page
    const indexResp = await fetch(`${baseUrl}/`);
    assert.equal(indexResp.status, 200);
    const indexHtml = await indexResp.text();
    assert.match(indexHtml, /DispatchX/);

    // 2. ACARS initial status
    const statusResp = await fetch(`${baseUrl}/api/acars/status`);
    assert.equal(statusResp.status, 200);
    const statusJson = await statusResp.json();
    assert.equal(statusJson.bridgeOnline, true);
    assert.equal(statusJson.tracker.phase, ACARS_PHASES.IDLE);

    // 3. Arm flight
    const armResp = await fetch(`${baseUrl}/api/acars/arm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(FLIGHT_CTX)
    });
    assert.equal(armResp.status, 200);
    const armJson = await armResp.json();
    assert.equal(armJson.tracker.phase, ACARS_PHASES.PREFLIGHT);

    // 4. Open SSE stream & run accelerated demo flight
    const sseResp = await fetch(`${baseUrl}/api/acars/stream`, { signal: sseAbort.signal });
    assert.equal(sseResp.status, 200);
    assert.match(sseResp.headers.get('content-type') || '', /text\/event-stream/);

    const demoResp = await fetch(`${baseUrl}/api/acars/demo/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tickMs: 10, flightContext: FLIGHT_CTX })
    });
    assert.equal(demoResp.status, 200);

    const reader = sseResp.body.getReader();
    const decoder = new TextDecoder();
    let rawStream = '';
    let pirepPayload = null;
    const deadline = Date.now() + 8000;

    while (Date.now() < deadline && !pirepPayload) {
      const { value, done } = await reader.read();
      if (done) break;
      rawStream += decoder.decode(value, { stream: true });
      const frames = rawStream.split('\n\n');
      rawStream = frames.pop() || '';
      for (const frame of frames) {
        if (frame.includes('event: pirep')) {
          const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
          if (dataLine) pirepPayload = JSON.parse(dataLine.slice(6));
        }
      }
    }
    sseAbort.abort();

    assert.ok(pirepPayload, 'Expected SSE pirep event from accelerated demo flight');
    assert.ok(pirepPayload.completedPirep);
    assert.equal(pirepPayload.completedPirep.source, 'MSFS_ACARS_DEMO');
    assert.equal(pirepPayload.completedPirep.flightNumber, 'CX464');
    assert.ok(pirepPayload.completedPirep.oooi.outIso);
    assert.ok(pirepPayload.completedPirep.oooi.offIso);
    assert.ok(pirepPayload.completedPirep.oooi.onIso);
    assert.ok(pirepPayload.completedPirep.oooi.inIso);
    assert.ok(pirepPayload.completedPirep.landingRateFpm <= -30);

    // 5. SimBrief proxy & validation
    const sbMissing = await fetch(`${baseUrl}/api/simbrief`);
    assert.equal(sbMissing.status, 400);
    const sbResp = await fetch(`${baseUrl}/api/simbrief?username=cathaytest`);
    assert.equal(sbResp.status, 200);
    const sbJson = await sbResp.json();
    assert.equal(sbJson.callsign, 'CPA464');
    assert.equal(sbJson.queriedBy, 'cathaytest');

    // 6. Career state persistence round-trip
    const initialCareer = await (await fetch(`${baseUrl}/api/career`)).json();
    assert.equal(initialCareer.exists, false);

    const sampleCareer = {
      version: 1,
      pilot: { name: 'A. WONG', staffId: 'CX84210' },
      careerStats: { totalBlockMin: 96, totalHours: 1.6, sectorsFlown: 1 },
      logbook: [pirepPayload.completedPirep]
    };
    const postCareerResp = await fetch(`${baseUrl}/api/career`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleCareer)
    });
    assert.equal(postCareerResp.status, 200);

    const savedCareer = await (await fetch(`${baseUrl}/api/career`)).json();
    assert.equal(savedCareer.exists, true);
    assert.equal(savedCareer.state.careerStats.sectorsFlown, 1);
    assert.equal(savedCareer.state.logbook[0].flightNumber, 'CX464');
  } finally {
    sseAbort.abort();
    await bridge.close();
    await fs.rm(careerFile, { force: true });
  }
});

test('SimBrief OFP time is read as ISO text or Unix seconds, and never throws', async () => {
  const { normalizeSimBriefPayload } = await import('../bridge/server.mjs');
  const at = (time_generated) => normalizeSimBriefPayload({ params: { time_generated } }).ofpTime;
  assert.equal(at('2026-12-22T09:45:03Z'), '2026-12-22T09:45:03.000Z');
  assert.equal(at('1797932703'), new Date(1797932703000).toISOString());
  assert.equal(at({}), null);
  assert.equal(at(undefined), null);
});
