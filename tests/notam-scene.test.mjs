import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import * as sc from 'node-simconnect';
import { readNotamPlaces } from '../engine/notam-places.js';
import { toLatLon, toLocal } from '../engine/airport-network.js';
import { MAX_SCENE_OBJECTS, buildNotamScene } from '../engine/notam-scene.js';
import { createNotamSceneController } from '../bridge/notam-scene.mjs';
import { createLayoutReader, defineAirportLayout } from '../bridge/airport-layout.mjs';
import { SimConnectClient } from '../bridge/simconnect-client.mjs';
import { createAcarsServer } from '../bridge/server.mjs';
import { renderNotamBriefing, renderNotamSceneControl } from '../ui/notam-view.js';

const places = (kind, text) => readNotamPlaces({ kind, text }).places;
const section = (name, from, to) => ({ type: 'TAXIWAY', name, from, to });

/**
 * Test airport, metres: runway 09/27 along z=0 from x=-1500 to 1500, taxiway A parallel at z=200,
 * B and C joining A to the runway at x=-400 and x=400, and stand 12 at (0, 330) with its lead-in.
 */
function layout() {
  const points = [
    { x: -1500, z: 200 }, { x: -400, z: 200 }, { x: 400, z: 200 }, { x: 1500, z: 200 },
    { x: -400, z: 0 }, { x: 400, z: 0 }, { x: 0, z: 200 }
  ];
  const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });
  return {
    icao: 'TEST', lat: 25, lon: 121, points,
    runways: [{ lat: 25, lon: 121, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }],
    parkings: [{ name: 1, suffix: 0, number: 12, x: 0, z: 330, headingDeg: 0, radius: 20 }],
    paths: [taxi(0, 1, 'A'), taxi(1, 6, 'A'), taxi(6, 2, 'A'), taxi(2, 3, 'A'), taxi(1, 4, 'B'), taxi(2, 5, 'C'), { type: 3, start: 6, end: 0, name: '', width: 30 }]
  };
}

const notam = (kind, text, extra = {}) => ({ id: 'A1/26', kind, text, timing: 'ACTIVE', ...extra });
const airport = (highlights, extra = {}) => ({ icao: 'TEST', lat: 25, lon: 121, highlights, ...extra });
const local = (objects) => objects.map((o) => ({ ...o, ...toLocal({ lat: 25, lon: 121 }, o.lat, o.lon) }));

test('taxiway sections are read from the usual wordings', () => {
  const s4s5 = [section('S', { taxiway: 'S4' }, { taxiway: 'S5' })];
  assert.deepEqual(places('TAXIWAY_CLOSED', 'PORTION OF TWY S BTN S4(EXCLUDED) AND S5(EXCLUDED)\nCLSD DUE TO WIP.'), s4s5);
  assert.deepEqual(places('TAXIWAY_CLOSED', 'TWY S CLSD BTN TWY S4 AND TWY S5.'), s4s5);
  assert.deepEqual(places('TAXIWAY_CLOSED', 'THE FLW TWY AND TXL CLSD DUE WIP:\nTWY E BTN TWY E3 AND TWY F5\nTXL E3 ABM STAND 709'), [section('E', { taxiway: 'E3' }, { taxiway: 'F5' })]);
  assert.deepEqual(places('TAXIWAY_CLOSED', 'TWY K BTN RWY 7L/25R AND TWY B CLSD'), [section('K', { runway: '07L' }, { taxiway: 'B' })]);
  assert.deepEqual(places('TAXIWAY_CLOSED', 'TWY S, S4 AND TWY K CLSD'), [section('S', null, null), section('S4', null, null), section('K', null, null)]);
});

