/** Timing: what happens while the sim has not answered yet, while closing and after a reconnect. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import * as sc from 'node-simconnect';
import { toLatLon, toLocal } from '../engine/airport-network.js';
import { buildNotamScene } from '../engine/notam-scene.js';
import { createNotamSceneController } from '../bridge/notam-scene.mjs';
import { SCENE_MODELS } from '../bridge/scene-objects.mjs';
import { SimConnectClient } from '../bridge/simconnect-client.mjs';
import { ORIGIN, briefing, ofp, pause, post, standInBridge, standInConnection, until } from './stand-in-sim.mjs';

/** Runway 09/27 along z=0, taxiway A along z=200 joined to it by B and C, and stand 12 at (0, 500). */
function airportLayout() {
  const points = [
    { x: -1500, z: 200 }, { x: -400, z: 200 }, { x: 400, z: 200 }, { x: 1500, z: 200 },
    { x: -400, z: 0 }, { x: 400, z: 0 }, { x: 0, z: 200 }
  ];
  const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });
  return {
    icao: 'TEST', ...ORIGIN, points,
    runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }],
    parkings: [{ name: 1, suffix: 0, number: 12, x: 0, z: 500, headingDeg: 0, radius: 20 }],
    paths: [taxi(0, 1, 'A'), taxi(1, 6, 'A'), taxi(6, 2, 'A'), taxi(2, 3, 'A'), taxi(1, 4, 'B'), taxi(2, 5, 'C'), { type: 3, start: 6, end: 0, name: '', width: 30 }]
  };
}

const notice = (id, kind, text) => ({ id, kind, text, timing: 'ACTIVE' });
const taxiwayAndStand = [{
  icao: 'TEST', ...ORIGIN,
  highlights: [notice('A1/26', 'TAXIWAY_CLOSED', 'TWY A BTN TWY B AND TWY C CLSD'), notice('A2/26', 'STAND_CLOSED', 'STAND 12 CLSD')]
}];

/** A sim whose answers the test gives by hand. */
function slowSim() {
  const sim = {
    nextId: 1, live: new Set(), requested: [], layout: null,
    isConnected: () => true,
    requestAirportLayout: () => new Promise((resolve) => { sim.layout = () => resolve(airportLayout()); }),
    createObject: (title) => new Promise((resolve) => {
      sim.requested.push({
        title,
        answer() { const id = sim.nextId++; sim.live.add(id); resolve({ id }); },
        refuse() { resolve({ refused: true }); }
      });
    }),
    removeObject: (id) => sim.live.delete(id)
  };
  return sim;
}

function slowScene(notams = taxiwayAndStand) {
  const sim = slowSim();
  let clock = 0;
  const scene = createNotamSceneController({ sim, now: () => clock });
  scene.setBriefing(notams);
  scene.setEnabled(true);
  const at = (x, z) => { clock += 2000; return scene.onPosition({ ...toLatLon(ORIGIN, { x, z }), onGround: true, aglFt: 0 }); };
  return { sim, scene, at };
}

const settle = () => pause(0);

test('an object is tracked as soon as the sim creates it, not when its whole notice is done', async () => {
  const { sim, scene, at } = slowScene();
  at(0, 900);
  sim.layout();
  await until(() => sim.requested.length > 1, 'asked for objects');
  sim.requested[0].answer();
  await settle();
  assert.equal(sim.live.size, 1);
  scene.setEnabled(false);
  assert.equal(sim.live.size, 0, 'removed while the rest is still outstanding');
  sim.requested[1].answer();
  await settle();
  assert.equal(sim.live.size, 0, 'a late one is removed when it arrives');
});

test('after switching off, a refused model is not followed by the next one', async () => {
  const { sim, scene, at } = slowScene();
  at(0, 900);
  sim.layout();
  await until(() => sim.requested.length > 1, 'asked for objects');
  const asked = sim.requested.length;
  scene.stop();
  sim.requested.forEach((r) => r.refuse());
  await pause(10);
  assert.equal(sim.requested.length, asked);
});

