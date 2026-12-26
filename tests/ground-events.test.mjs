import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { toLatLon, toLocal } from '../engine/airport-network.js';
import { seededRng, buildQuestions } from '../engine/decision-provider.js';
import { GROUND_EVENTS, GROUND_EVENT_SCENARIOS, groundEventMessage, pickAirliners, rollGroundEvent } from '../engine/ground-events.js';
import { planGroundScene } from '../engine/ground-scenes.js';
import { createGroundEventController } from '../bridge/ground-events.mjs';
import { createAcarsServer } from '../bridge/server.mjs';
import { renderGroundEventsControl } from '../ui/ground-events-view.js';

const ORIGIN = { lat: 25, lon: 121 };

/**
 * Runway 09/27 along x, taxiways A (200 m north) and B (320 m north), links L1 to L5 between them and
 * the runway, stands north of B, and a second runway far away. `single` leaves out taxiway A, so B is
 * the only way.
 */
function layout({ single = false } = {}) {
  const points = [];
  const paths = [];
  const index = new Map();
  const node = (x, z) => {
    const key = `${x},${z}`;
    if (!index.has(key)) index.set(key, points.push({ x, z }) - 1);
    return index.get(key);
  };
  const taxi = (a, b, name) => paths.push({ type: 1, start: node(...a), end: node(...b), name, width: 23 });
  const xs = [-1500, -1125, -750, -375, 0, 375, 750, 1125, 1500];
  xs.slice(1).forEach((x, i) => {
    if (!single) taxi([xs[i], 200], [x, 200], 'A');
    taxi([xs[i], 320], [x, 320], 'B');
  });
  [-1500, -750, 0, 750, 1500].forEach((x, i) => {
    taxi([x, 0], [x, 200], `L${i + 1}`);
    taxi([x, 200], [x, 320], `L${i + 1}`);
  });
  const parkings = [-1125, -375, 375, 1125].map((x, i) => ({ x, z: 460, radius: 20, number: i + 1, name: 0, suffix: 0, headingDeg: 0 }));
  parkings.forEach((p, i) => paths.push({ type: 3, start: node(p.x, 320), end: i, name: '', width: 40 }));
  return {
    icao: 'TEST', ...ORIGIN, points, parkings, paths,
    runways: [
      { primary: '09', secondary: '27', ...toLatLon(ORIGIN, { x: 0, z: 0 }), headingDeg: 90, lengthM: 3000, widthM: 45 },
      { primary: '10', secondary: '28', ...toLatLon(ORIGIN, { x: 0, z: 2500 }), headingDeg: 90, lengthM: 2500, widthM: 45 }
    ]
  };
}

const at = (x, z) => toLatLon(ORIGIN, { x, z });
const local = (o) => ({ ...o, ...toLocal(ORIGIN, o.lat, o.lon) });
const airport = { icao: 'TEST', highlights: [], plannedRunway: '09' };
const plan = (kind, seed, extra = {}) => planGroundScene({ kind, airport, layout: layout(), rng: seededRng(seed), ...extra });

test('a broken-down airliner stands on the taxi route, away from you, the runways and the stands', () => {
  const user = at(1125, 460);
  const places = new Set();
  for (let seed = 1; seed <= 40; seed += 1) {
    const scene = plan('TAXIWAY_BREAKDOWN', seed, { arriving: false, user });
    assert.equal(scene.reason, undefined, scene.reason);
    places.add(scene.place);
    const jet = local(scene.objects.find((o) => o.role === 'AIRLINER'));
    assert.ok(Math.abs(jet.z - 200) < 1 || Math.abs(jet.z - 320) < 1, `on A or B: ${jet.z}`);
    assert.ok(Math.hypot(jet.x - 1125, jet.z - 460) >= 400);
    assert.ok(Math.abs(jet.heading - 270) < 1, 'facing the way you would taxi to runway 09');
    for (const x of [-1125, -375, 375, 1125]) assert.ok(Math.hypot(jet.x - x, jet.z - 460) > 65);
    assert.deepEqual(scene.objects.map((o) => o.role), ['AIRLINER', 'TUG', 'FOLLOW_ME', 'CREW']);
  }
  assert.ok(places.size > 1, 'not always the same spot');
  assert.match([...places][0], /^TWY [AB]( NEAR \w+)?$/);
});

