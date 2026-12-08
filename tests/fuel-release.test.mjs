import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { FuelReleaseTracker, FUEL_RELEASE_STATUS as S, gsxStateLabel, defaultFuelToleranceKg } from '../engine/fuel-release.js';
import { createAcarsServer } from '../bridge/server.mjs';
import { readProfileJson } from './helpers.mjs';

const SIGN = { releaseId: 'CX-REL-1', flightNumber: 'CX464', profileId: 'cathay-a321neo', aircraftReg: 'B-HPA', plannedFuelKg: 6400, extraFuelKg: 300, finalFuelKg: 6700, signedBy: 'A. WONG' };
const ground = { onGround: true, enginesRunning: false, departed: false };

function feed(tracker, startTs, fuels, extra = {}) {
  let ts = startTs;
  let last;
  for (const fuelKg of fuels) {
    ts += 1000;
    last = tracker.ingest({ ts, fuelKg, gsxRefuelState: null, ...ground, ...extra });
  }
  return { ts, last };
}

test('Fuel release: sign-off validates input and defaults tolerance', () => {
  const t = new FuelReleaseTracker();
  assert.throws(() => t.sign({ ...SIGN, finalFuelKg: 20 }), /between 100 and 200,000/);
  assert.throws(() => t.sign({ ...SIGN, signedBy: '  ' }), /signer name/);
  const snap = t.sign({ ...SIGN, signedBy: 'A.\u0007 WONG' }, { nowMs: 1000 });
  assert.equal(snap.status, S.RELEASED);
  assert.equal(snap.signedBy, 'A.  WONG', 'control characters are stripped');
  assert.equal(snap.toleranceKg, defaultFuelToleranceKg(6700));
  assert.equal(snap.gsx.request.mode, 'manual');
  assert.equal(gsxStateLabel(5), 'In progress');
  assert.equal(gsxStateLabel(0), 'GSX not detected');
  assert.equal(gsxStateLabel(9), 'Unknown (9)');
});

test('Fuel release: refuel to target completes, tracking fuel on board', () => {
  const t = new FuelReleaseTracker({ stableMs: 5000 });
  t.ingest({ ts: 0, fuelKg: 2000, gsxRefuelState: 3, ...ground });
  t.sign(SIGN, { nowMs: 500 });
  assert.equal(t.getSnapshot().status, S.RELEASED);

  t.ingest({ ts: 2000, fuelKg: 2600, gsxRefuelState: 5, ...ground });
  assert.equal(t.status, S.REFUELING);
  t.ingest({ ts: 4000, fuelKg: 4600, gsxRefuelState: 5, ...ground });
  const mid = t.getSnapshot();
  assert.ok(mid.progressPct > 40 && mid.progressPct < 70, `progress ${mid.progressPct}`);
  t.ingest({ ts: 6000, fuelKg: 6700, gsxRefuelState: 5, ...ground });
  assert.equal(t.status, S.REFUELING, 'not complete until fuel has stopped changing');
  const { last } = feed(t, 6000, [6700, 6700, 6700, 6700, 6700, 6700]);
  assert.equal(last.snapshot.status, S.COMPLETE);
  assert.equal(last.snapshot.progressPct, 100);
  assert.equal(last.snapshot.deltaKg, 0);
});

test('Fuel release: GSX completed state finishes immediately when fuel matches', () => {
  const t = new FuelReleaseTracker();
  t.sign(SIGN, { nowMs: 0 });
  t.ingest({ ts: 1000, fuelKg: 3000, gsxRefuelState: 5, ...ground });
  t.ingest({ ts: 2000, fuelKg: 6710, gsxRefuelState: 6, ...ground });
  assert.equal(t.status, S.COMPLETE);
});