test('a closure that is only partly understood gives no place', () => {
  for (const words of [
    'PORTION OF TWY L BEHIND PRKG BAY 525 CLSD FOR ACFT PRKG AND TOWING.',
    'TWY K CLSD NORTH OF TWY B',
    'PORTION OF TWY K CLSD',
    'APRON EAST OF TWY K CLSD',
    'INTERSECTION OF TWY A AND TWY B CLSD',
    'TWY E1 THRU E5 CLSD',
    'TWY A BTN STAND 5 AND STAND 9 CLSD'
  ]) assert.deepEqual(places('TAXIWAY_CLOSED', words), [], words);
  assert.deepEqual(places('TAXIWAY_CLOSED', 'TWY A BTN B AND C AVBL. TWY D NORTH CLSD'), []);
  assert.deepEqual(places('RUNWAY_CLOSED', 'RWY 07L/25R BTN TWY A AND TWY B CLSD'), []);
});

test('runways, stands, coordinates and threshold offsets are read', () => {
  assert.deepEqual(places('RUNWAY_CLOSED', 'RWY 4L/22R CLSD DUE MAINT'), [{ type: 'RUNWAY', ends: ['04L', '22R'] }]);
  assert.deepEqual(places('STAND_CLOSED', 'PRKG BAY 516 AND 517 CLSD DUE TO WIP.'), [{ type: 'STAND', id: '516' }, { type: 'STAND', id: '517' }]);
  const [point] = places('OBSTACLE', 'CRANE AT PSN 512833N 0002826W');
  assert.ok(Math.abs(point.lat - 51.475833) < 1e-5 && Math.abs(point.lon + 0.473889) < 1e-5);
  assert.deepEqual(places('OBSTACLE', 'CRANE ERECTED 510M BEYOND THR 04 AND 330M RIGHT OF RCL, 138FT AMSL'), [{ type: 'THRESHOLD', runway: '04', beyondM: 510, rightM: 330 }]);
  assert.match(readNotamPlaces({ kind: 'OBSTACLE', text: 'MAST AT PSN 512833N 0002826W' }).reason, /no matching model/);
});

test('local metres and coordinates convert both ways', () => {
  const origin = { lat: 25, lon: 121 };
  const back = toLocal(origin, ...Object.values(toLatLon(origin, { x: 1234, z: -987 })));
  assert.ok(Math.hypot(back.x - 1234, back.z + 987) < 0.01);
});

test('a closed section gets a barrier row inside each end, clear of the open taxiways', () => {
  const { items, skipped } = buildNotamScene(airport([notam('TAXIWAY_CLOSED', 'TWY A BTN TWY B AND TWY C CLSD DUE WIP')]), layout());
  assert.deepEqual(skipped, []);
  const objects = local(items[0].objects);
  const rows = objects.slice(0, 10);
  assert.equal(rows.filter((o) => o.role === 'BARRIER').length, 8);
  assert.equal(rows.filter((o) => o.role === 'WORKS_VEHICLE').length, 2);
  for (const o of rows) {
    assert.ok(Math.abs(o.z - 200) < 12, 'on taxiway A');
    assert.ok(Math.abs(o.x) < 400 - 23 / 2 && Math.abs(o.x) > 300, `beside a junction but not in it: ${o.x}`);
  }
  assert.ok(rows.some((o) => o.x < 0) && rows.some((o) => o.x > 0));
});

test('works get floodlights along the whole closed part and equipment that does not overlap', () => {
  const run = (text) => local(buildNotamScene(airport([notam('TAXIWAY_CLOSED', text)]), layout()).items[0].objects);
  const objects = run('TWY A BTN TWY B AND TWY C CLSD DUE WIP');
  const towers = objects.filter((o) => o.role === 'LIGHT_TOWER').sort((a, b) => a.x - b.x);
  assert.ok(towers.length >= 12 && towers[0].x < -330 && towers.at(-1).x > 330);
  towers.forEach((t, i) => {
    if (i) assert.ok(t.x - towers[i - 1].x < 60, 'no dark gap');
    const ahead = { x: t.x + Math.sin((t.heading * Math.PI) / 180) * 5, z: t.z + Math.cos((t.heading * Math.PI) / 180) * 5 };
    assert.ok(Math.abs(ahead.z - 200) < Math.abs(t.z - 200), 'faces the middle of the taxiway');
  });
  for (const role of ['EXCAVATOR', 'MATERIALS', 'CREW', 'CRANE']) assert.ok(objects.some((o) => o.role === role), role);
  const extras = objects.slice(10);
  extras.forEach((a, i) => extras.slice(i + 1).forEach((b) => assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 3.4, `${a.role} and ${b.role}`)));
  assert.ok(extras.every((o) => Math.abs(o.x) < 390 && Math.abs(o.z - 200) < 14));
  assert.equal(run('TWY A BTN TWY B AND TWY C CLSD FOR ACFT PRKG').length, 10, 'no work site without works');
});

