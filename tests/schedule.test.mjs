import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import {
  normalizeCxFlightNumber,
  parseHkiaDayPayload,
  parseAirLabsSchedules,
  pairLiveFlightsToRotations,
  fetchUpcomingSchedules
} from '../engine/live-schedule.js';
import { generateCrewRoster, createAdHocPairing } from '../engine/roster-engine.js';
import { buildDispatchRelease } from '../engine/loadsheet.js';
import { getAircraftByReg } from '../engine/profile.js';
import { estimateSectorDemand } from '../engine/demand-model.js';
import { createAcarsServer } from '../bridge/server.mjs';
import { loadProfile, readProfileJson } from './helpers.mjs';

const profile = loadProfile('cathay-a321neo');

test('normalizeCxFlightNumber extracts 1-3 digit operating CX flights and rejects 4-digit codeshares', () => {
  assert.deepEqual(normalizeCxFlightNumber('CX 464'), { full: 'CX464', num: '464' });
  assert.deepEqual(normalizeCxFlightNumber('cx532'), { full: 'CX532', num: '532' });
  assert.equal(normalizeCxFlightNumber('CX 5120'), null);
  assert.equal(normalizeCxFlightNumber('CX 6304'), null);
  assert.equal(normalizeCxFlightNumber('BA 032'), null);
});

test('parseHkiaDayPayload handles official array/object schema, filters codeshares & cargo, extracts gate/status', () => {
  const sampleDepArray = [
    {
      date: '2026-12-07',
      arrival: false,
      cargo: false,
      list: [
        {
          time: '09:30',
          flight: [
            { no: 'CX 466', airline: 'CPA' },
            { no: 'AY 5811', airline: 'FIN' }
          ],
          status: 'Boarding',
          destination: ['TPE'],
          terminal: 'T1',
          aisle: 'A',
          gate: '24'
        },
        {
          time: '10:15',
          flight: [{ no: 'CX 5120', airline: 'CPA' }],
          status: 'Scheduled',
          destination: ['NRT'],
          terminal: 'T1',
          gate: '61'
        },
        {
          time: '11:00',
          flight: [{ no: 'KE 604', airline: 'KAL' }],
          status: 'Scheduled',
          destination: ['ICN'],
          terminal: 'T1',
          gate: '35'
        },
        {
          time: '19:35',
          flight: [{ no: 'CX 464', airline: 'CPA' }],
          status: 'Cancelled',
          destination: ['TPE'],
          terminal: 'T1',
          gate: ''
        }
      ]
    },
    {
      date: '2026-12-07',
      arrival: false,
      cargo: true,
      list: [
        {
          time: '04:00',
          flight: [{ no: 'CX 207', airline: 'CPA' }],
          status: 'Dep 04:05',
          destination: ['ANC']
        }
      ]
    }
  ];

  const deps = parseHkiaDayPayload(sampleDepArray, { arrival: false });
  assert.equal(deps.length, 2);
  assert.equal(deps[0].flightFull, 'CX466');
  assert.equal(deps[0].station, 'TPE');
  assert.equal(deps[0].gate, '24');
  assert.equal(deps[0].status, 'Boarding');
  assert.equal(deps[0].isCancelled, false);
  assert.equal(deps[1].flightFull, 'CX464');
  assert.equal(deps[1].isCancelled, true);

  // Single-object arrival payload
  const singleArr = {
    date: '2026-12-07',
    arrival: true,
    cargo: false,
    list: [
      {
        time: '14:30',
        flight: [{ no: 'CX 461', airline: 'CPA' }],
        status: 'At gate 14:25',
        origin: ['TPE'],
        stand: 'N24'
      }
    ]
  };
  const arrs = parseHkiaDayPayload(singleArr, { arrival: true });
  assert.equal(arrs.length, 1);
  assert.equal(arrs[0].flightFull, 'CX461');
  assert.equal(arrs[0].station, 'TPE');
  assert.equal(arrs[0].stand, 'N24');
});

