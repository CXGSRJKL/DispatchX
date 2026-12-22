import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadProfile, readProfileJson } from './helpers.mjs';
import {
  makeMessage, pushMessages, unreadCount, markRead, hasMessage, OPS_MESSAGE_CAP,
  rankDiversionAirports, detectFuelDeviation, FuelLeakSimulator, stubFuelPriceMessage
} from '../engine/ioc.js';
import { SimConnectClient } from '../bridge/simconnect-client.mjs';
import { createAcarsServer } from '../bridge/server.mjs';

const profile = loadProfile('cathay-a321neo');

test('Inbox: message factory upper-cases the telex body, de-duplicates keys and caps at 100', () => {
  const msg = makeMessage({ source: 'IOC', severity: 'CRITICAL', title: 'Medical', body: 'divert to rcss 45 nm eta 7 min', reg: 'B-HPA', dateStr: '2026-12-06' });
  assert.equal(msg.body, 'DIVERT TO RCSS 45 NM ETA 7 MIN');
  assert.equal(msg.severity, 'CRITICAL');
  assert.equal(msg.read, false);
  assert.match(msg.id, /^MSG-/);

  const keyed = makeMessage({ source: 'MX', severity: 'ADVISORY', title: 'Deferred', body: 'x', key: 'release:deferred' });
  let inbox = pushMessages([], [keyed]);
  assert.equal(inbox.length, 1);
  assert.equal(hasMessage(inbox, keyed), true);
  inbox = pushMessages(inbox, [keyed, { ...keyed, body: 'Y' }]);
  assert.equal(inbox.length, 1, 'same key is ignored');

  assert.equal(unreadCount(inbox), 1);
  const read = markRead(inbox, keyed.id);
  assert.equal(unreadCount(read), 0);
  assert.equal(read[0].read, true);

  const stub = stubFuelPriceMessage({ reg: 'B-HPA', dateStr: '2026-12-06', asOf: '2026-11-01' });
  assert.equal(stub.severity, 'WARNING');
  assert.equal(stub.key, 'fuel-price-stub');
  assert.match(stub.body, /STUB/);
  assert.equal(pushMessages(pushMessages([], [stub]), [stub]).length, 1, 'only one placeholder warning');
});

test('Inbox: newest first and capped at the ring-buffer size', () => {
  const messages = Array.from({ length: OPS_MESSAGE_CAP + 5 }, (_, i) => makeMessage({
    title: `T${i}`, body: `B${i}`, id: `ID-${i}`, key: `K-${i}`
  }));
  const inbox = pushMessages([], messages);
  assert.equal(inbox.length, OPS_MESSAGE_CAP);
  assert.equal(inbox[0].id, `ID-${OPS_MESSAGE_CAP + 4}`, 'last incoming is newest');
  assert.equal(inbox.at(-1).id, 'ID-5', 'oldest messages fall off');
});

test('Diversion ranking excludes short-runway, unknown and behind-the-aircraft airports', () => {
  const airports = {
    RCTP: { iata: 'TPE', icao: 'RCTP', lat: 25.0777, lon: 121.2328, city: 'Taipei' },
    RCSS: { iata: 'TSA', icao: 'RCSS', lat: 25.0694, lon: 121.5519, city: 'Taipei Songshan' },
    SHORT: { iata: 'SHT', icao: 'SHORT', lat: 24.9, lon: 121.0, city: 'Short' },
    UNK: { iata: 'UNK', icao: 'UNK', lat: 24.8, lon: 120.8, city: 'Unknown' },
    BEHIND: { iata: 'BHD', icao: 'BEHIND', lat: 18, lon: 115, city: 'Behind' }
  };
  const airportOps = {
    RCTP: { longestRunwayM: 3800, arffCategory: 9 },
    RCSS: { longestRunwayM: 2605, arffCategory: 7 },
    SHORT: { longestRunwayM: 1200, arffCategory: 4 },
    BEHIND: { longestRunwayM: 3000, arffCategory: 6 }
  };
  const args = {
    position: { lat: 21, lon: 118 },
    destination: airports.RCTP,
    fuelOnBoardKg: 6000,
    burnKgPerHr: 2400,
    airports,
    airportOps,
    minRunwayM: 1800,
    allowUnknownOps: false,
    severity: 'severe'
  };
  const severe = rankDiversionAirports(args);
  assert.equal(severe.recommendation, 'DIVERT');
  assert.equal(severe.divertTo.icao, 'RCSS');
  assert.ok(severe.candidates.every((c) => c.icao !== 'SHORT' && c.icao !== 'UNK' && c.icao !== 'BEHIND'));
  assert.ok(severe.reasons.some((r) => /BELOW 1800 M/.test(r)));
  assert.ok(severe.reasons.some((r) => /WITHOUT OPS DATA/.test(r)));
  assert.ok(severe.reasons.some((r) => /BEHIND/.test(r)));
  assert.ok(Number.isFinite(severe.continueEtaMin));

  const unknownAllowed = rankDiversionAirports({ ...args, allowUnknownOps: true });
  assert.ok(unknownAllowed.candidates.some((c) => c.icao === 'UNK'));

  const minor = rankDiversionAirports({ ...args, severity: 'minor' });
  assert.equal(minor.recommendation, 'CONTINUE');

  const none = rankDiversionAirports({ ...args, airports: {}, airportOps: {} });
  assert.equal(none.divertTo, null);
  assert.equal(none.recommendation, 'CONTINUE');
});

