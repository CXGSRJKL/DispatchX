/** Airports whose position is not in the flight plan, so only the sim knows it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { toLatLon } from '../engine/airport-network.js';
import { createNotamSceneController } from '../bridge/notam-scene.mjs';
import { ORIGIN } from './stand-in-sim.mjs';

const layout = {
  icao: 'NPOS', ...ORIGIN, parkings: [], points: [], paths: [],
  runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }]
};
const unplaced = [{ icao: 'NPOS', lat: null, lon: null, highlights: [{ id: 'P1', kind: 'RUNWAY_CLOSED', text: 'RWY 09/27 CLSD', timing: 'ACTIVE' }], others: [] }];

function scene(answer) {
  const sim = { connected: true, lookups: [], nextId: 1, live: new Set() };
  let clock = 0;
  const controller = createNotamSceneController({
    now: () => clock,
    sim: {
      isConnected: () => sim.connected,
      requestAirportLayout: async (icao) => { sim.lookups.push(clock); return answer(icao, sim.lookups.length); },
      createObject: async () => { const id = sim.nextId++; sim.live.add(id); return { id }; },
      removeObject: (id) => sim.live.delete(id)
    }
  });
  controller.setBriefing(unplaced);
  controller.setEnabled(true);
  const at = async (waitMs = 2000, where = { x: 0, z: 900 }) => {
    clock += waitMs;
    await controller.onPosition({ ...toLatLon(ORIGIN, where), onGround: true, aglFt: 0 });
  };
  return { sim, controller, at };
}

test('the sim is asked where an airport without a position is, and its objects follow', async () => {
  const { sim, controller, at } = scene(() => layout);
  assert.match(controller.getSnapshot().message, /say where NPOS is/);
  assert.equal(sim.lookups.length, 0, 'nothing is asked before the sim sends a position');
  await at();
  assert.ok(sim.live.size > 0);
  assert.equal(controller.getSnapshot().airport, 'NPOS');
  const asked = sim.lookups.length;
  assert.equal(asked, 1, 'the answer with the position also gives the layout');
  await at();
  await at();
  assert.equal(sim.lookups.length, asked);
  // Far away: the position is known now, so the sim is not asked again.
  await at(2000, { x: 100000, z: 0 });
  assert.equal(sim.live.size, 0);
  assert.match(controller.getSnapshot().message, /near NPOS/);
  assert.equal(sim.lookups.length, asked);
});

test('an airport the sim does not give is asked about rarely: after 15, 30, then every 60 seconds', async () => {
  const { sim, controller, at } = scene(() => null);
  for (let i = 0; i < 150; i += 1) await at();
  const gaps = sim.lookups.slice(1).map((t, i) => t - sim.lookups[i]);
  assert.deepEqual(gaps.slice(0, 2), [16000, 30000]);
  assert.ok(gaps.slice(2).every((gap) => gap === 60000), `${gaps}`);
  assert.equal(sim.live.size, 0);
  assert.match(controller.getSnapshot().message, /did not give the position of NPOS/);
  // A new connection asks at once again.
  const before = sim.lookups.length;
  controller.onDisconnect();
  await at();
  assert.equal(sim.lookups.length, before + 1);
});

test('a new list while the sim is being asked does not place the old one', async () => {
  let release;
  const { sim, controller, at } = scene(() => new Promise((resolve) => { release = resolve; }));
  const pending = at();
  controller.setBriefing([{ ...unplaced[0], icao: 'OTHR' }]);
  release(layout);
  await pending;
  assert.equal(sim.live.size, 0);
});