test('pairLiveFlightsToRotations pairs same-day turns, cross-midnight red-eye turns, overnight layovers, and scopes cleanly', () => {
  const deps = parseHkiaDayPayload([
    {
      date: '2026-12-07',
      arrival: false,
      cargo: false,
      list: [
        { time: '09:35', flight: [{ no: 'CX 466', airline: 'CPA' }], destination: ['TPE'], gate: '24', status: 'Gate 24 Open' },
        { time: '19:40', flight: [{ no: 'CX 464', airline: 'CPA' }], destination: ['TPE'], gate: '31', status: 'Scheduled' },
        { time: '16:25', flight: [{ no: 'CX 532', airline: 'CPA' }], destination: ['NGO'], gate: '42', status: 'Scheduled' },
        { time: '08:55', flight: [{ no: 'CX 316', airline: 'CPA' }], destination: ['PVG'], gate: '46', status: 'Scheduled' }
      ]
    }
  ], { arrival: false });

  const arrToday = parseHkiaDayPayload([
    {
      date: '2026-12-07',
      arrival: true,
      cargo: false,
      list: [
        { time: '14:35', flight: [{ no: 'CX 461', airline: 'CPA' }], origin: ['TPE'], stand: 'S24', status: 'Estimated 14:30' },
        { time: '15:50', flight: [{ no: 'CX 317', airline: 'CPA' }], origin: ['PVG'], stand: 'N46', status: 'Scheduled' }
      ]
    }
  ], { arrival: true });

  const arrTomorrow = parseHkiaDayPayload([
    {
      date: '2026-12-08',
      arrival: true,
      cargo: false,
      list: [
        { time: '00:25', flight: [{ no: 'CX 469', airline: 'CPA' }], origin: ['TPE'], stand: 'S31', status: 'Scheduled' },
        { time: '13:25', flight: [{ no: 'CX 563', airline: 'CPA' }], origin: ['NGO'], stand: 'N42', status: 'Scheduled' }
      ]
    }
  ], { arrival: true });

  const a21nOnly = pairLiveFlightsToRotations({
    profile,
    dateStr: '2026-12-07',
    departures: deps,
    arrivalsToday: arrToday,
    arrivalsTomorrow: arrTomorrow,
    scope: 'a21n',
    sourceTag: 'HKIA_LIVE'
  });

  // CX316 PVG (widebody) should be excluded in a21n scope
  assert.equal(a21nOnly.length, 3);
  assert.equal(a21nOnly[0].outFlt, '466');
  assert.equal(a21nOnly[0].inFlt, '461');
  assert.equal(a21nOnly[0].outGate, '24');
  assert.equal(a21nOnly[0].patternType, 'turn');

  const ngo = a21nOnly.find((r) => r.outFlt === '532');
  assert.equal(ngo.inFlt, '563');
  assert.equal(ngo.patternType, 'layover');
  assert.equal(ngo.layoverDepLocal, '09:35'); // 13:25 HKT - 290m + (9-8)*60 = 09:35 JST

  const tpeNight = a21nOnly.find((r) => r.outFlt === '464');
  assert.equal(tpeNight.inFlt, '469');
  assert.equal(tpeNight.patternType, 'turn'); // cross-midnight red-eye turnaround

  const allCx = pairLiveFlightsToRotations({
    profile,
    dateStr: '2026-12-07',
    departures: deps,
    arrivalsToday: arrToday,
    arrivalsTomorrow: arrTomorrow,
    scope: 'all_cx',
    sourceTag: 'HKIA_LIVE'
  });
  assert.equal(allCx.length, 4);
  assert.ok(allCx.some((r) => r.outFlt === '316' && r.inFlt === '317' && r.dest === 'PVG'));
});