/** The test airport with taxiway D joining A in the middle and leading to a parallel taxiway F. */
function withSideTaxiway(crossing = false) {
  const l = layout();
  l.parkings = [];
  l.paths = l.paths.filter((p) => p.type !== 3);
  // D fans out where it meets A and F, like real taxiways do: 7 is its neck.
  l.points.push({ x: 0, z: 290 }, { x: -30, z: 200 }, { x: 30, z: 200 }, { x: -600, z: 400 }, { x: 0, z: 400 }, { x: 600, z: 400 }, { x: 0, z: 0 });
  const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });
  l.paths = l.paths.filter((p) => !(p.name === 'A' && (p.start === 6 || p.end === 6)));
  l.paths.push(taxi(1, 8, 'A'), taxi(8, 6, 'A'), taxi(6, 9, 'A'), taxi(9, 2, 'A'), taxi(8, 7, 'D'), taxi(6, 7, 'D'), taxi(9, 7, 'D'), taxi(7, 11, 'D'), taxi(10, 11, 'F'), taxi(11, 12, 'F'));
  if (crossing) l.paths.push(taxi(6, 13, 'D'));
  return l;
}

test('a side taxiway into the closed part gets its own row across its neck', () => {
  const text = 'TWY A BTN TWY B AND TWY C CLSD DUE WIP';
  const { items, skipped } = buildNotamScene(airport([notam('TAXIWAY_CLOSED', text)]), withSideTaxiway());
  assert.deepEqual(skipped, []);
  const row = local(items[0].objects).filter((o) => o.role === 'BARRIER').slice(8);
  assert.equal(row.length, 4);
  for (const o of row) assert.ok(Math.abs(o.x) < 10 && o.z > 235 && o.z < 372, `on D, off A and F: ${o.x}, ${o.z}`);
  assert.ok(Math.max(...row.map((o) => o.z)) - Math.min(...row.map((o) => o.z)) < 1, 'straight across');

  const open = buildNotamScene(airport([notam('TAXIWAY_CLOSED', text)]), withSideTaxiway(true));
  const objects = local(open.items[0].objects);
  assert.equal(objects.filter((o) => o.role === 'BARRIER').length, 8);
  assert.match(open.skipped[0].reason, /D crosses the closed part and was left open/);
  assert.ok(objects.every((o) => Math.abs(o.x) > 12), 'the open crossing stays free of lights and machines');
});

test('a whole taxiway is closed at both ends; unknown names and tight sections are left out', () => {
  const run = (text) => buildNotamScene(airport([notam('TAXIWAY_CLOSED', text)]), layout());
  const whole = local(run('TWY A CLSD').items[0].objects);
  assert.ok(Math.min(...whole.map((o) => o.x)) < -1400 && Math.max(...whole.map((o) => o.x)) > 1400);
  assert.match(run('TWY Z CLSD').skipped[0].reason, /not named in this scenery/);
  assert.match(run('TWY A BTN TWY B AND TWY Q CLSD').skipped[0].reason, /does not meet Q/);

  const tight = layout();
  tight.points[1].x = -30;
  tight.points[2].x = 30;
  assert.match(buildNotamScene(airport([notam('TAXIWAY_CLOSED', 'TWY A BTN B AND C CLSD')]), tight).skipped[0].reason, /no spot on A/);
});