test('Fuel deviation: normal burn is not flagged; sustained excess is detected', () => {
  const at = (min, fuelWeightKg) => ({ timestampMs: min * 60000, fuelWeightKg });
  const normal = detectFuelDeviation({
    samples: [at(0, 10000), at(1, 9960), at(2, 9920), at(3, 9880)],
    expectedBurnKgPerHr: 2400,
    thresholdKgPerHr: 400
  });
  assert.equal(normal.detected, false);
  assert.equal(normal.consecutive, 0);

  const deviating = detectFuelDeviation({
    samples: [at(0, 10000), at(1, 9800), at(2, 9600), at(3, 9400)],
    expectedBurnKgPerHr: 2400,
    thresholdKgPerHr: 400
  });
  assert.equal(deviating.detected, true);
  assert.ok(deviating.consecutive >= 3);
  assert.ok(deviating.excessKgPerHr > 400);

  const once = detectFuelDeviation({
    samples: [at(0, 10000), at(1, 9800), at(2, 9600)],
    expectedBurnKgPerHr: 2400,
    thresholdKgPerHr: 400
  });
  assert.equal(once.detected, false, 'needs three consecutive intervals');
});

test('Fuel leak simulator produces the configured kg per minute', () => {
  const sim = new FuelLeakSimulator({ now: () => 0 });
  sim.start({ rateKgPerMin: 6, severity: 'moderate', atMs: 0 });
  assert.equal(sim.tick(60000), 6);
  assert.equal(sim.tick(90000), 3);
  assert.equal(sim.getSnapshot().totalKg, 9);
  sim.stop();
  assert.equal(sim.tick(120000), 0);
});

test('applyFuelLeak is a no-op when the simulator is not connected', () => {
  const client = new SimConnectClient();
  assert.equal(client.applyFuelLeak(500), false);
});