test('fetchUpcomingSchedules supports live HKIA dates, rolling DOW future projection, AirLabs A21N filtering, and offline fallback', async () => {
  const mockHkiaFetch = async (url) => {
    const u = new URL(url);
    const date = u.searchParams.get('date');
    const arrival = u.searchParams.get('arrival') === 'true';

    // Publish live data ONLY for 2026-12-06 and 2026-12-07; future dates return empty list
    if (date === '2026-12-06' && !arrival) {
      return {
        ok: true,
        async json() {
          return [{
            date: '2026-12-06',
            arrival: false,
            cargo: false,
            list: [
              { time: '09:30', flight: [{ no: 'CX 466', airline: 'CPA' }], destination: ['TPE'], gate: '21', status: 'Dep 09:32' },
              { time: '12:00', flight: [{ no: 'CX 653', airline: 'CPA' }], destination: ['BKK'], gate: '28', status: 'Dep 12:04' }
            ]
          }];
        }
      };
    }
    if (date === '2026-12-06' && arrival) {
      return {
        ok: true,
        async json() {
          return [{
            date: '2026-12-06',
            arrival: true,
            cargo: false,
            list: [
              { time: '14:30', flight: [{ no: 'CX 461', airline: 'CPA' }], origin: ['TPE'], stand: '21' },
              { time: '19:15', flight: [{ no: 'CX 654', airline: 'CPA' }], origin: ['BKK'], stand: '28' }
            ]
          }];
        }
      };
    }
    if (date === '2026-12-07' && !arrival) {
      return {
        ok: true,
        async json() {
          return [{
            date: '2026-12-07',
            arrival: false,
            cargo: false,
            list: [
              { time: '15:15', flight: [{ no: 'CX 635', airline: 'CPA' }], destination: ['SIN'], gate: '33', status: 'Scheduled' }
            ]
          }];
        }
      };
    }
    if ((date === '2026-12-07' || date === '2026-12-08') && arrival) {
      return {
        ok: true,
        async json() {
          return [{
            date,
            arrival: true,
            cargo: false,
            list: [
              { time: '00:10', flight: [{ no: 'CX 636', airline: 'CPA' }], origin: ['SIN'], stand: '33' }
            ]
          }];
        }
      };
    }

    return {
      ok: true,
      async json() {
        return [{ date, arrival, cargo: false, list: [] }];
      }
    };
  };

  // Start at 2026-12-06 for 9 days (so 2026-12-13 shares Sunday DOW with 2026-12-06 -> HKIA_ROLLING_DOW)
  const hkiaRes = await fetchUpcomingSchedules({
    profile,
    startDateStr: '2026-12-06',
    days: 9,
    scope: 'a21n',
    todayDateStr: '2026-12-07',
    fetcher: mockHkiaFetch
  });

  assert.equal(hkiaRes.provider, 'HKIA_LIVE');
  assert.equal(hkiaRes.byDate['2026-12-06'][0].scheduleSource, 'HKIA_LIVE');
  assert.equal(hkiaRes.byDate['2026-12-06'][0].outGate, '21');
  assert.equal(hkiaRes.byDate['2026-12-13'][0].scheduleSource, 'HKIA_ROLLING_DOW');
  assert.equal(hkiaRes.byDate['2026-12-13'][0].observedDateStr, '2026-12-06');
  assert.equal(hkiaRes.byDate['2026-12-09'][0].scheduleSource, 'VERIFIED_NW26');

  // Verify AirLabs live aircraft filtering
  const airlabsDepJson = {
    response: [
      { airline_iata: 'CX', flight_iata: 'CX999', dep_iata: 'HKG', arr_iata: 'NRT', dep_time: '2026-12-07 10:00', aircraft_icao: 'A21N', dep_gate: '19', status: 'scheduled' },
      { airline_iata: 'CX', flight_iata: 'CX500', dep_iata: 'HKG', arr_iata: 'NRT', dep_time: '2026-12-07 15:00', aircraft_icao: 'B77W', dep_gate: '25', status: 'scheduled' },
      { airline_iata: 'CX', flight_iata: 'CX5100', dep_iata: 'HKG', arr_iata: 'NRT', dep_time: '2026-12-07 11:00', cs_airline_iata: 'JL', cs_flight_iata: 'JL700', aircraft_icao: 'B788' }
    ]
  };
  const airlabsArrJson = {
    response: [
      { airline_iata: 'CX', flight_iata: 'CX998', dep_iata: 'NRT', arr_iata: 'HKG', arr_time: '2026-12-07 19:10', aircraft_icao: 'A21N', status: 'scheduled' },
      { airline_iata: 'CX', flight_iata: 'CX501', dep_iata: 'NRT', arr_iata: 'HKG', arr_time: '2026-12-07 23:55', aircraft_icao: 'B77W', status: 'scheduled' }
    ]
  };

  assert.equal(parseAirLabsSchedules(airlabsDepJson, { direction: 'dep' }).length, 2);

  const airlabsRes = await fetchUpcomingSchedules({
    profile,
    startDateStr: '2026-12-07',
    days: 1,
    scope: 'a21n',
    airlabsApiKey: 'test-key-123',
    fetcher: async (url) => {
      if (url.includes('airlabs.co') && url.includes('dep_iata=HKG')) {
        return { ok: true, async json() { return airlabsDepJson; } };
      }
      if (url.includes('airlabs.co') && url.includes('arr_iata=HKG')) {
        return { ok: true, async json() { return airlabsArrJson; } };
      }
      throw new Error('Unexpected URL');
    }
  });
  assert.equal(airlabsRes.provider, 'AIRLABS_LIVE');
  assert.equal(airlabsRes.byDate['2026-12-07'].length, 1);
  assert.equal(airlabsRes.byDate['2026-12-07'][0].outFlt, '999');
  assert.equal(airlabsRes.byDate['2026-12-07'][0].aircraftIcao, 'A21N');

  // Offline fallback
  const offlineRes = await fetchUpcomingSchedules({
    profile,
    startDateStr: '2026-12-07',
    days: 3,
    fetcher: async () => { throw new Error('Network unreachable'); }
  });
  assert.equal(offlineRes.provider, 'VERIFIED_NW26');
  assert.equal(offlineRes.staticDateCount, 3);
  assert.ok(offlineRes.byDate['2026-12-07'].length > 20);
});