test('a closed runway is marked at both ends, unless the plan uses it', () => {
  const closure = [notam('RUNWAY_CLOSED', 'RWY 09/27 CLSD')];
  const objects = local(buildNotamScene(airport(closure), layout()).items[0].objects);
  assert.ok(objects.every((o) => Math.abs(o.z) < 15 && Math.abs(o.x) > 1300 && Math.abs(o.x) < 1450));
  const planned = buildNotamScene(airport(closure, { plannedRunway: '27' }), layout());
  assert.equal(planned.items.length, 0);
  assert.match(planned.skipped[0].reason, /uses runway 27/);
});

test('a magnetic runway heading is corrected from the runway lines of the taxi network', () => {
  const skewed = layout();
  skewed.runways[0].headingDeg = 95;
  skewed.points.push({ x: -1500, z: 0 }, { x: 1500, z: 0 });
  skewed.paths.push({ type: 2, start: 7, end: 8, name: '', width: 45 });
  const objects = local(buildNotamScene(airport([notam('RUNWAY_CLOSED', 'RWY 09/27 CLSD')]), skewed).items[0].objects);
  assert.ok(objects.every((o) => Math.abs(o.z) < 15));
});

test('stands and cranes are placed, but never on or beside open pavement', () => {
  const stand = buildNotamScene(airport([notam('STAND_CLOSED', 'STAND 12 CLSD')]), layout());
  assert.ok(local(stand.items[0].objects).every((o) => Math.abs(o.x) < 10 && Math.abs(o.z - 330) < 10));

  const crane = (x, z) => {
    const { lat, lon } = toLatLon({ lat: 25, lon: 121 }, { x, z });
    const dms = (v, width) => { const s = Math.round(v * 3600); return `${String(Math.floor(s / 3600)).padStart(width, '0')}${String(Math.floor(s / 60) % 60).padStart(2, '0')}${String(s % 60).padStart(2, '0')}`; };
    return buildNotamScene(airport([notam('OBSTACLE', `CRANE AT PSN ${dms(lat, 2)}N ${dms(lon, 3)}E`)]), layout());
  };
  assert.equal(crane(900, 700).items[0].objects[0].role, 'CRANE');
  assert.match(crane(900, 200).skipped[0].reason, /too close/);
  assert.match(crane(900, 40).skipped[0].reason, /too close/);
  assert.match(crane(9000, 700).skipped[0].reason, /too far/);

  const relative = local(buildNotamScene(airport([notam('OBSTACLE', 'CRANE 500M BEYOND THR 27 AND 300M LEFT OF RCL')]), layout()).items[0].objects);
  assert.ok(Math.abs(relative[0].x - 1000) < 1 && Math.abs(relative[0].z + 300) < 1, 'landing west, left is south');
});

test('only notices active at flight time are placed, up to the object limit', () => {
  const text = 'TWY A BTN TWY B AND TWY C CLSD';
  const { items, skipped } = buildNotamScene(airport([
    notam('TAXIWAY_CLOSED', text, { id: 'A1/26', timing: 'LATER' }),
    notam('TAXIWAY_CLOSED', text, { id: 'A2/26', timing: 'CHECK' }),
    ...Array.from({ length: 12 }, (_, i) => notam('TAXIWAY_CLOSED', text, { id: `B${i}/26` }))
  ]), layout());
  assert.deepEqual(skipped[0], { id: 'A2/26', reason: 'its hours need checking' });
  assert.ok(items.reduce((n, i) => n + i.objects.length, 0) <= MAX_SCENE_OBJECTS);
  assert.match(skipped.at(-1).reason, /object limit/);
});

// ---------- Placing and removing ----------

function fakeSim(overrides = {}) {
  const sim = {
    connected: true, nextId: 1, live: new Map(), layouts: 0,
    isConnected: () => sim.connected,
    requestAirportLayout: async () => { sim.layouts += 1; return layout(); },
    createObject: async (title) => { const id = sim.nextId++; sim.live.set(id, title); return { id }; },
    removeObject: (id) => sim.live.delete(id),
    ...overrides
  };
  return sim;
}