test('a taxiway is never blocked when it is the only way', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const scene = planGroundScene({ kind: 'TAXIWAY_BREAKDOWN', airport, layout: layout({ single: true }), arriving: false, user: at(1125, 460), rng: seededRng(seed) });
    // B is the only link between the stands, so nothing on it may be blocked.
    assert.match(scene.reason || scene.place, /no spot that leaves another way round/);
  }
  // A real closure of A counts too: B is then the only way.
  const closed = { ...airport, highlights: [{ id: 'X1/26', kind: 'TAXIWAY_CLOSED', timing: 'ACTIVE', text: 'TWY A CLSD' }] };
  for (let seed = 1; seed <= 20; seed += 1) {
    const scene = planGroundScene({ kind: 'TAXIWAY_BREAKDOWN', airport: closed, layout: layout(), arriving: false, user: at(1125, 460), rng: seededRng(seed) });
    assert.ok(scene.reason, scene.place);
  }
});

test('a disabled aircraft stands on the planned runway and tells whether another runway is open', () => {
  const scene = plan('RUNWAY_BLOCKED', 3);
  assert.equal(scene.place, 'RUNWAY 09/27');
  assert.equal(scene.otherRunway, true);
  const jet = local(scene.objects[0]);
  assert.ok(Math.abs(jet.z) < 1 && jet.x > -600 && jet.x < 400, `35 to 60 % from the 09 end: ${jet.x}`);
  for (const o of scene.objects.map(local)) assert.ok(Math.abs(o.z) < 23, `${o.role} is on the runway`);
  const closed = { ...airport, highlights: [{ id: 'X2/26', kind: 'RUNWAY_CLOSED', timing: 'ACTIVE', text: 'RWY 10/28 CLSD' }] };
  assert.equal(planGroundScene({ kind: 'RUNWAY_BLOCKED', airport: closed, layout: layout(), rng: seededRng(3) }).otherRunway, false);
});

test('a surprise closure closes a section between two taxiways and leaves a way round', () => {
  const scene = plan('SURPRISE_CLOSURE', 5);
  assert.equal(scene.reason, undefined, scene.reason);
  assert.match(scene.place, /^TWY \w+ BETWEEN \w+ AND \w+$/);
  assert.ok(scene.objects.filter((o) => o.role === 'BARRIER').length >= 4);
  assert.ok(scene.area.length >= 2);
  const small = plan('SURPRISE_CLOSURE', 5, { limit: 30 });
  assert.ok(small.objects.length <= 30);
});

test('about one flight in ten gets an event, the same one every time, and Jev can only shift the odds', () => {
  const rolls = (extra = {}) => Array.from({ length: 6000 }, (_, i) => rollGroundEvent({ rng: seededRng(`flight ${i}`), ...extra }));
  const normal = rolls().filter(Boolean);
  assert.ok(Math.abs(normal.length / 6000 - 0.1) < 0.015, String(normal.length));
  assert.deepEqual([...new Set(normal.map((e) => e.kind))].sort(), Object.keys(GROUND_EVENTS).sort());
  assert.ok(normal.every((e) => e.where === 'DEST' || e.kind === 'TAXIWAY_BREAKDOWN'));
  assert.deepEqual(rolls().slice(0, 50), rolls().slice(0, 50));
  assert.equal(rolls({ frequency: 'off' }).filter(Boolean).length, 0);
  const all = (x) => Object.fromEntries(GROUND_EVENT_SCENARIOS.map((s) => [s.id, x]));
  assert.ok(Math.abs(rolls({ rateMultipliers: all(3) }).filter(Boolean).length / 6000 - 0.3) < 0.02);
  assert.ok(rolls({ frequency: 'frequent', rateMultipliers: all(3) }).filter(Boolean).length / 6000 < 0.53, 'capped');
  const only = rolls({ rateMultipliers: { ...all(0), GND_RUNWAY_BLOCKED: 1 }, severityWeights: { GND_RUNWAY_BLOCKED: { severe: 1 } } }).filter(Boolean);
  assert.ok(only.length > 50 && only.every((e) => e.kind === 'RUNWAY_BLOCKED' && e.severity === 'severe'));
  assert.deepEqual(Object.keys(buildQuestions({ scenarios: GROUND_EVENT_SCENARIOS, ctx: {} })).filter((q) => q.startsWith('plausibility')).length, 3);
});