test('generateCrewRoster consumes liveScheduleByDate, skips cancelled flights, and propagates live gates & source', () => {
  const liveByDate = {
    '2026-12-07': [
      {
        id: 'TPE-M1',
        fleet: 'A21N',
        dest: 'TPE',
        outFlt: '466',
        inFlt: '461',
        depHubLocal: '09:30',
        outBlockMin: 110,
        inBlockMin: 125,
        turnMin: 65,
        patternType: 'turn',
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        marketType: 'trunk_business',
        refEconomyFare: 2150,
        refBusinessFare: 6800,
        baseYieldIndex: 1.06,
        cargoProfile: 'high',
        cargoCommodity: 'Semiconductors',
        scheduleSource: 'HKIA_LIVE',
        outGate: '24',
        liveStatus: 'Cancelled',
        isCancelled: true
      },
      {
        id: 'KHH-M1',
        fleet: 'A21N',
        dest: 'KHH',
        outFlt: '424',
        inFlt: '423',
        depHubLocal: '10:40',
        outBlockMin: 95,
        inBlockMin: 105,
        turnMin: 60,
        patternType: 'turn',
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        marketType: 'regional_mixed',
        refEconomyFare: 1850,
        refBusinessFare: 5600,
        baseYieldIndex: 0.96,
        cargoProfile: 'medium',
        cargoCommodity: 'Precision Hardware',
        scheduleSource: 'HKIA_LIVE',
        outGate: '29',
        liveStatus: 'Boarding',
        isCancelled: false
      }
    ]
  };

  const roster = generateCrewRoster({
    profile,
    startDateStr: '2026-12-07',
    lengthDays: 2,
    bids: { regions: ['TW'], dutyStyle: 'turns_only', pinnedDestinations: ['TPE', 'KHH'] },
    seed: 1,
    liveScheduleByDate: liveByDate
  });

  const day1 = roster.pairings[0];
  assert.equal(day1.legs[0].flightNumber, 'CX424'); // CX466 was cancelled and skipped
  assert.equal(day1.legs[0].scheduleSource, 'HKIA_LIVE');
  assert.equal(day1.legs[0].liveGate, '29');
  assert.equal(day1.legs[0].liveStatus, 'Boarding');
  assert.equal(roster.scheduleSummary.primarySource, 'HKIA_LIVE');
});

