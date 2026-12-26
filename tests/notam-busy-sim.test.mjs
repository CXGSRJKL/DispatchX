/** Busy sims, late answers and refused removals, as found in review of the NOTAM objects. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as sc from 'node-simconnect';
import { toLatLon } from '../engine/airport-network.js';
import { createLayoutReader } from '../bridge/airport-layout.mjs';
import { createNotamSceneController } from '../bridge/notam-scene.mjs';
import { SimConnectClient } from '../bridge/simconnect-client.mjs';
import { ORIGIN, packet, pause, standInBridge, until } from './stand-in-sim.mjs';

const layout = {
  icao: 'TEST', ...ORIGIN, parkings: [], points: [], paths: [],
  runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }]
};
const closed = (id) => ({ id, kind: 'RUNWAY_CLOSED', text: 'RWY 09/27 CLSD', timing: 'ACTIVE' });
const airport = (icao, at = ORIGIN, ids = ['A1']) => ({ icao, ...at, highlights: ids.map(closed), others: [] });

/** A controller whose sim answers creations with `answer(title, n)`; undefined creates the object. */
function harness({ airports = [airport('TEST')], answer = () => undefined, layoutOf = async () => layout } = {}) {
  const sim = { nextId: 1, live: new Map(), asked: [], connected: true };
  let clock = 0;
  const controller = createNotamSceneController({
    now: () => clock,
    sim: {
      isConnected: () => sim.connected,
      requestAirportLayout: (icao) => layoutOf(icao),
      createObject: async (title) => {
        sim.asked.push(title);
        const said = await answer(title, sim.asked.length);
        if (said !== undefined) return said;
        const id = sim.nextId++;
        sim.live.set(id, title);
        return { id };
      },
      removeObject: (id) => sim.live.delete(id)
    }
  });
  controller.setBriefing(airports);
  controller.setEnabled(true);
  const at = (where = { x: 0, z: 900 }, waitMs = 2000) => {
    clock += waitMs;
    return controller.onPosition({ ...toLatLon(ORIGIN, where), onGround: true, aglFt: 0 });
  };
  return { sim, controller, at };
}

test('a sim at its object limit is asked again later, and no model is blamed', async () => {
  let full = true;
  const { sim, controller, at } = harness({ answer: () => (full ? { failed: 11 } : undefined) });
  await at();
  const first = sim.asked.length;
  assert.deepEqual(controller.getSnapshot().missingModels, []);
  assert.match(controller.getSnapshot().message, /could not create/);
  await at();
  assert.equal(sim.asked.length, first, 'not before the delay');
  full = false;
  await at(undefined, 15000);
  assert.equal(sim.live.size, first);
});

test('a sim that stays full is asked a few times only', async () => {
  const { sim, controller, at } = harness({ answer: () => ({ failed: 11 }) });
  await at();
  const batch = sim.asked.length;
  for (let i = 0; i < 12; i += 1) await at(undefined, 15000);
  assert.equal(sim.asked.length, 4 * batch);
  const { notShown, missingModels } = controller.getSnapshot();
  assert.deepEqual(missingModels, []);
  assert.match(notShown[0].reason, /too many objects; switch off and on/);
});

test('the sim client calls a model refused for exception 22 only', async () => {
  const client = new SimConnectClient();
  const handle = new EventEmitter();
  let sendId = 0;
  Object.assign(handle, { subscribeToSystemEvent: () => {}, aICreateSimulatedObjectEx1: () => { sendId += 1; return sendId; } });
  client._sc = sc;
  client._handle = handle;
  client._registerScene(handle, sc);
  for (const [exception, result] of [[sc.SimConnectException.CREATE_OBJECT_FAILED, { refused: true }], [sc.SimConnectException.TOO_MANY_OBJECTS, { failed: 11 }], [3, { failed: 3 }]]) {
    const asked = client.createObject('Truck', { lat: 25, lon: 121 });
    handle.emit('exception', { sendId, exception });
    assert.deepEqual(await asked, result);
  }
});

test('an object the sim removes does not give the others their tries back', async () => {
  const { sim, controller, at } = harness({ answer: (title) => (/Barricade/.test(title) ? undefined : null) });
  for (let i = 0; i < 8; i += 1) await at(undefined, 15000);
  const asked = sim.asked.length;
  const [id, title] = [...sim.live][0];
  sim.live.delete(id);
  controller.onObjectRemoved(id);
  for (let i = 0; i < 3; i += 1) await at(undefined, 15000);
  assert.deepEqual(sim.asked.slice(asked), [title], 'only the removed object');
});

// ---------- Airports ----------

