import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createAcarsServer } from '../bridge/server.mjs';
import { readProfileJson } from './helpers.mjs';

async function withBridge(options, fn) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-ipad-test-'));
  const profilesDir = path.join(tmp, 'profiles');
  await fs.mkdir(profilesDir);
  await fs.writeFile(path.join(profilesDir, 'cathay-a321neo.json'), JSON.stringify(readProfileJson('cathay-a321neo')));
  const bridge = createAcarsServer({
    port: 0,
    host: '127.0.0.1',
    careerFilePath: path.join(tmp, 'career.json'),
    profilesDir,
    openflightsDir: path.join(tmp, 'openflights'),
    enableSimConnect: false,
    ...options
  });
  const info = await bridge.start();
  const base = `http://127.0.0.1:${info.port}`;
  const call = async (method, url, body, headers = {}) => {
    const resp = await fetch(`${base}${url}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: resp.status, json, text, headers: resp.headers };
  };
  try {
    await fn({ base, call, bridge });
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

const remoteIpad = { ipadMode: true, ipadCode: '123456', simulateRemoteDevice: true };

test('iPad mode: a remote device gets no data until it enters the code, and wrong guesses lock it out', async () => {
  await withBridge(remoteIpad, async ({ call }) => {
    const entry = await call('GET', '/');
    assert.equal(entry.status, 200);
    assert.match(entry.text, /Enter the DispatchX code/, 'entry page asks for the code');
    assert.doesNotMatch(entry.text, /app-shell/, 'the app itself is not served yet');

    const career = await call('GET', '/api/career');
    assert.equal(career.status, 401);
    assert.equal(career.json?.state, undefined, 'no career data leaks');
    assert.equal((await call('GET', '/api/profiles')).status, 401);
    assert.equal((await call('POST', '/api/career', { version: 2, careers: {} })).status, 401, 'no actions either');

    for (let i = 0; i < 4; i += 1) {
      const wrong = await call('POST', '/api/ipad/unlock', { code: '000000' });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.json.attemptsLeft, 4 - i);
    }
    const fifth = await call('POST', '/api/ipad/unlock', { code: '000000' });
    assert.equal(fifth.status, 429, 'fifth wrong guess locks further guesses');
    const correctWhileLocked = await call('POST', '/api/ipad/unlock', { code: '123456' });
    assert.equal(correctWhileLocked.status, 429, 'even the right code is refused during lockout');
    assert.equal((await call('GET', '/api/career')).status, 401, 'still locked out of data');
  });
});

test('iPad mode: the right code unlocks the device; the PC (loopback) needs no code', async () => {
  await withBridge(remoteIpad, async ({ call }) => {
    const unlock = await call('POST', '/api/ipad/unlock', { code: '123456' });
    assert.equal(unlock.status, 200);
    const cookie = unlock.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie?.startsWith('dispatchx_ipad='), 'session cookie issued');

    const career = await call('GET', '/api/career', null, { Cookie: cookie });
    assert.equal(career.status, 200);
    const status = await call('GET', '/api/ipad/status', null, { Cookie: cookie });
    assert.equal(status.json.unlocked, true);
    assert.equal(status.json.code, null, 'code is not handed back to the iPad');
  });

  await withBridge({ ipadMode: true, ipadCode: '123456' }, async ({ call, bridge }) => {
    // No simulated remote device: this is the PC itself on loopback.
    assert.equal((await call('GET', '/api/career')).status, 200, 'PC needs no code');
    const home = await call('GET', '/');
    assert.match(home.text, /app-shell/, 'PC gets the real app');
    const status = await call('GET', '/api/ipad/status');
    assert.equal(status.json.code, '123456', 'the code is shown only to the PC');
    assert.equal(bridge.ipadPairingCode, '123456');
  });

  await withBridge({}, async ({ call }) => {
    // iPad mode off: nothing changes from before.
    const home = await call('GET', '/');
    assert.match(home.text, /app-shell/);
    assert.equal((await call('GET', '/api/career')).status, 200);
  });
});

test('Career saves carry a revision: a second device saving from the same revision cannot overwrite the first', async () => {
  await withBridge({}, async ({ call }) => {
    const storeA = { version: 2, careers: { test: { marker: 'A', completedLegIds: ['leg-1'] } } };
    const storeB = { version: 2, careers: { test: { marker: 'B', completedLegIds: ['leg-1'] } } };

    const firstRead = await call('GET', '/api/career');
    const rev0 = firstRead.headers.get('x-dispatchx-career-rev');
    assert.ok(rev0, 'GET reports the current revision');

    const saveA = await call('POST', '/api/career', storeA, { 'X-DispatchX-Career-Rev': rev0 });
    assert.equal(saveA.status, 200);
    const revA = saveA.headers.get('x-dispatchx-career-rev');
    assert.ok(revA && revA !== rev0);

    // Device B still holds revision rev0 (e.g. it just logged the same flight).
    const saveB = await call('POST', '/api/career', storeB, { 'X-DispatchX-Career-Rev': rev0 });
    assert.equal(saveB.status, 409, 'stale save is rejected, not silently applied');
    assert.equal(saveB.json.state.careers.test.marker, 'A', 'the latest saved state comes back with the conflict');

    const after = await call('GET', '/api/career');
    assert.equal(after.json.state.careers.test.marker, 'A', 'device A was not overwritten by device B');
    assert.equal(after.headers.get('x-dispatchx-career-rev'), revA);

    // B reloads (adopts revA), then saves again from the fresh revision: accepted.
    const saveB2 = await call('POST', '/api/career', { ...storeB, careers: { test: { marker: 'B2', completedLegIds: ['leg-1'] } } }, { 'X-DispatchX-Career-Rev': revA });
    assert.equal(saveB2.status, 200);
    assert.equal((await call('GET', '/api/career')).json.state.careers.test.marker, 'B2');

    // A save with NO revision is refused while a career already exists
    // (it could be a stale second device overwriting the first).
    const legacy = await call('POST', '/api/career', storeA);
    assert.equal(legacy.status, 409);
    assert.equal(legacy.json.state.careers.test.marker, 'B2', 'refused save changes nothing');
  });
});

test('iPad code guesses sent all at once still hit the lock (no held-open bypass)', async () => {
  await withBridge(remoteIpad, async ({ call }) => {
    const results = await Promise.all(
      Array.from({ length: 25 }, () => call('POST', '/api/ipad/unlock', { code: '000000' }))
    );
    const statuses = results.map((r) => r.status);
    assert.ok(statuses.filter((s) => s === 429).length >= 20, `most parallel guesses are refused with 429, got ${JSON.stringify(statuses)}`);
    assert.ok(statuses.filter((s) => s === 401).length <= 4, 'at most the pre-lock attempts get 401');
    const correctWhileLocked = await call('POST', '/api/ipad/unlock', { code: '123456' });
    assert.equal(correctWhileLocked.status, 429, 'the right code is still refused during lockout');

    const oversized = await call('POST', '/api/ipad/unlock', { code: '1'.repeat(2000) });
    assert.equal(oversized.status, 413, 'unlock body is limited to 1 KB');
  });
});

test('iPad code rotates to a new code after repeated lockouts', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await withBridge(
    { ipadMode: true, ipadCode: '111111', simulateRemoteDevice: true, ipadLockMs: 60, ipadMaxFails: 2, ipadGlobalMaxFails: 100, ipadRotateAfterLockouts: 2 },
    async ({ call, bridge }) => {
      assert.equal(bridge.ipadPairingCode, '111111');
      for (let round = 0; round < 2; round += 1) {
        assert.equal((await call('POST', '/api/ipad/unlock', { code: '000000' })).status, 401);
        assert.equal((await call('POST', '/api/ipad/unlock', { code: '000000' })).status, 429);
        await sleep(90);
      }
      assert.notEqual(bridge.ipadPairingCode, '111111', 'a new code was generated after repeated lockouts');
      assert.match(bridge.ipadPairingCode, /^\d{6}$/);
      assert.equal((await call('POST', '/api/ipad/unlock', { code: '111111' })).status, 401, 'the old code no longer works');
      assert.equal((await call('POST', '/api/ipad/unlock', { code: bridge.ipadPairingCode })).status, 200, 'the new code unlocks');
    }
  );
});

test('A finished flight survives a stale-revision conflict (409 then reload, re-apply, save)', async () => {
  await withBridge({}, async ({ call }) => {
    const firstRead = await call('GET', '/api/career');
    const rev0 = firstRead.headers.get('x-dispatchx-career-rev');

    // Device B saves first (some other career change).
    const saveB = await call('POST', '/api/career',
      { version: 2, careers: { test: { marker: 'B', completedLegIds: [], logbook: [] } } },
      { 'X-DispatchX-Career-Rev': rev0 });
    assert.equal(saveB.status, 200);

    // Device A finished a flight offline from rev0 and tries to save it: refused, nothing overwritten.
    const flightStore = { version: 2, careers: { test: { marker: 'A-with-flight', completedLegIds: ['leg-done'], logbook: [{ legId: 'leg-done', flightNumber: 'CX733' }] } } };
    const staleSave = await call('POST', '/api/career', flightStore, { 'X-DispatchX-Career-Rev': rev0 });
    assert.equal(staleSave.status, 409);
    assert.equal(staleSave.json.state.careers.test.marker, 'B');

    // A reloads the latest (as the app now does), re-applies the flight, saves with the fresh revision.
    const latest = await call('GET', '/api/career');
    const retried = {
      version: 2,
      careers: { test: { ...latest.json.state.careers.test, completedLegIds: ['leg-done'], logbook: [{ legId: 'leg-done', flightNumber: 'CX733' }] } }
    };
    const retrySave = await call('POST', '/api/career', retried, { 'X-DispatchX-Career-Rev': latest.headers.get('x-dispatchx-career-rev') });
    assert.equal(retrySave.status, 200);

    const finalState = (await call('GET', '/api/career')).json.state;
    assert.deepEqual(finalState.careers.test.completedLegIds, ['leg-done'], 'the finished flight is in the saved career');
    assert.equal(finalState.careers.test.logbook.length, 1);
    assert.equal(finalState.careers.test.marker, 'B', 'the other device change was not overwritten');
  });
});