test('Bridge GET /api/schedules/live serves live parsed schedules with 15-min caching and refresh bypass', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cx-sched-'));
  let hkiaCalls = 0;

  const mockFetcher = async (url) => {
    hkiaCalls += 1;
    const u = new URL(url);
    const date = u.searchParams.get('date');
    const arrival = u.searchParams.get('arrival') === 'true';

    if (date === '2026-12-07' && !arrival) {
      return {
        ok: true,
        async json() {
          return [{
            date,
            arrival: false,
            cargo: false,
            list: [
              { time: '08:15', flight: [{ no: 'CX 434', airline: 'CPA' }], destination: ['ICN'], gate: '42', status: 'Gate 42' }
            ]
          }];
        }
      };
    }
    if (date === '2026-12-07' && arrival) {
      return {
        ok: true,
        async json() {
          return [{
            date,
            arrival: true,
            cargo: false,
            list: [
              { time: '17:00', flight: [{ no: 'CX 453', airline: 'CPA' }], origin: ['ICN'], stand: 'N42' }
            ]
          }];
        }
      };
    }
    return { ok: true, async json() { return [{ date, arrival, cargo: false, list: [] }]; } };
  };

  const profilesDir = path.join(tmpDir, 'profiles');
  await fs.mkdir(profilesDir);
  await fs.writeFile(path.join(profilesDir, 'cathay-a321neo.json'), JSON.stringify(readProfileJson('cathay-a321neo')));
  const bridge = createAcarsServer({
    port: 0,
    enableSimConnect: false,
    careerFilePath: path.join(tmpDir, 'career-save.json'),
    profilesDir,
    scheduleFetcher: mockFetcher
  });

  try {
    const info = await bridge.start();
    const baseUrl = `http://${info.host}:${info.port}`;

    const r1 = await fetch(`${baseUrl}/api/schedules/live?startDate=2026-12-07&days=1&scope=a21n`);
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    assert.equal(d1.ok, true);
    assert.equal(d1.provider, 'HKIA_LIVE');
    assert.equal(d1.cached, false);
    assert.equal(d1.byDate['2026-12-07'][0].outFlt, '434');
    assert.equal(d1.byDate['2026-12-07'][0].inFlt, '453');
    const callsAfterFirst = hkiaCalls;

    // Second request within TTL hits cache without calling upstream fetcher
    const r2 = await fetch(`${baseUrl}/api/schedules/live?startDate=2026-12-07&days=1&scope=a21n`);
    const d2 = await r2.json();
    assert.equal(d2.cached, true);
    assert.equal(hkiaCalls, callsAfterFirst);

    // refresh=1 bypasses cache
    const r3 = await fetch(`${baseUrl}/api/schedules/live?startDate=2026-12-07&days=1&scope=a21n&refresh=1`);
    const d3 = await r3.json();
    assert.equal(d3.cached, false);
    assert.ok(hkiaCalls > callsAfterFirst);
  } finally {
    await bridge.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Profiles without a live feed use their static timetable and never call the network', async () => {
  const raw = readProfileJson('cathay-a321neo');
  delete raw.liveSchedule;
  raw.id = 'static-only';
  raw.rotations = raw.rotations.map((r) => ({ ...r, scheduleSource: undefined }));
  const staticProfile = (await import('../engine/profile.js')).createProfile(raw);

  let calls = 0;
  const res = await fetchUpcomingSchedules({
    profile: staticProfile,
    startDateStr: '2026-12-07',
    days: 2,
    todayDateStr: '2026-12-07',
    fetcher: async () => { calls += 1; throw new Error('should not be called'); }
  });
  assert.equal(calls, 0);
  assert.equal(res.provider, 'PROFILE_STATIC');
  assert.equal(res.staticDateCount, 2);
  assert.ok(res.byDate['2026-12-07'].every((r) => r.scheduleSource === 'PROFILE_STATIC'));

  const roster = generateCrewRoster({ profile: staticProfile, startDateStr: '2026-12-07', lengthDays: 3, seed: 2, liveScheduleByDate: res.byDate });
  assert.equal(roster.scheduleSummary.primarySource, 'PROFILE_STATIC');
  assert.ok(roster.pairings.every((p) => p.scheduleSource === 'PROFILE_STATIC'));
});