function controller(sim) {
  let clock = 0;
  const scene = createNotamSceneController({ sim, now: () => clock });
  scene.setBriefing([airport([notam('TAXIWAY_CLOSED', 'TWY A BTN TWY B AND TWY C CLSD')])]);
  const at = (x, z, extra = {}) => { clock += 2000; return scene.onPosition({ ...toLatLon({ lat: 25, lon: 121 }, { x, z }), onGround: true, aglFt: 0, ...extra }); };
  return { scene, at, wait: (ms) => { clock += ms; } };
}

test('nothing is placed until switched on, and switching off removes everything', async () => {
  const sim = fakeSim();
  const { scene, at } = controller(sim);
  await at(1400, 600);
  assert.equal(sim.live.size, 0);
  scene.setEnabled(true);
  await at(1400, 600);
  assert.equal(sim.live.size, 10);
  assert.deepEqual(scene.getSnapshot().shown, ['A1/26']);
  await at(1400, 600);
  assert.equal(sim.live.size, 10, 'not placed twice');
  scene.setEnabled(false);
  assert.equal(sim.live.size, 0);
});

test('objects wait while the aircraft is close, appear on approach and go when it leaves', async () => {
  const sim = fakeSim();
  const { scene, at } = controller(sim);
  scene.setEnabled(true);
  await at(0, 260);
  assert.equal(sim.live.size, 0);
  assert.match(scene.getSnapshot().message, /your aircraft is close/);
  await at(0, 900);
  assert.equal(sim.live.size, 10);
  await at(15000, 0, { onGround: false, aglFt: 3000 });
  assert.equal(sim.live.size, 10, 'kept until well clear');
  await at(21000, 0, { onGround: false, aglFt: 3000 });
  assert.equal(sim.live.size, 0);
  await at(9000, 0, { onGround: false, aglFt: 30000 });
  assert.equal(sim.live.size, 0, 'nothing when passing overhead');
  await at(9000, 0, { onGround: false, aglFt: 2500 });
  assert.equal(sim.live.size, 10);
});

test('a refused model falls back to the next one and is not asked for again', async () => {
  const asked = [];
  const sim = fakeSim();
  const create = sim.createObject;
  sim.createObject = async (title) => { asked.push(title); return /^(FSDT_|DispatchX)/.test(title) ? { refused: true } : create(title); };
  const { scene, at } = controller(sim);
  scene.setEnabled(true);
  await at(0, 900);
  assert.deepEqual([...sim.live.values()], ['Microsoft_EUR_Truck', 'Microsoft_EUR_Truck'], 'vehicles still mark the closure without any barrier model');
  assert.deepEqual(scene.getSnapshot().missingModels.sort(), ['DispatchX Airside Vehicle', 'DispatchX Barricade Pair', 'FSDT_FollowMe_class_B', 'FSDT_Pax_barrier_5m_YELLOW']);
  const before = asked.length;
  scene.setEnabled(false);
  scene.setEnabled(true);
  await at(0, 900);
  assert.equal(asked.length - before, 2);
});

test('objects that arrive after switching off are removed again', async () => {
  let release;
  const sim = fakeSim();
  const create = sim.createObject;
  const gate = new Promise((resolve) => { release = resolve; });
  sim.createObject = async (title) => { await gate; return create(title); };
  const { scene, at } = controller(sim);
  scene.setEnabled(true);
  const pending = at(0, 900);
  await new Promise((resolve) => setImmediate(resolve));
  scene.setEnabled(false);
  release();
  await pending;
  assert.equal(sim.live.size, 0);
});

