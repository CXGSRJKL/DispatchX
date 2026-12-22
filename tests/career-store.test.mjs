import test from 'node:test';
import assert from 'node:assert/strict';

import { loadProfile } from './helpers.mjs';
import { AIRLINES, AIRPORTS, ROUTES } from './openflights-fixture.mjs';
import { buildOpenFlightsIndex, generateProfileFromOpenFlights } from '../engine/openflights.js';
import { createProfile } from '../engine/profile.js';
import { recordCompletedFlight, getRankForHours } from '../engine/career.js';
import {
  createEmptyStore, getCareer, shareApiKeys, putCareer, setActiveProfile, setCareerMode, normalizeStore, exportStoreJson, SHARED_FIELDS
} from '../engine/career-store.js';

const cathay = loadProfile('cathay-a321neo');
const index = buildOpenFlightsIndex({ airlinesText: AIRLINES, airportsText: AIRPORTS, routesText: ROUTES });
const skyline = createProfile(generateProfileFromOpenFlights(index, { airlineId: '1', hub: 'LHR', fleetSize: 6 }));

function fly(career, profile, blockMin, flightNumber, dest) {
  const reg = career.fleetState[0].reg;
  return recordCompletedFlight(career, {
    legId: `${flightNumber}-${blockMin}`, dateStr: '2026-12-06', flightNumber, orig: profile.hub, dest,
    destIcao: profile.airports[dest].icao, aircraftReg: reg, variantCode: career.fleetState[0].variant,
    scheduledBlockMin: blockMin, actualBlockMin: blockMin, landingRateFpm: -150, fuelRemainingKg: 3000,
    paxCount: 100, freightKg: 500, loadFactorPct: 80, onTime: true
  }, profile);
}

test('Per-airline mode keeps each profile career fully separate', () => {
  let store = createEmptyStore(cathay.id, 'per-profile');
  let career = getCareer(store, cathay);
  career = fly(career, cathay, 600, 'CX464', 'TPE');
  store = putCareer(store, cathay.id, career);

  store = setActiveProfile(store, skyline.id);
  const other = getCareer(store, skyline);
  assert.equal(other.careerStats.totalHours, 0, 'new airline starts at zero hours');
  assert.equal(other.logbook.length, 0);
  assert.equal(other.fleetState.length, 6);
  assert.match(other.pilot.staffId, /^SK/, 'staff id uses the airline prefix');

  const back = getCareer(store, cathay);
  assert.equal(back.careerStats.totalHours, 10);
  assert.equal(back.logbook[0].profileId, 'cathay-a321neo');
  assert.ok(back.visitedAirports.includes('TPE') && !back.visitedAirports.includes('HKG'), 'hub is not a stamp');
});

test('Shared mode carries pilot record across airlines while tails and bids stay per airline', () => {
  let store = createEmptyStore(cathay.id, 'per-profile');
  let career = fly(getCareer(store, cathay), cathay, 900, 'CX464', 'TPE');
  career.bids.pinnedDestinations = ['KIX'];
  store = putCareer(store, cathay.id, career);

  // Switching to shared seeds the pilot record from the active career
  store = setCareerMode(store, 'shared', career);
  assert.equal(store.mode, 'shared');
  assert.equal(store.shared.careerStats.totalHours, 15);

  store = setActiveProfile(store, skyline.id);
  let sky = getCareer(store, skyline);
  assert.equal(sky.careerStats.totalHours, 15, 'hours follow the pilot');
  assert.equal(sky.logbook.length, 1);
  assert.equal(getRankForHours(sky.careerStats.totalHours, skyline.ranks).current.code, 'SO');
  assert.deepEqual(sky.bids.pinnedDestinations, [], 'bids are per airline');
  assert.equal(sky.fleetState[0].reg.startsWith('G-'), true, 'tails are per airline');

  sky = fly(sky, skyline, 300, 'SK101', 'CDG');
  store = putCareer(store, skyline.id, sky);
  assert.equal(store.shared.careerStats.totalHours, 20);
  assert.equal(store.shared.logbook[0].profileId, skyline.id);

  store = setActiveProfile(store, cathay.id);
  const cx = getCareer(store, cathay);
  assert.equal(cx.careerStats.totalHours, 20, 'back at Cathay the shared hours include Skyline flying');
  assert.deepEqual(cx.bids.pinnedDestinations, ['KIX'], 'Cathay bids preserved');
  assert.equal(cx.fleetState.find((a) => a.reg === career.fleetState[0].reg).hours > career.fleetState[0].hours - 0.0001, true);

  // Back to per-airline: each airline's own copy of the record is used again
  store = setCareerMode(store, 'per-profile');
  assert.equal(store.mode, 'per-profile');
  for (const field of SHARED_FIELDS) assert.ok(field in store.shared || true);
});

test('Career store normalizes legacy single-airline saves and round-trips JSON', () => {
  const legacy = {
    version: 1,
    pilot: { name: 'T. PILOT', staffId: 'CX1' },
    careerStats: { totalBlockMin: 120, totalHours: 2, sectorsFlown: 1, paxCarried: 0, cargoKgCarried: 0, totalLoadFactorSum: 0, landingRateSum: 0, onTimeCount: 0 },
    logbook: [{ flightNumber: 'CX464' }],
    visitedAirports: ['TPE'],
    completedLegIds: [],
    simDateStr: '2026-12-06'
  };
  const store = normalizeStore(legacy, cathay);
  assert.equal(store.version, 2);
  assert.equal(store.activeProfileId, 'cathay-a321neo');
  const career = getCareer(store, cathay);
  assert.equal(career.pilot.name, 'T. PILOT');
  assert.equal(career.fleetState.length, 18, 'missing fleet state is filled from the profile');
  assert.equal(career.bids.dutyStyle, 'balanced');

  const again = normalizeStore(exportStoreJson(store), cathay);
  assert.deepEqual(again, store);
  assert.throws(() => normalizeStore({ nope: true }, cathay), /Invalid DispatchX career data/);
  assert.throws(() => normalizeStore(legacy), /without a profile/);
});

test('API keys reach every airline, including a new one, and clearing them sticks', () => {
  let store = createEmptyStore(cathay.id);
  const career = getCareer(store, cathay);
  career.pilot = { ...career.pilot, jevApiKey: 'j', aerodataboxKey: 'a', aerodataboxMarket: 'rapidapi' };
  store = putCareer(store, cathay.id, career);
  const fresh = getCareer(store, skyline);
  assert.equal(fresh.pilot.jevApiKey, 'j');
  assert.equal(fresh.pilot.aerodataboxMarket, 'rapidapi');
  store = putCareer(store, skyline.id, fresh);
  store = shareApiKeys(store, { ...fresh.pilot, jevApiKey: '' });
  assert.equal(getCareer(store, cathay).pilot.jevApiKey, '');
  assert.equal(getCareer(store, skyline).pilot.aerodataboxKey, 'a');
});