test('the aircraft is judged where it is when the layout arrives, not where it was when it was asked for', async () => {
  const { sim, scene, at } = slowScene();
  const first = at(0, 900);
  await at(0, 500); // Rolled onto stand 12 while the sim was answering.
  sim.layout();
  await until(() => sim.requested.length > 0, 'the far taxiway rows are placed');
  const farNotice = sim.requested.length;
  sim.requested.forEach((r) => r.answer());
  await pause(10);
  assert.equal(sim.requested.length, farNotice, 'nothing asked for on the stand');
  await first;
  assert.deepEqual(scene.getSnapshot().shown, ['A1/26']);
  assert.match(scene.getSnapshot().message, /1 notice held back/);
});

test('the aircraft is judged again before each notice is placed', async () => {
  const { sim, scene, at } = slowScene();
  const first = at(0, 900);
  sim.layout();
  await until(() => sim.requested.length > 0, 'first notice asked for');
  const firstNotice = sim.requested.length;
  await at(0, 500);
  sim.requested.forEach((r) => r.answer());
  await pause(10);
  assert.equal(sim.requested.length, firstNotice, 'nothing asked for on the stand');
  await first;
  assert.deepEqual(scene.getSnapshot().shown, ['A1/26']);
});

test('closing while the sim still owes an answer removes that object too, before disconnecting', async () => {
  const { bridge, connections, log, report } = await standInBridge({ answers: (n) => n !== 3 });
  const [sim] = connections;
  report(sim);
  await until(() => sim.live.size > 3, 'some objects exist');
  const closing = bridge.close();
  // Long after the pause for removals, and well before the wait for owed answers ends.
  await pause(900);
  assert.ok(!log.includes('close'), 'still connected, waiting for the answer it is owed');
  sim.requested[2].answer();
  await closing;
  assert.equal(sim.live.size, 0);
  assert.equal(log.filter((e) => e === 'remove').length, sim.requested.length);
  assert.equal(log.at(-1), 'close');
});

for (const [name, answers] of [['never answers', () => false], ['stops answering halfway', (n) => n < 3]]) {
  test(`closing stays within a few seconds when the sim ${name}`, async () => {
    const { bridge, connections, log, report } = await standInBridge({ answers });
    const [sim] = connections;
    report(sim);
    await until(() => sim.requested.length > 3, 'asked for objects');
    const from = Date.now();
    await bridge.close();
    // Windows gives a closing console window about 5 seconds.
    assert.ok(Date.now() - from < 4000, `took ${Date.now() - from} ms`);
    assert.equal(sim.live.size, 0);
    assert.equal(log.at(-1), 'close');
  });
}