test('a restarted flight gets its objects back, but not endlessly; a missing layout is retried later', async () => {
  const sim = fakeSim();
  const { scene, at } = controller(sim);
  scene.setEnabled(true);
  await at(0, 900);
  for (let round = 0; round < 5; round += 1) {
    for (const id of [...sim.live.keys()]) { sim.live.delete(id); scene.onObjectRemoved(id); }
    await at(0, 900);
  }
  assert.equal(sim.live.size, 0);
  assert.match(scene.getSnapshot().notShown.at(-1).reason, /keeps removing/);

  const silent = fakeSim({ requestAirportLayout: async () => { silent.layouts += 1; return null; } });
  const second = controller(silent);
  second.scene.setEnabled(true);
  await second.at(0, 900);
  await second.at(0, 900);
  assert.equal(silent.layouts, 1);
  second.wait(15000);
  await second.at(0, 900);
  assert.equal(silent.layouts, 2);
});

// ---------- Sim messages ----------

test('the layout reader follows the requested field order', () => {
  const fields = [];
  defineAirportLayout({ addToFacilityDefinition: (id, field) => fields.push(field) }, 11);
  assert.equal(fields.filter((f) => f.startsWith('OPEN ')).length, fields.filter((f) => f.startsWith('CLOSE ')).length);
  assert.ok(fields.includes('NAME_INDEX') && fields.includes('BIAS_X'));

  const reader = createLayoutReader('TEST', sc.FacilityDataType);
  const send = (type, itemIndex, write) => {
    const data = new sc.RawBuffer(256);
    write(data);
    reader.accept({ type, itemIndex, data: new sc.RawBuffer(data.getBuffer()) });
  };
  const T = sc.FacilityDataType;
  send(T.AIRPORT, 0, (b) => { b.writeFloat64(25); b.writeFloat64(121); });
  send(T.RUNWAY, 0, (b) => { b.writeFloat64(25); b.writeFloat64(121); b.writeFloat32(53); b.writeFloat32(3660); b.writeFloat32(60); [5, 1, 23, 2].forEach((v) => b.writeInt32(v)); });
  for (const [i, x] of [[1, 100], [0, -100]]) send(T.TAXI_POINT, i, (b) => { b.writeInt32(1); b.writeFloat32(x); b.writeFloat32(5); });
  send(T.TAXI_PATH, 0, (b) => { b.writeInt32(1); b.writeFloat32(23); b.writeInt32(0); b.writeInt32(1); b.writeInt32(1); });
  send(T.TAXI_NAME, 0, (b) => b.writeString32(''));
  send(T.TAXI_NAME, 1, (b) => b.writeString32('S4'));
  const result = reader.finish();
  assert.deepEqual([result.runways[0].primary, result.runways[0].secondary], ['05L', '23R']);
  assert.deepEqual(result.points.map((p) => p.x), [-100, 100], 'placed by index, not by arrival');
  assert.deepEqual(result.paths[0], { type: 1, width: 23, start: 0, end: 1, name: 'S4' });
  assert.equal(createLayoutReader('NONE', T).finish(), null);
});

test('the sim client matches answers to requests, reports refused models and removes late objects', async () => {
  const client = new SimConnectClient();
  const handle = new EventEmitter();
  const removed = [];
  let sendId = 0;
  const created = [];
  Object.assign(handle, {
    addToFacilityDefinition: () => {}, subscribeToSystemEvent: () => {},
    aICreateSimulatedObjectEx1: (title, livery, position, requestId) => { created.push({ title, position, requestId }); sendId += 1; return sendId; },
    aIRemoveObject: (id) => removed.push(id)
  });
  client._sc = sc;
  client._handle = handle;
  client._registerScene(handle, sc);

  const placed = client.createObject('Truck', { lat: 25, lon: 121, heading: 90 });
  handle.emit('assignedObjectID', { requestID: created[0].requestId, objectID: 77 });
  assert.deepEqual(await placed, { id: 77 });
  assert.deepEqual([created[0].position.latitude, created[0].position.heading, created[0].position.onGround], [25, 90, true]);

  const missing = client.createObject('No such model', { lat: 25, lon: 121 });
  handle.emit('exception', { sendId: 2, exception: 22 });
  assert.deepEqual(await missing, { refused: true });

  assert.equal(await client.createObject('Slow', { lat: 25, lon: 121 }, { timeoutMs: 5 }), null);
  handle.emit('assignedObjectID', { requestID: created[2].requestId, objectID: 99 });
  assert.deepEqual(removed, [99]);
});