test('Fuel release: short load is a discrepancy, then recovers when corrected', () => {
  const t = new FuelReleaseTracker({ stableMs: 3000 });
  t.ingest({ ts: 0, fuelKg: 1000, gsxRefuelState: 3, ...ground });
  t.sign(SIGN, { nowMs: 0 });
  t.ingest({ ts: 1000, fuelKg: 3000, gsxRefuelState: 5, ...ground });
  t.ingest({ ts: 2000, fuelKg: 5400, gsxRefuelState: 5, ...ground });
  feed(t, 2000, [5400, 5400, 5400, 5400]);
  assert.equal(t.status, S.DISCREPANCY);
  assert.equal(t.getSnapshot().deltaKg, -1300);
  assert.match(t.getSnapshot().messages.at(-1), /below the release by 1,300 kg/);

  t.ingest({ ts: 9000, fuelKg: 5900, gsxRefuelState: 5, ...ground });
  assert.equal(t.status, S.REFUELING);
  t.ingest({ ts: 10000, fuelKg: 6720, gsxRefuelState: 5, ...ground });
  feed(t, 10000, [6720, 6720, 6720, 6720]);
  assert.equal(t.status, S.COMPLETE);
});

test('Fuel release: aircraft already at target completes without refuelling, and departure is recorded', () => {
  const t = new FuelReleaseTracker({ stableMs: 3000 });
  t.ingest({ ts: 0, fuelKg: 6690, gsxRefuelState: 3, ...ground });
  t.sign(SIGN, { nowMs: 0 });
  feed(t, 0, [6690, 6690, 6690, 6690, 6690]);
  assert.equal(t.status, S.COMPLETE);
  const out = t.ingest({ ts: 20000, fuelKg: 6650, gsxRefuelState: 6, onGround: true, enginesRunning: true, departed: true });
  assert.equal(out.snapshot.outCheck.ok, true);
  // Frozen after OUT: later burn must not flip the result
  const later = t.ingest({ ts: 90000, fuelKg: 5000, gsxRefuelState: 6, onGround: false, enginesRunning: true, departed: true });
  assert.equal(later.snapshot.outCheck.outFuelKg, 6650);
  assert.equal(later.snapshot.status, S.COMPLETE);

  const short = new FuelReleaseTracker();
  short.sign(SIGN, { nowMs: 0 });
  const dep = short.ingest({ ts: 1000, fuelKg: 4000, gsxRefuelState: 4, onGround: true, enginesRunning: true, departed: true });
  assert.equal(dep.snapshot.outCheck.ok, false);
  assert.equal(dep.snapshot.outCheck.deltaKg, -2700);
});

