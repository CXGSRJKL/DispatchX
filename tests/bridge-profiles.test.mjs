import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createAcarsServer } from '../bridge/server.mjs';
import { readProfileJson } from './helpers.mjs';
import { AIRLINES, AIRPORTS, ROUTES } from './openflights-fixture.mjs';

async function withBridge(fn) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-test-'));
  const profilesDir = path.join(tmp, 'profiles');
  await fs.mkdir(profilesDir);
  await fs.writeFile(path.join(profilesDir, 'cathay-a321neo.json'), JSON.stringify(readProfileJson('cathay-a321neo')));
  const files = { 'airlines.dat': AIRLINES, 'airports.dat': AIRPORTS, 'routes.dat': ROUTES };
  const bridge = createAcarsServer({
    port: 0,
    host: '127.0.0.1',
    careerFilePath: path.join(tmp, 'career.json'),
    profilesDir,
    openflightsDir: path.join(tmp, 'openflights'),
    openflightsFetchText: async (name) => files[name],
    enableSimConnect: false
  });
  const info = await bridge.start();
  const base = `http://${info.host}:${info.port}`;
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
    await fn({ base, call, profilesDir, bridge });
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

test('Profile API lists, reads, validates and protects built-in profiles', async () => {
  await withBridge(async ({ call, profilesDir }) => {
    const list = await call('GET', '/api/profiles');
    assert.equal(list.status, 200);
    assert.equal(list.json.profiles.length, 1);
    assert.equal(list.json.profiles[0].id, 'cathay-a321neo');
    assert.equal(list.json.profiles[0].builtin, true);
    assert.ok(list.json.ftlRulesets.some((r) => r.id === 'EASA'));

    const manifest = JSON.parse(await fs.readFile(path.join(profilesDir, 'index.json'), 'utf8'));
    assert.equal(manifest.profiles[0].id, 'cathay-a321neo', 'static manifest is written on start');

    assert.equal((await call('GET', '/api/profiles/cathay-a321neo')).json.hub, 'HKG');
    assert.equal((await call('GET', '/api/profiles/nope')).status, 404);
    assert.equal((await call('GET', '/api/profiles/..%2F..%2Fpackage')).status, 400);

    const bad = await call('POST', '/api/profiles', { profile: { schemaVersion: 1, id: 'broken', name: 'x' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.json.details.length > 0);

    const builtin = readProfileJson('cathay-a321neo');
    assert.equal((await call('POST', '/api/profiles', { profile: builtin, overwrite: true })).status, 403);
    assert.equal((await call('DELETE', '/api/profiles/cathay-a321neo')).status, 403);

    // Copy of a built-in saves as a normal profile; duplicates need overwrite
    const copy = { ...builtin, id: 'cathay-copy', name: 'Cathay Copy' };
    assert.equal((await call('POST', '/api/profiles', { profile: copy })).status, 200);
    assert.equal((await call('POST', '/api/profiles', { profile: copy })).status, 409);
    assert.equal((await call('POST', '/api/profiles', { profile: { ...copy, name: 'Renamed' }, overwrite: true })).status, 200);
    const saved = (await call('GET', '/api/profiles/cathay-copy')).json;
    assert.equal(saved.name, 'Renamed');
    assert.equal(saved.builtin, undefined, 'copies are never built-in');
    assert.equal((await call('DELETE', '/api/profiles/cathay-copy')).status, 200);
    assert.equal((await call('GET', '/api/profiles/cathay-copy')).status, 404);
  });
});

test('OpenFlights endpoints search real routes and generate/save a profile', async () => {
  await withBridge(async ({ call, bridge }) => {
    assert.equal((await call('GET', '/api/openflights/status')).json.available, false);
    assert.equal((await call('GET', '/api/openflights/airlines?q=sky')).status, 503);

    const refreshed = await call('POST', '/api/openflights/refresh');
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.available, true);
    assert.equal(refreshed.json.counts.routes, 10);

    const airlines = (await call('GET', '/api/openflights/airlines?q=sky')).json.airlines;
    assert.equal(airlines[0].name, 'Skyline Test Air');
    const routes = (await call('GET', '/api/openflights/routes?airline=1&from=LHR&to=JFK')).json.routes;
    assert.equal(routes.length, 1);
    assert.equal(routes[0].equipment.includes('77W'), true);

    const info = (await call('GET', '/api/openflights/airline-info?airline=1')).json;
    assert.equal(info.hub, 'LHR');
    assert.equal(info.fleetSuggestions[0].typeId, 'A320');
    assert.ok((await call('GET', '/api/aircraft-types')).json.types.length >= 10);

    const options = { airlineId: '1', hub: 'LHR', fleetSize: 5 };
    const preview = await call('POST', '/api/openflights/generate-profile', { options, save: false });
    assert.equal(preview.status, 200);
    assert.equal(preview.json.saved, null);
    assert.equal((await call('GET', '/api/profiles')).json.profiles.length, 1, 'preview does not save');

    const created = await call('POST', '/api/openflights/generate-profile', { options, save: true });
    assert.equal(created.status, 200);
    const id = created.json.saved.id;
    assert.equal((await call('GET', '/api/profiles')).json.profiles.length, 2);
    assert.equal((await call('POST', '/api/openflights/generate-profile', { options, save: true })).status, 409);
    assert.equal((await call('POST', '/api/openflights/generate-profile', { options: { airlineId: '404', hub: 'LHR' } })).status, 400);

    // ACARS can be armed against a generated profile; airports resolve from the profile
    const armed = await call('POST', '/api/acars/arm', { profileId: id, flightNumber: 'SK101', orig: 'LHR', dest: 'CDG', scheduledBlockMin: 70 });
    assert.equal(armed.status, 200);
    assert.equal(armed.json.tracker.armedFlight.origIcao, 'EGLL');
    assert.equal(armed.json.tracker.armedFlight.destIcao, 'LFPG');
    assert.ok(bridge.tracker.airportDb.LHR);
  });
});

test('Static server only serves app files and API rejects foreign browser origins', async () => {
  await withBridge(async ({ call, base }) => {
    for (const p of ['/career-save.json', '/package.json', '/.git/HEAD', '/bridge/server.mjs', '/node_modules/node-simconnect/package.json', '/tests/helpers.mjs']) {
      assert.ok([403, 404].includes((await call('GET', p)).status), `${p} must not be served`);
    }
    for (const p of ['/', '/styles.css', '/ui/app.js', '/engine/profile.js', '/data/aircraft-types.js', '/profiles/cathay-a321neo.json']) {
      assert.equal((await call('GET', p)).status, 200, `${p} should be served`);
    }

    const evil = { Origin: 'https://evil.example' };
    const blocked = await call('POST', '/api/career', { pilot: {}, careerStats: {} }, evil);
    assert.equal(blocked.status, 403);
    const blockedProfile = await call('DELETE', '/api/profiles/whatever', null, evil);
    assert.equal(blockedProfile.status, 403);
    const read = await call('GET', '/api/profiles', null, evil);
    assert.equal(read.headers.get('access-control-allow-origin'), null, 'no CORS grant for foreign origins');

    const local = await call('GET', '/api/profiles', null, { Origin: 'http://localhost:5173' });
    assert.equal(local.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const preflight = await fetch(`${base}/api/career`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  });
});