test('nothing can switch the scene back on while closing, not even a request already under way', async () => {
  const { bridge, info, connections, enable, report } = await standInBridge({ answers: (n) => n !== 1 });
  const [sim] = connections;
  report(sim);
  await until(() => sim.requested.length > 3, 'asked for objects');

  // A request whose headers the server has read, but not yet its body, when closing starts.
  const body = JSON.stringify({ enabled: true, notams: [{ ...briefing[0], icao: 'TEST2' }] });
  const slow = request({ host: info.host, port: info.port, path: '/api/notam-scene', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Expect: '100-continue' } });
  const slowStatus = new Promise((resolve, reject) => { slow.on('response', (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
  await new Promise((resolve) => { slow.on('continue', resolve); slow.flushHeaders(); });

  const closing = bridge.close();
  slow.end(body);
  assert.equal(await slowStatus, 503);
  assert.equal((await enable()).status, 503);
  report(sim);
  sim.requested[0].answer();
  await closing;
  assert.equal(sim.live.size, 0);
});

test('events from a connection that is gone are ignored', async () => {
  const { bridge, connections, log, snapshot, report, place } = await standInBridge();
  try {
    const [old] = connections;
    const placed = await place(old);
    const stale = old.requested.at(-1);
    old.emit('quit');
    await until(() => connections.length === 2, 'reconnected');
    const sim = connections[1];
    assert.equal(await place(sim), placed);
    const before = await snapshot();
    const removals = log.filter((e) => e === 'remove').length;
    // A late answer and late removals that reuse the ids of the new connection, and a late position far away.
    old.emit('assignedObjectID', { requestID: stale.requestId, objectID: 1 });
    for (const id of sim.live) old.emit('eventAddRemove', { clientEventId: 2, data: id });
    await pause(250); // Past the 200 ms rate limit, which would otherwise hide a missing check.
    report(old, { x: 50000, z: 0 });
    await pause(20);
    assert.equal(log.filter((e) => e === 'remove').length, removals, 'nothing removed');
    assert.equal(sim.live.size, placed);
    assert.deepEqual(await snapshot(), before);
  } finally {
    await bridge.close();
  }
});

const taxiwayOnly = [{ ...taxiwayAndStand[0], highlights: [taxiwayAndStand[0].highlights[0]] }];
const BARRIER = 'DispatchX Barricade Pair';

/** Eight barriers placed; then the aircraft rolls up to the notice and both vehicles' first model is refused. */
async function blockedHalfway() {
  const run = slowScene(taxiwayOnly);
  const { sim, at } = run;
  const first = at(0, 900);
  sim.layout();
  await until(() => sim.requested.length === 10, 'eight barriers and two vehicles asked for');
  sim.requested.filter((r) => r.title === BARRIER).forEach((r) => r.answer());
  await pause(10);
  await at(0, 200);
  sim.requested.filter((r) => r.title !== BARRIER).forEach((r) => r.refuse());
  await pause(10);
  assert.equal(sim.requested.length, 10, 'no fallback model is asked for near the aircraft');
  await first;
  return run;
}

test('the clearance is checked before every fallback model, and the rest of the notice follows later', async () => {
  const { sim, scene, at } = await blockedHalfway();
  assert.equal(sim.live.size, 8);
  assert.match(scene.getSnapshot().message, /1 notice held back/);
  const later = at(0, 900);
  await until(() => sim.requested.length === 12, 'the two vehicles are asked for');
  assert.deepEqual(sim.requested.slice(10).map((r) => r.title), ['FSDT_FollowMe_class_B', 'FSDT_FollowMe_class_B']);
  sim.requested.slice(10).forEach((r) => r.answer());
  await later;
  await at(0, 900);
  assert.equal(sim.requested.length, 12, 'nothing is placed twice');
  assert.equal(sim.live.size, 10);
  assert.deepEqual([scene.getSnapshot().objects, scene.getSnapshot().shown], [10, ['A1/26']]);
});

test('a half-placed notice the sim removes while the rest is asked for is placed again, not given up', async () => {
  const { sim, scene, at } = await blockedHalfway();
  const later = at(0, 900);
  await until(() => sim.requested.length === 12, 'the two vehicles are asked for');
  for (const id of [...sim.live]) {
    sim.live.delete(id);
    scene.onObjectRemoved(id);
  }
  sim.requested.slice(10).forEach((r) => r.refuse());
  await until(() => sim.requested.length === 14, 'the last model of the vehicles');
  sim.requested.slice(12).forEach((r) => r.refuse());
  await later;
  assert.deepEqual(scene.getSnapshot().notShown, []);
  at(0, 900);
  await until(() => sim.requested.length === 22, 'the barriers are asked for again');
});

test('barriers the sim removes while the held-back vehicles are asked for come back', async () => {
  const { sim, scene, at } = await blockedHalfway();
  const later = at(0, 900);
  await until(() => sim.requested.length === 12, 'the two vehicles are asked for');
  for (const id of [...sim.live]) {
    sim.live.delete(id);
    scene.onObjectRemoved(id);
  }
  sim.requested.slice(10).forEach((r) => r.answer());
  await later;
  const again = at(0, 900);
  await until(() => sim.requested.length === 20, 'the barriers are asked for again');
  assert.deepEqual(sim.requested.slice(12).map((r) => r.title), Array(8).fill(BARRIER), 'only what is missing');
  sim.requested.slice(12).forEach((r) => r.answer());
  await again;
  assert.equal(sim.live.size, 10);
  assert.deepEqual([scene.getSnapshot().objects, scene.getSnapshot().shown], [10, ['A1/26']]);
});

/** Every object answered, with the sim removing some again in the same packet: nothing runs in between. */
async function answeredThenRemoved(removed) {
  const run = await standInBridge({ answers: () => false });
  const [sim] = run.connections;
  run.report(sim);
  await until(() => sim.requested.length > 0, 'asked for objects');
  const count = sim.requested.length;
  sim.requested.forEach((r, i) => {
    r.answer();
    if (i < removed(count)) sim.emit('eventAddRemove', { clientEventId: 2, data: r.id });
  });
  await pause(20);
  return { ...run, sim, count };
}

test('an object removed in the same packet as its creation is not counted as present', async () => {
  const { bridge, snapshot, count } = await answeredThenRemoved(() => 1);
  try {
    assert.equal((await snapshot()).objects, count - 1);
  } finally {
    await bridge.close();
  }
});

test('when every object is removed in the same packet as its creation, the notice is placed again', async () => {
  const { bridge, snapshot, report, sim, count } = await answeredThenRemoved((n) => n);
  try {
    assert.equal((await snapshot()).objects, 0);
    await pause(250); // Past the 200 ms rate limit.
    report(sim);
    await until(() => sim.requested.length === 2 * count, 'asked for again');
  } finally {
    await bridge.close();
  }
});

for (const event of ['quit', 'close', 'error']) {
  test(`a connection that reports "${event}" while a newer protocol is tried is not kept`, async () => {
    const log = [];
    const opened = [];
    let attempts = 0;
    const open = async (name, protocol) => {
      attempts += 1;
      if (attempts === 1) throw new Error('Open timeout'); // The sim is still starting.
      if (attempts === 3) {
        opened[0].handle.emit(event, new Error('gone'));
        throw new Error('Open timeout');
      }
      opened.push({ protocol, handle: standInConnection(log) });
      return { recvOpen: { applicationName: 'Sim' }, handle: opened.at(-1).handle };
    };
    const statuses = [];
    const client = new SimConnectClient({ reconnectMs: 5, loadSimConnect: async () => ({ ...sc, open }), onStatus: (s) => statuses.push(s.status) });
    try {
      await client.start();
      assert.ok(!statuses.includes('CONNECTED'), 'the dead connection is not reported as connected');
      await until(() => statuses.at(-1) === 'CONNECTED', 'tried again');
      assert.equal(client._handle, opened[1].handle);
    } finally {
      client.stop();
    }
  });
}

test('a flight plan request that answers late does not replace the newer one', async () => {
  const answers = [];
  const { bridge, base, snapshot } = await standInBridge({
    simbriefFetcher: ({ username }) => (username === 'pilot' ? { notams: briefing } : new Promise((resolve) => answers.push(resolve)))
  });
  try {
    const older = fetch(`${base}/api/simbrief?username=older`);
    await until(() => answers.length === 1, 'the older request');
    const newer = fetch(`${base}/api/simbrief?username=newer`);
    await until(() => answers.length === 2, 'the newer request');
    answers[1]({ notams: [{ ...briefing[0], icao: 'NEWR' }] });
    await newer;
    answers[0]({ notams: [{ ...briefing[0], icao: 'OLDR' }] });
    assert.equal((await (await older).json()).notams[0].icao, 'OLDR', 'the page that asked still gets its answer');
    assert.match((await snapshot()).message, /near NEWR/);
  } finally {
    await bridge.close();
  }
});

/** A small repeatable random source (mulberry32). */
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('in any order of answers, removals, restarts and movement, each object ends up in the sim once', async () => {
  const random = seeded(20261224);
  const objects = buildNotamScene(taxiwayAndStand[0], airportLayout()).items.flatMap((i) => i.objects);
  const key = (o) => `${o.role} ${o.lat} ${o.lon}`;
  assert.equal(new Set(objects.map(key)).size, objects.length);
  const turn = () => new Promise(setImmediate);
  for (let run = 0; run < 300; run += 1) {
    const live = new Map(); // id -> which object it is
    const pending = [];
    const lacking = new Set(); // Models this sim turns out not to have.
    const removals = new Map();
    let nextId = 1;
    let clock = 0;
    let aircraftZ = 900;
    let tooNear = 0; // Requests within 150 m of the aircraft.
    const sim = {
      isConnected: () => true,
      requestAirportLayout: async () => airportLayout(),
      createObject: (title, object, { onAssigned }) => {
        const p = toLocal(ORIGIN, object.lat, object.lon);
        if (Math.hypot(p.x, p.z - aircraftZ) < 150) tooNear += 1;
        return new Promise((resolve) => pending.push({ title, object, onAssigned, resolve }));
      },
      removeObject: (id) => live.delete(id)
    };
    const scene = createNotamSceneController({ sim, now: () => clock });
    scene.setBriefing(taxiwayAndStand);
    scene.setEnabled(true);
    const at = (z) => { clock += 2000; aircraftZ = z; scene.onPosition({ ...toLatLon(ORIGIN, { x: 0, z }), onGround: true, aglFt: 0 }); };
    const pickIndex = (length) => Math.floor(random() * length);
    const answer = (refuse) => {
      const [r] = pending.splice(pickIndex(pending.length), 1);
      if (refuse) lacking.add(r.title);
      if (lacking.has(r.title)) return r.resolve({ refused: true });
      const id = nextId++;
      live.set(id, key(r.object));
      r.onAssigned(id); // As the client does: a removal may follow before the promise is heard.
      r.resolve({ id });
    };
    const remove = (id) => {
      removals.set(live.get(id), (removals.get(live.get(id)) || 0) + 1);
      live.delete(id);
      scene.onObjectRemoved(id);
    };
    const shake = async (steps) => {
      for (let step = 0; step < steps; step += 1) {
        const dice = random();
        if (dice < 0.55) { if (pending.length) answer(false); }
        else if (dice < 0.57) { if (pending.length) answer(true); }
        else if (dice < 0.69) { if (live.size) remove([...live.keys()][pickIndex(live.size)]); }
        else if (dice < 0.72) [...live.keys()].forEach(remove); // The flight restarts.
        else at([200, 500, 900][pickIndex(3)]); // On the taxiway, on the stand, or far from both.
        if (random() < 0.5) await turn();
      }
    };

    await shake(80);
    // Then the aircraft stays away and the sim answers everything.
    for (let round = 0, asked = true; asked; round += 1) {
      assert.ok(round < 20, `run ${run}: never settles`);
      asked = false;
      await turn(); // Lets a step under way finish: a position given during it starts none.
      clock += 15000; // Past the wait after an object the sim gave when the aircraft had come close.
      at(900);
      await turn();
      while (pending.length) {
        asked = true;
        answer(false);
        await turn();
      }
    }
    const present = [...live.values()];
    for (const object of objects) {
      const count = present.filter((k) => k === key(object)).length;
      const removed = removals.get(key(object)) || 0;
      // Gone for good only when the sim has no model for it, or removed it more often than it is put back.
      const givenUp = removed > 3 || SCENE_MODELS[object.role].every((title) => lacking.has(title));
      assert.ok((count === 1 && removed <= 3) || (count === 0 && givenUp), `run ${run}: ${key(object)} is there ${count} times after ${removed} removals`);
    }
    const snapshot = scene.getSnapshot();
    assert.equal(tooNear, 0, `run ${run}: asked for near the aircraft`);
    assert.equal(snapshot.objects, live.size, `run ${run}: the count shown`);
    assert.deepEqual([...snapshot.shown, ...snapshot.notShown.map((n) => n.id)].sort(), ['A1/26', 'A2/26'], `run ${run}: each notice listed once`);

    // Switched off at any moment, also with answers still owed.
    await shake(30);
    scene.stop();
    while (pending.length) {
      answer(false);
      await turn();
    }
    assert.equal(live.size, 0, `run ${run}: left behind after stop()`);
  }
});

test('once closing has started, neither switch can be turned on again', async () => {
  const { bridge, base, connections, report } = await standInBridge({ answers: () => false });
  const [sim] = connections;
  report(sim);
  await until(() => sim.requested.length > 0, 'asked for objects');
  const closing = bridge.close();
  for (const url of ['/api/notam-scene', '/api/ground-events']) {
    const res = await fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"enabled":true}' });
    assert.equal(res.status, 503, url);
  }
  await closing;
});