test('AirLabs flights with no aircraft type are matched by destination under the fleet-only scope', async () => {
  const rot = profile.rotations.find((r) => r.patternType === 'turn');
  const row = (flight, dep, arr, depTime, arrTime) => ({
    airline_iata: 'CX', flight_iata: flight, dep_iata: dep, arr_iata: arr,
    dep_time: `2026-12-06 ${depTime}`, arr_time: `2026-12-06 ${arrTime}`
  });
  const fetcher = async (url) => ({
    ok: true,
    json: async () => ({
      response: url.includes('airlabs') && url.includes('dep_iata')
        ? [row('CX901', 'HKG', rot.dest, '08:00', '10:00')]
        : url.includes('airlabs') ? [row('CX902', rot.dest, 'HKG', '11:00', '13:00')] : []
    })
  });
  const res = await fetchUpcomingSchedules({
    profile, startDateStr: '2026-12-06', days: 1, airlabsApiKey: 'k', fetcher
  });
  assert.equal(res.provider, 'AIRLABS_LIVE');
  assert.equal(res.byDate['2026-12-06'][0].outFlt, '901');
  assert.match(res.warnings.join(' '), /no aircraft types/);
});

test('AirLabs gates, belt, delay and times reach the flight and the release; placeholders are marked', async () => {
  const rot = profile.rotations.find((r) => r.patternType === 'turn');
  const out = {
    airline_iata: 'CX', flight_iata: 'CX901', dep_iata: 'HKG', arr_iata: rot.dest,
    dep_time: '2026-12-06 08:00', arr_time: '2026-12-06 10:00',
    dep_gate: '23', dep_terminal: '1', arr_gate: 'B7', arr_baggage: '4', dep_delayed: 6,
    dep_estimated: '2026-12-06 08:06', aircraft_icao: 'A21N'
  };
  const back = {
    airline_iata: 'CX', flight_iata: 'CX902', dep_iata: rot.dest, arr_iata: 'HKG',
    dep_time: '2026-12-06 11:00', arr_time: '2026-12-06 13:00'
  };
  const fetcher = async (url) => ({
    ok: true,
    json: async () => ({
      response: !url.includes('airlabs') ? [] : url.includes('dep_iata') ? [out] : [back]
    })
  });
  const res = await fetchUpcomingSchedules({ profile, startDateStr: '2026-12-06', days: 1, airlabsApiKey: 'k', fetcher });
  const rotation = res.byDate['2026-12-06'][0];
  assert.equal(rotation.outLive.depGate, '23');
  assert.equal(rotation.outLive.arrBaggage, '4');
  assert.equal(rotation.outLive.depEstimated, '08:06');
  assert.equal(rotation.outLive.depDelayMin, 6);

  const pairing = createAdHocPairing({ profile, rotation, dateStr: '2026-12-06' });
  const [leg, inbound] = pairing.legs;
  assert.equal(leg.live.arrGate, 'B7');
  const dispatch = (flight) => {
    const aircraft = getAircraftByReg(profile, flight.aircraftReg);
    const demand = estimateSectorDemand({ profile, rotation, direction: flight.direction, dateStr: flight.dateStr, depLocal: flight.stdLocal, aircraftVariant: flight.aircraftVariant });
    return buildDispatchRelease({ profile, leg: flight, aircraft, demand });
  };
  const release = dispatch(leg);
  assert.equal(release.origGate, '23');
  assert.equal(release.destGate, 'B7');
  assert.equal(release.origGateReal && release.destGateReal, true);
  assert.equal(dispatch(inbound).origGateReal, false);
});