async function withBridge(fn) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-ioc-'));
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
  try {
    await fn({ base: `http://${info.host}:${info.port}`, bridge });
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

test('Bridge: practice IOC event produces an SSE ioc event, ack marks it read, cross-origin POST is blocked', async () => {
  await withBridge(async ({ base, bridge }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const stream = await fetch(`${base}/api/acars/stream`, { signal: controller.signal });
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const waitForIoc = async () => {
      for (let i = 0; i < 40; i += 1) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const idx = buffer.indexOf('event: ioc');
        if (idx >= 0) {
          const rest = buffer.slice(idx);
          const dataLine = rest.split('\n').find((l) => l.startsWith('data: '));
          if (dataLine) return JSON.parse(dataLine.slice(6));
        }
      }
      throw new Error('no ioc SSE event received');
    };

    const pending = waitForIoc();
    const resp = await fetch(`${base}/api/ioc/test-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'MEDICAL', severity: 'severe' })
    });
    assert.equal(resp.status, 200);
    const eventPayload = await pending;
    assert.equal(Array.isArray(eventPayload.messages), true);
    assert.ok(eventPayload.messages.length >= 1);
    const message = eventPayload.messages[0];
    assert.equal(message.body, message.body.toUpperCase());
    assert.match(message.body, /MEDICAL EMERGENCY/);
    assert.ok(message.id);

    const snapshot = bridge.ioc.getSnapshot();
    assert.ok(snapshot.fired.some((e) => e.type === 'MEDICAL'));

    const ack = await fetch(`${base}/api/ioc/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [message.id] })
    });
    assert.equal(ack.status, 200);
    const acked = bridge.ioc.getSnapshot().messages.find((m) => m.id === message.id);
    assert.equal(acked.read, true);

    const blocked = await fetch(`${base}/api/ioc/test-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ type: 'MEDICAL' })
    });
    assert.equal(blocked.status, 403);
    clearTimeout(timer);
    controller.abort();
  });
});

test('Career: old saves load with IOC defaults and a PIREP can carry tankering and IOC outcomes', async () => {
  const { createDefaultCareerState, importCareerJson, recordCompletedFlight } = await import('../engine/career.js');
  const legacy = createDefaultCareerState('2026-12-06', profile);
  delete legacy.opsMessages;
  delete legacy.careerStats.tankerSavingsUsd;
  delete legacy.appliedOpsEventIds;
  legacy.fleetState = legacy.fleetState.map(({ aogUntilDate, ...rest }) => rest);
  const imported = importCareerJson(legacy, profile);
  assert.deepEqual(imported.opsMessages, []);
  assert.equal(imported.careerStats.tankerSavingsUsd, 0);
  assert.deepEqual(imported.appliedOpsEventIds, []);
  assert.equal(imported.fleetState[0].aogUntilDate, null);

  const state = { ...imported, pilot: { ...imported.pilot, engineeringMode: 'automatic', defectFrequency: 'off' } };
  const reg = state.fleetState[0].reg;
  const after = recordCompletedFlight(state, {
    legId: 'IOC-LEG-1',
    dateStr: '2026-12-06',
    flightNumber: 'CX464',
    orig: 'HKG',
    dest: 'TPE',
    destIcao: 'RCTP',
    aircraftReg: reg,
    variantCode: state.fleetState[0].variant,
    actualBlockMin: 120,
    tankerFuelKg: 1200,
    tankerSavingUsd: 42.5,
    iocEvents: [{ type: 'MEDICAL', severity: 'severe', outcome: 'DIVERTED' }],
    divertReason: 'MEDICAL',
    diverted: true,
    onTime: true
  }, profile, { rng: () => 0.99 });
  assert.equal(after.logbook[0].tankerFuelKg, 1200);
  assert.equal(after.logbook[0].tankerSavingUsd, 42.5);
  assert.equal(after.careerStats.tankerSavingsUsd, 42.5);
  assert.deepEqual(after.logbook[0].iocEvents, [{ type: 'MEDICAL', severity: 'severe', outcome: 'DIVERTED' }]);
  assert.equal(after.logbook[0].divertReason, 'MEDICAL');
  assert.equal(after.logbook[0].onTime, false, 'a medical diversion is not on time');
});

test('setHidden hides and restores without deleting, and keeps unacknowledged CRITICAL messages', async () => {
  const { setHidden } = await import('../engine/ioc.js');
  const list = [{ id: 'a', severity: 'INFO', read: false }, { id: 'b', severity: 'CRITICAL', read: false }];
  const hidden = setHidden(list, ['a', 'b']);
  assert.equal(hidden.length, 2);
  assert.equal(hidden[0].hidden, true);
  assert.equal(hidden[0].read, true);
  assert.notEqual(hidden[1].hidden, true);
  assert.equal(setHidden(hidden, 'a', false)[0].hidden, false);
});

test('formatTelex lays a message out as ACARS telex and lists each effect once', async () => {
  const { formatTelex } = await import('../engine/ioc.js');
  const effectsText = 'DEPARTURE DELAY 10 MIN · LOAD ADJUSTMENT: PAX -2 PCT (ADVICE)';
  const text = formatTelex({
    source: 'IOC', flight: 'CX464', reg: 'B-HPT', dateStr: '2026-12-22',
    body: `OCC LOAD: LMC ISSUED FOR CX464. REVISED ZFW/MAC SENT. ${effectsText}`,
    meta: { effectsText }
  });
  assert.equal(text, [
    'FM IOC\nTO CX464 / B-HPT\nDT 22DEC26',
    'OCC LOAD: LMC ISSUED FOR CX464.\nREVISED ZFW/MAC SENT.',
    'DEPARTURE DELAY 10 MIN\nLOAD ADJUSTMENT: PAX -2 PCT (ADVICE)',
    'END'
  ].join('\n\n'));
});