/** Stand-in for one sim connection: accepts every call and numbers the messages like the real one. */
function fakeHandle() {
  const handle = new EventEmitter();
  let sendId = 0;
  handle.calls = [];
  return new Proxy(handle, {
    get: (target, key) => (key in target ? target[key] : (...args) => { sendId += 1; target.calls.push([key, sendId, ...args]); return sendId; })
  });
}

function answerLayout(handle, requestId) {
  const send = (type, write) => {
    const data = new sc.RawBuffer(256);
    write(data);
    handle.emit('facilityData', { userRequestId: requestId, type, itemIndex: 0, data: new sc.RawBuffer(data.getBuffer()) });
  };
  send(sc.FacilityDataType.AIRPORT, (b) => { b.writeFloat64(25); b.writeFloat64(121); });
  send(sc.FacilityDataType.TAXI_PATH, (b) => { b.writeInt32(1); b.writeFloat32(23); b.writeInt32(0); b.writeInt32(1); b.writeInt32(0); });
  handle.emit('facilityDataEnd', { userRequestId: requestId });
}

const until = async (check) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5)); assert.ok(check()); };

test('a layout definition refused while the sim is loading is sent again, a working one is kept', async () => {
  const client = new SimConnectClient();
  const handle = fakeHandle();
  client._sc = sc;
  client._handle = handle;
  client._registerScene(handle, sc);
  const sent = (name) => handle.calls.filter(([key]) => key === name);

  const early = client.requestAirportLayout('TEST');
  handle.emit('exception', { sendId: sent('addToFacilityDefinition')[3][1], exception: 1 });
  assert.equal(await early, null, 'a layout with a refused field is not trusted');

  const second = client.requestAirportLayout('TEST');
  const [, , definition, request] = sent('requestFacilityData').at(-1);
  assert.notEqual(definition, sent('requestFacilityData')[0][2]);
  answerLayout(handle, request);
  assert.equal((await second).paths.length, 1);

  const fields = sent('addToFacilityDefinition').length;
  const third = client.requestAirportLayout('TEST');
  assert.equal(sent('addToFacilityDefinition').length, fields);
  answerLayout(handle, sent('requestFacilityData').at(-1)[3]);
  assert.equal((await third).lat, 25);
});

test('a sim restart ends on one new connection with the best protocol, whatever the old one still reports', async () => {
  const handles = [];
  const protocols = [];
  let listening = true;
  const open = async (name, protocol) => {
    protocols.push(protocol);
    if (!listening) throw Object.assign(new Error(''), { code: 'ECONNREFUSED' });
    handles.push(fakeHandle());
    return { recvOpen: { applicationName: 'SunRise' }, handle: handles.at(-1) };
  };
  const statuses = [];
  const client = new SimConnectClient({ reconnectMs: 5, loadSimConnect: async () => ({ ...sc, open }), onStatus: (s) => statuses.push(s.status) });
  await client.start();
  assert.equal(handles.length, 1);
  listening = false;
  handles[0].emit('quit');
  await until(() => protocols.length >= 4);
  assert.ok(protocols.every((p) => p === sc.Protocol.SunRise), 'never settles for an older protocol while the sim starts');
  listening = true;
  await until(() => handles.length === 2);
  handles[0].emit('close');
  handles[0].emit('error', new Error('late'));
  assert.equal(statuses.at(-1), 'CONNECTED');
  const layoutRequest = client.requestAirportLayout('TEST');
  answerLayout(handles[1], handles[1].calls.filter(([key]) => key === 'requestFacilityData').at(-1)[3]);
  assert.equal((await layoutRequest).lat, 25);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(handles.length, 2, 'no second connection beside the live one');
  client.stop();
});

