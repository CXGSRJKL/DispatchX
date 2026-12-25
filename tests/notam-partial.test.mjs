/** Two review findings: a slow sim is not a refusal, and a partly shown notice is counted once. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { toLatLon } from '../engine/airport-network.js';
import { createNotamSceneController } from '../bridge/notam-scene.mjs';
import { ORIGIN } from './stand-in-sim.mjs';

/** Runway 09/27 along z=0 and taxiway A along z=200, with D leaving A; `crossing` carries D on across it. */
function airportLayout({ crossing = false } = {}) {
  const points = [
    { x: -1500, z: 200 }, { x: -400, z: 200 }, { x: 400, z: 200 }, { x: 1500, z: 200 },
    { x: -400, z: 0 }, { x: 400, z: 0 }, { x: 0, z: 200 },
    { x: 0, z: 290 }, { x: -30, z: 200 }, { x: 30, z: 200 }, { x: -600, z: 400 }, { x: 0, z: 400 }, { x: 600, z: 400 }, { x: 0, z: 0 }
  ];
  const taxi = (start, end, name) => ({ type: 1, start, end, name, width: 23 });
  const paths = [taxi(0, 1, 'A'), taxi(2, 3, 'A'), taxi(1, 4, 'B'), taxi(2, 5, 'C'), taxi(1, 8, 'A'), taxi(8, 6, 'A'), taxi(6, 9, 'A'), taxi(9, 2, 'A'), taxi(8, 7, 'D'), taxi(6, 7, 'D'), taxi(9, 7, 'D'), taxi(7, 11, 'D'), taxi(10, 11, 'F'), taxi(11, 12, 'F')];
  if (crossing) paths.push(taxi(6, 13, 'D'));
  return {
    icao: 'TEST', ...ORIGIN, points, parkings: [], paths,
    runways: [{ ...ORIGIN, headingDeg: 90, lengthM: 3000, widthM: 45, primary: '09', secondary: '27' }]
  };
}

const briefing = [{ icao: 'TEST', ...ORIGIN, highlights: [{ id: 'A1/26', kind: 'TAXIWAY_CLOSED', text: 'TWY A BTN TWY B AND TWY C CLSD', timing: 'ACTIVE' }] }];

function scene(createObject, layout = airportLayout()) {
  const sim = { nextId: 1, live: new Set(), asked: 0 };
  let clock = 0;
  const controller = createNotamSceneController({
    now: () => clock,
    sim: {
      isConnected: () => true,
      requestAirportLayout: async () => layout,
      createObject: async (title) => {
        sim.asked += 1;
        const result = createObject(sim.asked, title);
        if (result !== 'ok') return result;
        const id = sim.nextId++;
        sim.live.add(id);
        return { id };
      },
      removeObject: (id) => sim.live.delete(id)
    }
  });
  controller.setBriefing(briefing);
  controller.setEnabled(true);
  const at = (waitMs = 2000) => { clock += waitMs; return controller.onPosition({ ...toLatLon(ORIGIN, { x: 0, z: 900 }), onGround: true, aglFt: 0 }); };
  return { sim, controller, at };
}

test('an object the sim did not answer for is asked for again after a delay', async () => {
  const { sim, controller, at } = scene((n) => (n === 1 ? null : 'ok'));
  await at();
  const placed = sim.live.size;
  const asked = sim.asked;
  assert.equal(asked, placed + 1);
  assert.match(controller.getSnapshot().message, /not answered/);
  assert.match(controller.getSnapshot().partial[0].reason, /not answered/);
  await at();
  assert.equal(sim.asked, asked, 'not at once');
  await at(15000);
  assert.equal(sim.live.size, placed + 1);
  assert.equal(sim.asked, asked + 1, 'only the missing one');
  assert.deepEqual([controller.getSnapshot().partial, controller.getSnapshot().notShown, controller.getSnapshot().message], [[], [], '']);
});

test('a sim that never answers is asked a few times and is not said to refuse the models', async () => {
  const { sim, controller, at } = scene(() => null);
  await at();
  const first = sim.asked;
  for (let i = 0; i < 10; i += 1) await at(15000);
  assert.equal(sim.asked, first * 4, 'once and three retries');
  const { notShown, missingModels } = controller.getSnapshot();
  assert.match(notShown[0].reason, /did not answer/);
  assert.doesNotMatch(notShown[0].reason, /refused/);
  assert.deepEqual(missingModels, []);
});

test('a partly shown notice is listed as shown and partial, not as not shown', async () => {
  const { controller, at } = scene(() => 'ok', airportLayout({ crossing: true }));
  await at();
  const { shown, partial, notShown } = controller.getSnapshot();
  assert.deepEqual(shown, ['A1/26']);
  assert.deepEqual(notShown, []);
  assert.deepEqual(partial.map((p) => p.id), ['A1/26']);
  assert.match(partial[0].reason, /D crosses the closed part and was left open/);
});