/** The sim's messages for an airport with one runway and no taxiways. */
function bareAirport(send) {
  const T = sc.FacilityDataType;
  send(T.AIRPORT, (b) => { b.writeFloat64(ORIGIN.lat); b.writeFloat64(ORIGIN.lon); });
  send(T.RUNWAY, (b) => { b.writeFloat64(ORIGIN.lat); b.writeFloat64(ORIGIN.lon); b.writeFloat32(90); b.writeFloat32(900); b.writeFloat32(30); [9, 0, 27, 0].forEach((v) => b.writeInt32(v)); });
}

test('an airport without taxiway paths keeps its position and runway', async () => {
  const client = new SimConnectClient();
  const handle = new EventEmitter();
  Object.assign(handle, { subscribeToSystemEvent: () => {}, addToFacilityDefinition: () => 1, requestFacilityData: () => 2 });
  client._sc = sc;
  client._handle = handle;
  client._registerScene(handle, sc);
  const asked = client.requestAirportLayout('GRAS');
  const requestId = [...client._layoutRequests.keys()][0];
  bareAirport((type, write) => handle.emit('facilityData', { userRequestId: requestId, type, itemIndex: 0, data: packet(write) }));
  handle.emit('facilityDataEnd', { userRequestId: requestId });
  const read = await asked;
  assert.deepEqual([read.lat, read.lon, read.paths.length, read.runways[0].primary], [ORIGIN.lat, ORIGIN.lon, 0, '09']);
  assert.equal(createLayoutReader('NONE', sc.FacilityDataType).finish(), null, 'nothing at all is still no answer');

  const { sim, controller, at } = harness({ airports: [airport('GRAS', { lat: null, lon: null })], layoutOf: async () => read });
  await at();
  assert.ok(sim.live.size > 0);
  assert.equal(controller.getSnapshot().airport, 'GRAS');
});

const FAR = { x: 100000, z: 0 };
const two = () => [airport('AAAA', ORIGIN, ['A1', 'A2']), airport('BBBB', toLatLon(ORIGIN, FAR), [])];

test('a layout that arrives after the aircraft left places nothing', async () => {
  let release;
  const { sim, controller, at } = harness({ airports: two(), layoutOf: (icao) => (icao === 'AAAA' ? new Promise((resolve) => { release = resolve; }) : null) });
  const pending = at();
  await at(FAR);
  release(layout);
  await pending;
  assert.deepEqual([sim.asked.length, controller.getSnapshot().airport], [0, '']);
});

test('leaving while objects are asked for stops the placing at once', async () => {
  const answers = [];
  const { sim, controller, at } = harness({ airports: two(), answer: () => new Promise((resolve) => { answers.push(resolve); }) });
  const pending = at();
  await pause(0);
  const asked = sim.asked.length;
  assert.ok(asked > 0);
  answers.shift()();
  await pause(0);
  assert.equal(sim.live.size, 1);
  await at(FAR);
  assert.equal(sim.live.size, 0, 'removed at once');
  assert.equal(controller.getSnapshot().airport, '');
  answers.splice(0).forEach((resolve) => resolve());
  await pending;
  assert.deepEqual([sim.asked.length, sim.live.size], [asked, 0], 'late objects are removed, and no more are asked for');
});

test('the layout trouble is forgotten once the aircraft is elsewhere', async () => {
  const { controller, at } = harness({ layoutOf: async () => null });
  await at();
  assert.ok(controller.getSnapshot().trouble);
  await at(FAR);
  assert.equal(controller.getSnapshot().trouble, undefined);
});

test('a height the sim did not give is asked for again, a few times only', async () => {
  let clock = 0;
  let reads = 0;
  let answers = false;
  const live = new Set();
  let next = 0;
  const controller = createNotamSceneController({
    now: () => clock,
    sim: {
      isConnected: () => true,
      requestAirportLayout: async () => layout,
      createObject: async () => { live.add(next += 1); return { id: next }; },
      removeObject: (id) => live.delete(id),
      readHeight: async () => { reads += 1; return answers ? 0 : null; }
    }
  });
  controller.setBriefing([airport('TEST')]);
  controller.setEnabled(true);
  const at = async () => {
    clock += 6000;
    await controller.onPosition({ ...toLatLon(ORIGIN, { x: 0, z: 900 }), onGround: true, aglFt: 0 });
    await pause(0);
  };
  await at();
  const placed = live.size;
  await at();
  answers = true;
  await at();
  assert.equal(reads, 2 * placed);
  assert.ok(controller.getReport().outcome.objects.every((o) => o.heightChecked));

  answers = false;
  controller.setEnabled(false);
  controller.setEnabled(true);
  reads = 0;
  for (let i = 0; i < 10; i += 1) await at();
  assert.equal(reads, 3 * placed);
});

