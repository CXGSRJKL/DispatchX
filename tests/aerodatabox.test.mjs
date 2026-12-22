import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAeroDataBoxFids, fetchUpcomingSchedules, clearAeroDataBoxCache } from '../engine/live-schedule.js';
import { createProfile } from '../engine/profile.js';
import { loadProfile } from './helpers.mjs';

const flight = (number, airport, local, extra = {}) => ({
  number, status: 'Expected', airline: { iata: number.slice(0, 2) },
  aircraft: { model: 'Airbus A321 NEO' },
  movement: { airport: { iata: airport }, scheduledTime: { local } },
  ...extra
});

test('AeroDataBox: parses the movement contract and drops other airlines', () => {
  const { departures, arrivals } = parseAeroDataBoxFids({
    departures: [flight('CX 920', 'CSX', '2026-12-24 09:00+08:00'), flight('KA 1', 'CSX', '2026-12-24 09:00+08:00')],
    arrivals: [flight('CX 921', 'CSX', '2026-12-24 15:00+08:00')]
  });
  assert.equal(departures.length, 1);
  assert.equal(departures[0].flightFull, 'CX920');
  assert.equal(departures[0].aircraftIcao, 'A21N');
  assert.equal(departures[0].timeHkgLocal, '09:00');
  assert.equal(arrivals[0].station, 'CSX');
});

test('AeroDataBox: only an explicit sync spends calls, results are reused, a bad key stops at once', async () => {
  clearAeroDataBoxCache();
  const profile = createProfile(await loadProfile('cathay-a321neo'));
  profile.liveSchedule = { hkia: false };
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, key: options.headers['x-api-market-key'] });
    const date = url.match(/iata\/HKG\/(\d{4}-\d{2}-\d{2})T00/)?.[1];
    return {
      ok: true,
      status: 200,
      json: async () => (date ? {
        departures: [flight('CX 920', 'CSX', `${date} 09:00+08:00`)],
        arrivals: [flight('CX 921', 'CSX', `${date} 15:00+08:00`)]
      } : {})
    };
  };
  const run = (extra) => fetchUpcomingSchedules({
    profile, startDateStr: '2026-12-24', days: 7, fetcher, aerodataboxKey: 'k', aerodataboxDays: 1, aerodataboxDelayMs: 0, ...extra
  });

  await run({ aerodataboxNetwork: false });
  assert.equal(calls.length, 0);

  const first = await run({});
  assert.equal(calls.length, 4); // the day and the next day, two half-days each
  assert.equal(first.provider, 'AERODATABOX_LIVE');
  assert.equal(first.liveDateCount, 1);

  const again = await run({ aerodataboxNetwork: false });
  assert.equal(calls.length, 4);
  assert.equal(again.liveDateCount, 1);

  clearAeroDataBoxCache();
  let rejected = 0;
  const denied = await run({ fetcher: async () => { rejected += 1; return { ok: false, status: 401 }; } });
  assert.equal(rejected, 1);
  assert.match(denied.warnings.join(' '), /key rejected/);
});
