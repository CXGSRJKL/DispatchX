/** Some models are created and then sink into the ground: they are found, removed and replaced. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as sc from 'node-simconnect';
import { toLatLon } from '../engine/airport-network.js';
import { createNotamSceneController, UNDERGROUND_FT } from '../bridge/notam-scene.mjs';
import { SimConnectClient } from '../bridge/simconnect-client.mjs';
import { ORIGIN, packet, pause, standInBridge, until } from './stand-in-sim.mjs';

const layout = {
  icao: 'TEST', ...ORIGIN, parkings: [],
  points: [{ x: -100, z: 500 }, { x: 100, z: 500 }],
  paths: [{ type: 1, start: 0, end: 1, name: 'A', width: 23 }],
  runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }]
};
const briefing = [{ icao: 'TEST', ...ORIGIN, highlights: [{ id: 'A1/26', kind: 'RUNWAY_CLOSED', text: 'RWY 09/27 CLSD', timing: 'ACTIVE' }] }];
const VEHICLE = 'DispatchX Airside Vehicle';
const FALLBACK = 'FSDT_FollowMe_class_B';

/** `height(title)` in feet above ground, or null when the sim does not answer. */
function scene(height) {
  const sim = { nextId: 1, live: new Map(), asked: [], reads: 0 };
  let clock = 0;
  const controller = createNotamSceneController({
    now: () => clock,
    sim: {
      isConnected: () => true,
      requestAirportLayout: async () => layout,
      createObject: async (title) => { const id = sim.nextId++; sim.live.set(id, title); sim.asked.push(title); return { id }; },
      removeObject: (id) => sim.live.delete(id),
      readHeight: async (id) => { sim.reads += 1; return height(sim.live.get(id)); }
    }
  });
  controller.setBriefing(briefing);
  controller.setEnabled(true);
  const at = async (waitMs = 2000) => {
    clock += waitMs;
    await controller.onPosition({ ...toLatLon(ORIGIN, { x: 0, z: 900 }), onGround: true, aglFt: 0 });
    await pause(0);
  };
  return { sim, controller, at };
}

const titles = (sim) => [...sim.live.values()];

test('a few seconds after placing, sunken objects are removed and the next model is used', async () => {
  const { sim, controller, at } = scene((title) => (title === VEHICLE ? -800 : 0));
  await at();
  const placed = sim.live.size;
  assert.ok(titles(sim).includes(VEHICLE));
  assert.equal(sim.reads, 0, 'not at once: the fault appears after about two seconds');
  await at();
  assert.equal(sim.reads, 0);
  await at(4000);
  assert.equal(sim.reads, placed);
  assert.ok(!titles(sim).includes(VEHICLE));
  assert.deepEqual(controller.getSnapshot().underground, [VEHICLE]);
  await at();
  assert.equal(sim.live.size, placed, 'replaced');
  assert.equal(titles(sim).filter((t) => t === FALLBACK).length, 2);
  await at(6000);
  assert.equal(sim.live.size, placed, 'the replacements stand');
  const asked = sim.asked.length;
  controller.setEnabled(false);
  controller.setEnabled(true);
  await at();
  assert.ok(!sim.asked.slice(asked).includes(VEHICLE), 'not asked for again in this session');
});

test('slopes and small offsets are not the fault', async () => {
  for (const feet of [-40, -UNDERGROUND_FT, -3, 0, 60]) {
    const { sim, controller, at } = scene(() => feet);
    await at();
    const placed = sim.live.size;
    await at(6000);
    assert.equal(sim.live.size, placed, `${feet} ft`);
    assert.deepEqual(controller.getSnapshot().underground, []);
    assert.ok(controller.getReport().outcome.objects.every((o) => o.heightChecked));
  }
});

test('without an answer the object stays and is not reported as checked', async () => {
  const { sim, controller, at } = scene(() => null);
  await at();
  const placed = sim.live.size;
  await at(6000);
  await at(6000);
  assert.equal(sim.live.size, placed);
  await at(6000);
  assert.equal(sim.reads, 3 * placed, 'asked three times in all');
  const { objects } = controller.getReport().outcome;
  assert.equal(objects.length, placed);
  assert.ok(objects.every((o) => o.heightChecked === false));
});