test('the stranded airliner is a narrowbody, from a local airline when there is one', () => {
  const titles = ['FSLTL_FAIB_A21N_CPA-Cathay Pacific', 'FSLTL_FAIB_A320_RYR-Ryanair', 'FSLTL_B77W_CPA', 'FenixA321 CFM', 'FSLTL_TFS_A320_Cathay_Historical', 'FSLTL_A21N_CPA_Cathay-STUB'];
  assert.deepEqual(pickAirliners(titles, 'VHHH', seededRng(1)), ['FSLTL_FAIB_A21N_CPA-Cathay Pacific']);
  assert.equal(pickAirliners(titles, 'XXXX', seededRng(1)).length > 0, true);
  assert.deepEqual(pickAirliners(['FenixA321 CFM'], 'VHHH', seededRng(1)), []);
});

// ---------- Controller ----------

const TITLES = ['FSLTL_FAIB_A21N_CPA-Cathay Pacific'];

function harness(event, { layoutOf = () => layout() } = {}) {
  let clock = 0;
  let nextId = 1;
  const live = new Map();
  const posts = [];
  const sim = {
    isConnected: () => true,
    requestAirportLayout: async () => layoutOf(),
    listAircraft: async () => TITLES,
    createObject: async (title, o) => { nextId += 1; live.set(nextId, { title, ...o }); return { id: nextId }; },
    removeObject: (id) => live.delete(id)
  };
  const control = createGroundEventController({ sim, post: (m) => posts.push(m), alternates: () => 'RCKH 150 NM ETA 25 MIN', now: () => clock });
  const here = { icao: 'TEST', ...ORIGIN };
  control.setEnabled(true);
  control.setBriefing([{ icao: 'TEST', highlights: [], plannedRunway: '09' }]);
  control.arm({ key: 'F1', event, airports: { ORIG: here, DEST: here }, flight: { flightNumber: 'CX450', aircraftReg: 'B-HPB', dateStr: '2026-12-24' } });
  const feed = async (x, z, rest = {}) => {
    clock += 2000;
    await control.onSample({ ...at(x, z), onGround: false, aglFt: 3000, phase: 'APPROACH', progressPct: 95, ...rest });
  };
  return { control, live, posts, sim, feed, wait: (ms) => { clock += ms; } };
}

const RUNWAY = { kind: 'RUNWAY_BLOCKED', severity: 'minor', where: 'DEST', triggerPct: 50, seed: 7 };

test('a blocked runway is announced early, appears outside 3 NM, and clears with a message', async () => {
  const h = harness(RUNWAY);
  await h.feed(-200000, 0, { phase: 'CRUISE', aglFt: 30000 });
  assert.equal(h.posts.length, 0);
  assert.equal(h.control.getSnapshot().active, null);
  await h.feed(-70000, 0, { phase: 'DESCENT', aglFt: 15000 });
  assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0].severity, 'WARNING');
  assert.match(h.posts[0].body, /RUNWAY 09\/27 AT TEST.*12 MIN.*PLAN ANOTHER RUNWAY.*RCKH 150 NM/);
  await h.feed(-30000, 0);
  assert.equal(h.live.size, 0, 'too far away to be seen');
  await h.feed(-11000, 0);
  assert.equal(h.live.size, 6);
  assert.ok([...h.live.values()].some((o) => o.aircraft && o.title === TITLES[0]));
  for (let i = 0; i < 400 && h.live.size; i += 1) await h.feed(-11000, 0);
  assert.equal(h.live.size, 0);
  assert.match(h.posts[1].body, /RUNWAY 09\/27 AT TEST IS OPEN AGAIN/);
  await h.feed(-11000, 0);
  assert.equal(h.posts.length, 2, 'one event per flight');
});

