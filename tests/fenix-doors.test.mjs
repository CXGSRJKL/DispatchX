import test from 'node:test';
import assert from 'node:assert/strict';
import { closeFenixCargoDoors, createCargoDoorController } from '../bridge/fenix-doors.mjs';

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test('Fenix doors: writes all three cargo doors closed and reports refusal or no gateway', async () => {
  let sent = '';
  const reply = (data) => async (url, options) => {
    sent = JSON.parse(options.body).query;
    return { json: async () => ({ data: { dataRef: data } }) };
  };
  assert.equal((await closeFenixCargoDoors({ fetchImpl: reply({ d0: true, d1: true, d2: true }) })).ok, true);
  for (const door of ['forward', 'aft', 'bulk']) assert.match(sent, new RegExp(`doors\\.cargo\\.${door}", value: false`));
  assert.equal((await closeFenixCargoDoors({ fetchImpl: reply({ d0: true, d1: false, d2: true }) })).ok, false);
  assert.equal((await closeFenixCargoDoors({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } })).ok, false);
});

test('Cargo doors close once, only after a boarding that was seen running, when safe and enabled', async () => {
  let closed = 0;
  let safe = true;
  const doors = createCargoDoorController({ close: async () => { closed += 1; return { ok: true, message: '' }; }, isSafe: () => safe, delayMs: 1 });

  doors.onBoardingState(6); // already complete at start-up
  await tick();
  assert.equal(closed, 0);

  for (const state of [4, 5, 6, 6]) doors.onBoardingState(state);
  await tick();
  assert.equal(closed, 1);

  safe = false;
  for (const state of [5, 6]) doors.onBoardingState(state);
  await tick();
  assert.equal(closed, 1);
  assert.equal(doors.getSnapshot().ok, false);

  safe = true;
  doors.setAuto(false);
  for (const state of [5, 6]) doors.onBoardingState(state);
  await tick();
  assert.equal(closed, 1);
});