test('Fuel release: automatic GSX request is sent once, only on the ground with engines off, and its outcome is tracked', () => {
  const t = new FuelReleaseTracker();
  t.sign({ ...SIGN, gsxAuto: true, gsxMenuChoice: 3 }, { nowMs: 0 });
  assert.equal('menuChoice' in t.getSnapshot().gsx.request, false, 'a typed menu number is no longer kept');

  // Engines running: never ask
  assert.deepEqual(t.ingest({ ts: 1000, fuelKg: 2000, gsxRefuelState: 2, onGround: true, enginesRunning: true, departed: false }).actions, []);

  const first = t.ingest({ ts: 2000, fuelKg: 2000, gsxRefuelState: 2, ...ground });
  assert.deepEqual(first.actions, [{ type: 'GSX_REQUEST_REFUEL' }]);
  assert.equal(t.ingest({ ts: 3000, fuelKg: 2000, gsxRefuelState: 2, ...ground }).actions.length, 0, 'sent only once');

  const ack = t.ingest({ ts: 4000, fuelKg: 2000, gsxRefuelState: 4, ...ground });
  assert.equal(ack.snapshot.gsx.request.status, 'acknowledged');

  // No reaction from GSX within the timeout => reported as unconfirmed
  const u = new FuelReleaseTracker();
  u.sign({ ...SIGN, gsxAuto: true, gsxMenuChoice: 3 }, { nowMs: 0 });
  u.ingest({ ts: 1000, fuelKg: 2000, gsxRefuelState: 2, ...ground });
  const timeout = u.ingest({ ts: 30000, fuelKg: 2000, gsxRefuelState: 2, ...ground });
  assert.equal(timeout.snapshot.gsx.request.status, 'unconfirmed');
  assert.match(timeout.snapshot.messages.at(-1), /different service may have been requested/);
  assert.match(timeout.snapshot.messages.at(-1), /request refuelling manually/);

  // The bridge could not find the Refuelling line: nothing was requested, pilot is told to do it by hand
  const f = new FuelReleaseTracker();
  f.sign({ ...SIGN, gsxAuto: true }, { nowMs: 0 });
  f.ingest({ ts: 1000, fuelKg: 2000, gsxRefuelState: 2, ...ground });
  f.reportGsxRequest({ ok: false, reason: 'no refuelling line in the GSX menu right now' });
  assert.equal(f.getSnapshot().gsx.request.status, 'unavailable');
  assert.match(f.getSnapshot().messages.at(-1), /no refuelling line.*request refuelling manually/);

  // A successful menu press keeps waiting for GSX's own acknowledgement
  const ok = new FuelReleaseTracker();
  ok.sign({ ...SIGN, gsxAuto: true }, { nowMs: 0 });
  ok.ingest({ ts: 1000, fuelKg: 2000, gsxRefuelState: 2, ...ground });
  ok.reportGsxRequest({ ok: true, choice: 2, label: 'Request Refueling' });
  assert.equal(ok.getSnapshot().gsx.request.status, 'sent');
  assert.match(ok.getSnapshot().messages.at(-1), /Selected "Request Refueling"/);

  // GSX not installed (state 0/null): no request, falls back to manual
  const n = new FuelReleaseTracker();
  n.sign({ ...SIGN, gsxAuto: true, gsxMenuChoice: 3 }, { nowMs: 0 });
  const none = n.ingest({ ts: 1000, fuelKg: 2000, gsxRefuelState: null, ...ground });
  assert.deepEqual(none.actions, []);
  assert.equal(none.snapshot.gsx.request.status, 'unavailable');
});

test('Fuel release API: sign, validate, simulate a GSX refuel to completion and cancel', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-fuel-'));
  const profilesDir = path.join(tmp, 'profiles');
  await fs.mkdir(profilesDir);
  await fs.writeFile(path.join(profilesDir, 'cathay-a321neo.json'), JSON.stringify(readProfileJson('cathay-a321neo')));
  const bridge = createAcarsServer({ port: 0, host: '127.0.0.1', careerFilePath: path.join(tmp, 'c.json'), profilesDir, openflightsDir: path.join(tmp, 'of'), enableSimConnect: false });
  const info = await bridge.start();
  const base = `http://${info.host}:${info.port}`;
  const post = async (url, body, headers = {}) => {
    const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  try {
    assert.equal((await post('/api/fuel-release/sign', { ...SIGN, finalFuelKg: 5 })).status, 400);
    assert.equal((await post('/api/fuel-release/sign', SIGN, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await post('/api/fuel-release/simulate', {})).status, 409, 'cannot simulate before signing');

    const signed = await post('/api/fuel-release/sign', { ...SIGN, simulated: true });
    assert.equal(signed.status, 200);
    assert.equal(signed.json.fuelRelease.status, 'RELEASED');
    assert.equal(signed.json.fuelRelease.simulated, false, 'clients cannot mark a release as simulated');

    assert.equal((await post('/api/fuel-release/simulate', {})).status, 200);
    let snap;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      snap = (await (await fetch(`${base}/api/fuel-release`)).json()).fuelRelease;
      if (snap.status === 'COMPLETE') break;
    }
    assert.equal(snap.status, 'COMPLETE');
    assert.equal(snap.fuelOnBoardKg, 6700);
    assert.equal(snap.simulated, true);

    const cancelled = await post('/api/fuel-release/cancel', {});
    assert.equal(cancelled.json.fuelRelease.status, 'NONE');
    assert.equal(bridge.fuelRelease.isActive(), false);
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