test('a sim that answers too late while starting still ends on the newest protocol', async () => {
  const run = async (answers) => {
    const opened = [];
    const open = async (name, protocol) => {
      if (!answers(protocol, opened)) throw new Error('Open timeout');
      const handle = fakeHandle();
      opened.push({ protocol, handle });
      return { recvOpen: { applicationName: 'Sim' }, handle };
    };
    const client = new SimConnectClient({ loadSimConnect: async () => ({ ...sc, open }) });
    await client.start();
    const used = opened.find((o) => o.handle === client._handle);
    const closed = opened.filter((o) => o !== used).every((o) => o.handle.calls.some(([key]) => key === 'close'));
    client.stop();
    return { protocol: used.protocol, closed };
  };
  let attempts = 0;
  assert.deepEqual(await run(() => { attempts += 1; return attempts > 2; }), { protocol: sc.Protocol.SunRise, closed: true });
  assert.deepEqual(await run((protocol) => protocol === sc.Protocol.KittyHawk), { protocol: sc.Protocol.KittyHawk, closed: true }, 'MSFS 2020 keeps its own');
});

test('the bridge offers the switch, off by default, and checks what it is sent', async () => {
  const bridge = createAcarsServer({ port: 0, enableSimConnect: false, careerFilePath: path.join(os.tmpdir(), `dispatchx-notam-scene-${process.pid}`, 'career.json'), simbriefFetcher: async () => ({ notams: [airport([])] }) });
  const info = await bridge.start();
  const base = `http://${info.host}:${info.port}`;
  const post = (body) => fetch(`${base}/api/notam-scene`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await (await fetch(`${base}/api/acars/status`)).json()).notamScene.enabled, false);
    assert.match((await (await post({ enabled: true })).json()).notamScene.message, /Pull your SimBrief OFP/);
    await post({ enabled: false });
    const handedOver = await (await post({ enabled: true, notams: [airport([])] })).json();
    assert.match(handedOver.notamScene.message, /Waiting for the sim/, 'an OFP the page still has is enough after a bridge restart');
    await fetch(`${base}/api/simbrief?username=x`);
    assert.match((await (await fetch(`${base}/api/acars/status`)).json()).notamScene.message, /Waiting for the sim/);
    assert.equal((await post({ enabled: 'yes' })).status, 400);
    await post({ enabled: false });
    const again = await (await post({ enabled: true, notams: [airport([], { icao: 'NEW' })] })).json();
    assert.equal(again.notamScene.enabled, true);
  } finally {
    await bridge.close();
  }
});

test('the control shows the state and escapes outside text', () => {
  const html = renderNotamSceneControl({ enabled: true, airport: 'RCTP', objects: 10, shown: ['A1/26'], notShown: [{ id: '<b>', reason: 'x' }], missingModels: ['DispatchX Barricade Pair'], message: '' });
  assert.match(html, /Not found in the sim: DispatchX Barricade Pair/);
  assert.match(html, /checked/);
  assert.match(html, /RCTP: 1 notice shown with 10 objects \(A1\/26\)/);
  assert.doesNotMatch(html, /<b>/);
});

test('the page says why a notice is held, only partly shown or sunken', () => {
  const html = renderNotamSceneControl({ enabled: true, airport: 'RCTP', objects: 4, shown: ['A1/26'], partial: [{ id: 'A1/26', reason: 'D <crosses>' }], notShown: [], missingModels: [], underground: ['Truck <b>'], message: '' });
  assert.match(html, /1 notice only partly shown/);
  assert.match(html, /D &lt;crosses&gt;/);
  assert.match(html, /underground: Truck &lt;b&gt;/);
  const notice = { id: 'A2/26', kind: 'TAXIWAY_CLOSED', text: 'TWY A CLSD', timing: 'ACTIVE', hold: 'a later <notice> opens it' };
  const list = renderNotamBriefing({ notams: [{ role: 'Departure', icao: 'RCTP', highlights: [notice], others: [] }] });
  assert.match(list, /Not placed in the sim: a later &lt;notice&gt; opens it/);
});