test('nothing appears on the runway on short final or when lined up', async () => {
  const h = harness(RUNWAY);
  await h.feed(-5000, 0, { aglFt: 900 });
  await h.feed(-4500, 0, { aglFt: 800 });
  assert.equal(h.posts.length, 1);
  assert.equal(h.live.size, 0);
  await h.feed(-1450, 0, { onGround: true, aglFt: 0, phase: 'TAXI_IN' });
  assert.equal(h.live.size, 0, 'on the runway itself');
  await h.feed(1125, 460, { onGround: true, aglFt: 0, phase: 'TAXI_IN' });
  assert.equal(h.live.size, 6, 'at the stand it is safe');
});

test('a breakdown before departure starts when you taxi and goes when it is over or switched off', async () => {
  const event = { kind: 'TAXIWAY_BREAKDOWN', severity: 'minor', where: 'ORIG', triggerPct: 50, seed: 11 };
  const ground = { onGround: true, aglFt: 0, progressPct: 0 };
  const h = harness(event);
  await h.feed(1125, 460, { ...ground, phase: 'PREFLIGHT' });
  assert.equal(h.posts.length, 0);
  await h.feed(1125, 460, { ...ground, phase: 'TAXI_OUT' });
  assert.match(h.posts[0].body, /DISABLED AIRCRAFT ON TWY [AB].*WAIT ABOUT 6 MIN/);
  await h.feed(1125, 460, { ...ground, phase: 'TAXI_OUT' });
  assert.equal(h.live.size, 4);
  // Re-arming the same flight, as a page refresh does, neither repeats nor removes it.
  h.control.arm({ key: 'F1', event, airports: {}, flight: {} });
  assert.equal(h.live.size, 4);
  h.control.setEnabled(false);
  assert.equal(h.live.size, 0);
  h.control.setEnabled(true);
  await h.feed(1125, 460, { ...ground, phase: 'TAXI_OUT' });
  assert.equal(h.posts.length, 1);
});

test('after landing, the clock of a blocked taxiway starts at touchdown', async () => {
  const h = harness({ kind: 'TAXIWAY_BREAKDOWN', severity: 'minor', where: 'DEST', triggerPct: 50, seed: 4 });
  await h.feed(-20000, 0);
  assert.match(h.posts[0].body, /6 MIN FROM YOUR LANDING/);
  for (let i = 0; i < 300; i += 1) await h.feed(-11000, 0);
  assert.equal(h.live.size, 4, 'still there after ten minutes in the air');
  assert.equal(h.control.getSnapshot().active.running, false);
  for (let i = 0; i < 200 && h.live.size; i += 1) await h.feed(1400, 0, { onGround: true, aglFt: 0, phase: 'TAXI_IN' });
  assert.equal(h.live.size, 0);
});

test('a surprise closure arrives as a late NOTAM in flight and is there when you land', async () => {
  const h = harness({ kind: 'SURPRISE_CLOSURE', severity: 'moderate', where: 'DEST', triggerPct: 50, seed: 5 });
  await h.feed(-400000, 0, { phase: 'CRUISE', aglFt: 30000, progressPct: 40 });
  assert.equal(h.posts.length, 0);
  await h.feed(-390000, 0, { phase: 'CRUISE', aglFt: 30000, progressPct: 51 });
  assert.match(h.posts[0].title, /LATE NOTAM TEST/);
  assert.match(h.posts[0].body, /DX\d{4} TEST: TWY \w+ BETWEEN \w+ AND \w+ CLOSED/);
  await h.feed(-9000, 0);
  assert.ok(h.live.size > 10);
  h.control.disarm();
  assert.equal(h.live.size, 0);
});