test('when every model sinks, the notice says why and nothing is asked for endlessly', async () => {
  const { sim, controller, at } = scene(() => -800);
  for (let i = 0; i < 8; i += 1) await at(6000);
  assert.equal(sim.live.size, 0);
  const { notShown, shown, missingModels } = controller.getSnapshot();
  assert.deepEqual([shown, missingModels], [[], []]);
  assert.match(notShown[0].reason, /below the ground/);
  assert.deepEqual(controller.getSnapshot().underground.sort(), ['DispatchX Airside Vehicle', 'DispatchX Barricade Pair', FALLBACK, 'FSDT_Pax_barrier_5m_YELLOW', 'Microsoft_EUR_Truck'].sort());
});

test('the bridge reads heights from the sim and replaces the sunken models', async () => {
  const { bridge, connections, snapshot, report, place } = await standInBridge({ heightCheckMs: 0, height: (title) => (title === VEHICLE ? -800 : 1) });
  try {
    const [sim] = connections;
    const placed = await place(sim);
    const vehicles = () => sim.requested.length;
    const asked = vehicles();
    await pause(250); // Past the 200 ms rate limit of positions.
    report(sim);
    await until(() => sim.heightReads.length >= placed, 'heights read');
    await pause(20);
    assert.deepEqual((await snapshot()).underground, [VEHICLE]);
    await pause(250);
    report(sim);
    await until(() => vehicles() > asked, 'replacements asked for');
    await pause(20);
    assert.equal(sim.live.size, placed);
    assert.deepEqual(sim.heightDefinition, ['PLANE ALT ABOVE GROUND'], 'defined once');
  } finally {
    await bridge.close();
  }
});

function client() {
  const sim = new SimConnectClient();
  const handle = new EventEmitter();
  let sendId = 0;
  const sent = [];
  for (const name of ['addToDataDefinition', 'requestDataOnSimObject', 'subscribeToSystemEvent']) {
    handle[name] = (...args) => { sendId += 1; sent.push({ name, sendId, args }); return sendId; };
  }
  sim._sc = sc;
  sim._handle = handle;
  sim._registerScene(handle, sc);
  const last = (name) => sent.filter((s) => s.name === name).at(-1);
  const answer = (requestID, feet, defineCount = 1) => handle.emit('simObjectData', { requestID, defineCount, data: packet((b) => b.writeFloat64(feet)) });
  return { sim, handle, sent, last, answer };
}

test('the sim client reads one object’s height once, and gives up without an answer', async () => {
  const { sim, handle, sent, last, answer } = client();
  const first = sim.readHeight(7);
  const [request, definition, objectId, period] = last('requestDataOnSimObject').args;
  assert.deepEqual([objectId, period, definition], [7, sc.SimConnectPeriod.ONCE, last('addToDataDefinition').args[0]]);
  assert.notEqual(definition, 1, 'not the position’s definition');
  answer(request, -800);
  assert.equal(await first, -800);

  assert.equal(await sim.readHeight(8, { timeoutMs: 5 }), null);
  const empty = sim.readHeight(8);
  answer(last('requestDataOnSimObject').args[0], -800, 0);
  assert.equal(await empty, null, 'an answer without the value is no answer');
  const refused = sim.readHeight(9);
  handle.emit('exception', { sendId: last('requestDataOnSimObject').sendId, exception: 3 });
  assert.equal(await refused, null);
  assert.equal(sent.filter((s) => s.name === 'addToDataDefinition').length, 3, 'a definition that may be lost is sent again');
});

test('height answers from a retired connection are ignored, and waiting ones end with it', async () => {
  const { sim, handle, last, answer } = client();
  const waiting = sim.readHeight(7);
  const [request] = last('requestDataOnSimObject').args;
  sim._disconnect(handle, 'gone');
  assert.equal(await waiting, null);
  assert.equal(await sim.readHeight(7), null, 'not connected');
  answer(request, -800); // Late, from the old connection.

  const next = client();
  const again = next.sim.readHeight(7);
  const [second] = next.last('requestDataOnSimObject').args;
  next.sim._handle = null; // Retired, but still reporting.
  next.answer(second, -800);
  next.sim.stop();
  assert.equal(await again, null);
});