test('a failed layout at one airport does not hold up, or mark, the next', async () => {
  const { sim, controller, at } = harness({
    airports: [airport('AAAA'), airport('BBBB', toLatLon(ORIGIN, FAR))],
    layoutOf: async (icao) => (icao === 'AAAA' ? null : { ...layout, ...toLatLon(ORIGIN, FAR), runways: [{ ...layout.runways[0], ...toLatLon(ORIGIN, FAR) }] })
  });
  await at();
  assert.match(controller.getReport().problem, /layout/);
  await at({ x: FAR.x, z: 900 });
  assert.ok(sim.live.size > 0);
  assert.equal(controller.getSnapshot().airport, 'BBBB');
  assert.equal(controller.getReport().problem, '');
  controller.setEnabled(false);
  assert.equal(controller.getReport().problem, '');
});

test('an object the sim gives when the aircraft has come close is removed at once, without using up a try', async () => {
  const CLOSE = { x: -1500, z: 50 };
  const waiting = [];
  let slow = true;
  const { sim, controller, at } = harness({ answer: () => (slow ? new Promise((resolve) => { waiting.push(resolve); }) : undefined) });
  for (let round = 0; round < 6; round += 1) {
    const pending = at(undefined, 15000);
    await pause(0);
    const asked = sim.asked.length;
    assert.ok(waiting.length > 0, `asked in round ${round}`);
    await at(CLOSE);
    waiting.splice(0).forEach((resolve) => resolve());
    await pending;
    assert.equal(sim.live.size, 0, 'removed at once');
    await at();
    assert.equal(sim.asked.length, asked, 'not asked for again at once, also after moving away');
    for (let i = 0; i < 20; i += 1) await at(CLOSE);
    assert.equal(sim.asked.length, asked, 'nor while close');
  }
  // Held back for the clearance alone: that is the reason given, not a failure.
  assert.deepEqual(controller.getSnapshot().notShown.map((n) => [n.id, /aircraft/.test(n.reason)]), [['A1', true]]);
  slow = false;
  await at(undefined, 15000);
  assert.ok(sim.live.size > 0);
  assert.deepEqual(controller.getSnapshot().notShown, []);
  assert.deepEqual(controller.getSnapshot().partial, []);
});

test('a notice left incomplete by a late removal says so while it waits', async () => {
  const waiting = [];
  const { sim, controller, at } = harness({ answer: (title, n) => (n === 1 ? undefined : new Promise((resolve) => { waiting.push(resolve); })) });
  const pending = at();
  await pause(0);
  await at({ x: -1500, z: 50 });
  waiting.splice(0).forEach((resolve) => resolve());
  await pending;
  await at();
  assert.equal(sim.live.size, 1);
  assert.match(controller.getSnapshot().partial[0].reason, /came close/);
});

// ---------- Held notices ----------

// ---------- Removals the sim refuses ----------

/** A client on a stand-in handle that records what is sent. */
function removalClient() {
  const client = new SimConnectClient({ removeRetryMs: 5 });
  const handle = new EventEmitter();
  let sendId = 0;
  const sent = [];
  const send = (what) => (...args) => { sendId += 1; sent.push({ what, sendId, args }); return sendId; };
  Object.assign(handle, { subscribeToSystemEvent: () => {}, aICreateSimulatedObjectEx1: send('create'), aIRemoveObject: send('remove'), close: () => {} });
  client._sc = sc;
  client._handle = handle;
  client._registerScene(handle, sc);
  const of = (what) => sent.filter((m) => m.what === what);
  const assign = (id) => handle.emit('assignedObjectID', { requestID: of('create').at(-1).args[3], objectID: id });
  const refuse = () => handle.emit('exception', { sendId: of('remove').at(-1).sendId, exception: 3 });
  const placed = async (id, at = { lat: 25, lon: 121 }) => {
    const answer = client.createObject('Truck', at);
    assign(id);
    await answer;
  };
  return { client, handle, of, assign, refuse, placed };
}

test('a refused removal is tried three more times, and a new object for that place waits', async () => {
  const { client, of, assign, refuse, placed } = removalClient();
  await placed(7);
  client.removeObject(7);
  refuse();
  const again = client.createObject('Truck', { lat: 25, lon: 121 });
  client.createObject('Truck', { lat: 26, lon: 121 }, { timeoutMs: 5 });
  assert.equal(of('create').length, 2, 'only the one for another place is sent');
  for (let tries = 2; tries <= 4; tries += 1) {
    await until(() => of('remove').length === tries, `removal ${tries}`);
    assert.equal(of('create').length, 2);
    refuse();
  }
  // Given up: the object must not stay away for ever.
  await until(() => of('create').length === 3, 'the waiting one is sent');
  assign(8);
  assert.deepEqual(await again, { id: 8 });
  await pause(30);
  assert.equal(of('remove').length, 4);
});