test('a lost connection, a missing layout and a restarted flight are all survived', async () => {
  let answer = null;
  const h = harness(RUNWAY, { layoutOf: () => answer });
  await h.feed(-70000, 0, { phase: 'DESCENT', aglFt: 15000 });
  assert.equal(h.posts.length, 0);
  answer = layout();
  h.wait(15000);
  await h.feed(-60000, 0, { phase: 'DESCENT', aglFt: 15000 });
  assert.equal(h.posts.length, 1, 'tried again');
  await h.feed(-11000, 0);
  assert.equal(h.live.size, 6);
  h.live.clear();
  h.control.onDisconnect();
  await h.feed(-11000, 0);
  assert.equal(h.live.size, 6, 'placed again after a reconnect');
  for (const id of [...h.live.keys()]) { h.live.delete(id); h.control.onObjectRemoved(id); }
  await h.feed(-11000, 0);
  assert.equal(h.live.size, 6, 'placed again after a restarted flight');
});

test('the test button starts an event at your airport, and clearing takes it away', async () => {
  const h = harness(null);
  assert.equal((await h.control.trigger('RUNWAY_BLOCKED', [{ icao: 'TEST', ...ORIGIN }])).ok, false, 'no position yet');
  await h.feed(1125, 460, { onGround: true, aglFt: 0, phase: 'PREFLIGHT' });
  assert.deepEqual(await h.control.trigger('NONSENSE', []), { ok: false, reason: 'Unknown event.' });
  assert.match((await h.control.trigger('RUNWAY_BLOCKED', [])).reason, /not at an airport/);
  assert.deepEqual(await h.control.trigger('RUNWAY_BLOCKED', [{ icao: 'TEST', ...ORIGIN }]), { ok: true });
  assert.equal(h.live.size, 6);
  assert.deepEqual(await h.control.trigger('SURPRISE_CLOSURE', [{ icao: 'TEST', ...ORIGIN }]), { ok: true });
  assert.ok(![...h.live.values()].some((o) => o.aircraft), 'the first event is gone');
  h.control.clearNow();
  assert.equal(h.live.size, 0);
  assert.equal(h.control.getSnapshot().active, null);
});

/** The blocked runway with a sim that answers only when told to. */
async function slowRunway() {
  const h = harness(RUNWAY);
  const waiting = [];
  const create = h.sim.createObject;
  h.sim.createObject = (title, o) => new Promise((resolve) => waiting.push(async () => resolve(await create(title, o))));
  await h.feed(-60000, 0, { phase: 'DESCENT', aglFt: 15000 });
  const placing = h.feed(-11000, 0);
  await new Promise(setImmediate);
  assert.equal(waiting.length, 6);
  const answer = async (count) => { for (const go of waiting.splice(0, count)) await go(); await new Promise(setImmediate); };
  return { ...h, placing, answer };
}

test('objects are removed at once when an event ends while the sim is still answering', async () => {
  const h = await slowRunway();
  await h.answer(2);
  assert.equal(h.control.getSnapshot().active.objects, 2);
  h.control.clearNow();
  assert.equal(h.live.size, 0, 'without waiting for the rest');
  await h.answer(6);
  await h.placing;
  assert.equal(h.live.size, 0, 'late ones are removed as they arrive');
});

test('closing waits for objects the sim still owes, but not for ever', async () => {
  const h = await slowRunway();
  await h.answer(1);
  const closing = h.control.shutdown(2000);
  await h.answer(6);
  assert.equal(await closing, true);
  assert.equal(h.live.size, 0);

  const silent = await slowRunway();
  assert.equal(await silent.control.shutdown(20), false, 'nothing was ever created');
});

test('nothing appears when the aircraft has come close while the sim was answering', async () => {
  const h = await slowRunway();
  await h.feed(-3000, 0);
  await h.answer(6);
  await h.placing;
  assert.equal(h.live.size, 0);
  assert.equal(h.control.getSnapshot().active.state, 'WAITING');
});

test('objects the sim takes away while still answering are placed again', async () => {
  const h = await slowRunway();
  await h.answer(3);
  for (const id of [...h.live.keys()]) { h.live.delete(id); h.control.onObjectRemoved(id); }
  await h.answer(3);
  await h.placing;
  for (const id of [...h.live.keys()]) { h.live.delete(id); h.control.onObjectRemoved(id); }
  const again = h.feed(-11000, 0);
  await new Promise(setImmediate);
  await h.answer(6);
  await again;
  assert.equal(h.live.size, 6);
});

// ---------- Message, page and bridge ----------

test('without another runway the message says hold or divert', () => {
  const m = groundEventMessage({ kind: 'RUNWAY_BLOCKED', icao: 'RCKH', place: 'RUNWAY 09/27', minutes: 35, otherRunway: false }, { key: 'k' });
  assert.match(m.body, /NO OTHER LONG RUNWAY IS OPEN: HOLD, OR DIVERT/);
  assert.match(m.body, /THE PILOT DECIDES/);
});

test('the card never gives an upcoming event away and escapes what the sim sends', () => {
  const h = harness(RUNWAY);
  const html = renderGroundEventsControl(h.control.getSnapshot(), { connected: true, frequency: 'normal' });
  assert.match(html, /about 10 flights in 100/);
  assert.doesNotMatch(JSON.stringify(h.control.getSnapshot()), /RUNWAY/);
  const active = { kind: 'RUNWAY_BLOCKED', label: 'x', place: '<b>', airport: 'TEST', state: 'WAITING', objects: 0, minutesLeft: 5, running: true };
  assert.match(renderGroundEventsControl({ enabled: true, active, message: '' }, {}), /&lt;b&gt;.*Clears in about 5 min/s);
});

test('the bridge offers the switch, and asks Jev about ground events only while they are on', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-ground-'));
  const asked = [];
  const bridge = createAcarsServer({
    port: 0, host: '127.0.0.1', careerFilePath: path.join(tmp, 'career.json'), enableSimConnect: false,
    jevFetch: async (url, options) => {
      asked.push(...Object.keys(JSON.parse(options.body).questions));
      return Response.json({ model: 'jev-test', answers: { 'plausibility:GND_RUNWAY_BLOCKED': { type: 'noul', noul: 1 } } });
    }
  });
  const info = await bridge.start();
  const post = async (url, body) => {
    const res = await fetch(`http://${info.host}:${info.port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-jev-key': 'test-key' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const arm = (flightNumber) => post('/api/acars/arm', { flightNumber, legId: 'L1', orig: 'HKG', origIcao: 'VHHH', dest: 'TPE', destIcao: 'RCTP', dateStr: '2026-12-24', aircraftReg: 'B-HPB', scheduledBlockMin: 110, aiDecisions: true });
  try {
    assert.equal((await arm('CX100')).status, 200);
    assert.ok(asked.length > 0 && !asked.some((q) => q.includes('GND_')), 'off: nothing about ground events is sent');
    assert.deepEqual((await post('/api/ground-events', { enabled: true })).body.groundEvents, { enabled: true, message: '', active: null });
    asked.length = 0;
    const armed = await arm('CX200');
    assert.ok(asked.includes('plausibility:GND_RUNWAY_BLOCKED'));
    assert.equal(armed.body.groundEvents.active, null);
    const refused = await post('/api/ground-events', { trigger: 'RUNWAY_BLOCKED' });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /not connected/);
    assert.equal((await post('/api/ground-events', { enabled: false })).body.groundEvents.enabled, false);
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