test('a removal nothing is said about holds nothing up, and the next try or ObjectRemoved ends the wait', async () => {
  const { client, handle, of, assign, refuse, placed } = removalClient();
  await placed(7);
  client.removeObject(7);
  client.createObject('Truck', { lat: 25, lon: 121 }, { timeoutMs: 5 });
  assert.equal(of('create').length, 2, 'no confirmation is waited for');
  assign(9);

  client.removeObject(9);
  refuse();
  client.createObject('Truck', { lat: 25, lon: 121 }, { timeoutMs: 5 });
  await until(() => of('create').length === 3, 'sent once the retry was not refused');
  assert.equal(of('remove').length, 3);
  assign(10);

  client.removeObject(10);
  refuse();
  client.createObject('Truck', { lat: 25, lon: 121 }, { timeoutMs: 5 });
  handle.emit('eventAddRemove', { clientEventId: 2, data: 10 });
  await until(() => of('create').length === 4, 'the sim says it is gone');
  await pause(30);
  assert.equal(of('remove').length, 4, 'no further try');
});

test('a waiting creation is dropped when no longer wanted, and ends with the connection', async () => {
  const { client, handle, of, refuse, placed } = removalClient();
  await placed(7);
  client.removeObject(7);
  refuse();
  const unwanted = client.createObject('Truck', { lat: 25, lon: 121 }, { stillWanted: () => false });
  assert.equal(await unwanted, null);
  assert.equal(of('create').length, 1);

  client.removeObject(7);
  refuse();
  const cut = client.createObject('Truck', { lat: 25, lon: 121 });
  client._disconnect(handle, 'gone');
  assert.equal(await cut, null);
  await pause(30);
  assert.equal(of('remove').length, 3, 'nothing more is sent');
});

test('closing tries a refused removal again, within its time limit', async () => {
  const { bridge, connections, place } = await standInBridge();
  const [sim] = connections;
  await place(sim);
  let refused = false;
  const remove = (id) => { sim.live.delete(id); };
  sim.aIRemoveObject = (id) => {
    if (refused) return remove(id);
    refused = true;
    setImmediate(() => sim.emit('exception', { sendId: 999999, exception: 3 }));
    return 999999;
  };
  const started = Date.now();
  await bridge.close();
  assert.equal(sim.live.size, 0);
  assert.ok(Date.now() - started < 3500);
});

// ---------- Late answers about objects ----------

test('a height that arrives after the scene was left does not mark the model', async () => {
  const heights = [];
  let clock = 0;
  let next = 0;
  const controller = createNotamSceneController({
    now: () => clock,
    sim: {
      isConnected: () => true,
      requestAirportLayout: async () => layout,
      createObject: async () => ({ id: (next += 1) }),
      removeObject: () => {},
      readHeight: () => new Promise((resolve) => heights.push(resolve))
    }
  });
  controller.setBriefing([airport('TEST')]);
  controller.setEnabled(true);
  const at = () => { clock += 6000; return controller.onPosition({ ...toLatLon(ORIGIN, { x: 0, z: 900 }), onGround: true, aglFt: 0 }); };
  await at();
  await at();
  assert.ok(heights.length > 0);
  controller.setEnabled(false);
  heights.splice(0).forEach((resolve) => resolve(-800));
  await pause(0);
  assert.deepEqual(controller.getSnapshot().underground, []);
});

test('an object taken back for clearance leaves no earlier failure behind, and every notice says why', async () => {
  const waiting = [];
  let said = 'full';
  const { controller, at } = harness({ answer: () => (said === 'full' ? { failed: 11 } : new Promise((resolve) => { waiting.push(resolve); })) });
  await at();
  said = 'slow';
  const pending = at(undefined, 15000);
  await pause(0);
  await at({ x: -1500, z: 50 });
  waiting.splice(0).forEach((resolve) => resolve());
  await pending;
  for (const where of [{ x: -1500, z: 50 }, { x: 0, z: 900 }]) {
    await at(where);
    const { notShown, message } = controller.getSnapshot();
    assert.equal(notShown[0]?.id, 'A1');
    assert.match(notShown[0].reason, /aircraft/);
    assert.match(message, /aircraft/);
    assert.doesNotMatch(`${notShown[0].reason} ${message} ${controller.getReport().outcome.notices[0].reason}`, /sim|too many/);
  }
});

test('a notice held back before anything was asked says so too', async () => {
  const { sim, controller, at } = harness();
  await at({ x: -1500, z: 50 });
  assert.equal(sim.asked.length, 0);
  assert.match(controller.getSnapshot().notShown[0].reason, /aircraft is close/);
});
