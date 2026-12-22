import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseDatLine,
  buildOpenFlightsIndex,
  searchAirlines,
  searchRoutes,
  searchAirports,
  listAirlineHubs,
  suggestFleetTypes,
  generateProfileFromOpenFlights
} from '../engine/openflights.js';
import { createProfile, airportUtcOffset, getVariantSpec, getAircraftByReg } from '../engine/profile.js';
import { generateCrewRoster, createAdHocPairing } from '../engine/roster-engine.js';
import { estimateSectorDemand } from '../engine/demand-model.js';
import { buildDispatchRelease } from '../engine/loadsheet.js';
import { buildSimBriefUrl } from '../engine/simbrief.js';

import { AIRLINES, AIRPORTS, ROUTES } from './openflights-fixture.mjs';

const index = buildOpenFlightsIndex({ airlinesText: AIRLINES, airportsText: AIRPORTS, routesText: ROUTES });

test('OpenFlights parsing handles quoted commas, null markers and equipment lists', () => {
  assert.deepEqual(parseDatLine('1,"Gatwick, Airport",\\N,"UK"'), ['1', 'Gatwick, Airport', '', 'UK']);
  assert.equal(index.airlines.length, 3);
  assert.equal(index.airports.length, 9);
  assert.equal(index.airportByIata.get('LHR').icao, 'EGLL');
  const lgw = index.airportByIata.get('LGW');
  assert.equal(lgw.name, 'Gatwick, Airport');
  assert.equal(index.routes[0].equipment.join(' '), '320 32N');
});

test('Flight search: airlines ranked by route count, routes filtered by origin/destination/equipment', () => {
  const found = searchAirlines(index, 'sky');
  assert.equal(found.length, 1);
  assert.equal(found[0].iata, 'SK');
  assert.equal(found[0].routeCount, 9);
  assert.equal(searchAirlines(index, 'dormant').length, 0, 'inactive airlines are hidden by default');
  assert.equal(searchAirlines(index, 'dormant', { activeOnly: false }).length, 1);
  assert.equal(searchAirlines(index, 'zero').length, 0, 'airlines without routes are omitted');
  assert.equal(searchAirlines(index, 'SKT')[0].id, '1', 'ICAO code matches exactly');

  const fromLhr = searchRoutes(index, { airlineId: '1', from: 'LHR' });
  assert.equal(fromLhr.length, 7, 'nonstop-only excludes the 1-stop LGW record');
  assert.ok(fromLhr.every((r) => r.distanceNm > 0));
  const jfk = fromLhr.find((r) => r.to === 'JFK');
  assert.ok(jfk.distanceNm > 2900 && jfk.distanceNm < 3100, `LHR-JFK ~ 2,990 nm, got ${jfk.distanceNm}`);
  assert.equal(searchRoutes(index, { from: 'LHR', to: 'CDG' }).length, 1);
  assert.equal(searchRoutes(index, { equipment: '77W' }).length, 1);
  assert.equal(searchAirports(index, 'heathrow')[0].iata, 'LHR');

  assert.equal(listAirlineHubs(index, '1')[0].iata, 'LHR');
  const fleets = suggestFleetTypes(index, '1', 'LHR');
  assert.equal(fleets[0].typeId, 'A320');
  assert.ok(fleets.some((f) => f.typeId === 'B77W'));
});

test('DST-aware UTC offsets follow EU and US rules', () => {
  const lhr = index.airportByIata.get('LHR');
  assert.equal(airportUtcOffset({ utcOffset: lhr.tz, dst: lhr.dst }, '2026-07-01'), 1);
  assert.equal(airportUtcOffset({ utcOffset: lhr.tz, dst: lhr.dst }, '2026-12-01'), 0);
  assert.equal(airportUtcOffset({ utcOffset: lhr.tz, dst: lhr.dst }, '2026-03-28'), 0, 'day before last Sunday of March');
  assert.equal(airportUtcOffset({ utcOffset: lhr.tz, dst: lhr.dst }, '2026-03-29'), 1, 'last Sunday of March');
  assert.equal(airportUtcOffset({ utcOffset: -5, dst: 'A' }, '2026-07-01'), -4);
  assert.equal(airportUtcOffset({ utcOffset: -5, dst: 'A' }, '2026-03-08'), -4, 'second Sunday of March');
  assert.equal(airportUtcOffset({ utcOffset: 8 }, '2026-07-01'), 8, 'no dst code = fixed offset');
});

test('Generated airline profile is valid and drives the same engine end to end', () => {
  const raw = generateProfileFromOpenFlights(index, {
    airlineId: '1', hub: 'LHR', fleetSize: 8, currency: { code: 'GBP', symbol: '£', perUsd: 0.79 }
  });
  const profile = createProfile(raw);

  assert.equal(profile.hub, 'LHR');
  assert.equal(profile.airline.icao, 'SKT');
  assert.equal(profile.ftl, 'EASA');
  assert.equal(profile.activeFleet, 'A320');
  assert.equal(profile.fleets.A320.aircraft.length, 8);
  assert.match(profile.fleets.A320.aircraft[0].reg, /^G-[A-Z]{3}$/);
  assert.equal(new Set(profile.fleets.A320.aircraft.map((a) => a.selcal)).size, 8, 'unique SELCALs');
  const dests = profile.rotations.map((r) => r.dest).sort();
  assert.deepEqual(dests, ['AMS', 'ATH', 'CDG', 'EDI', 'FRA', 'MAD'], 'only A320-family destinations; JFK is out of type/range, LGW is 1-stop');
  assert.equal(new Set(profile.rotations.flatMap((r) => [r.outFlt, r.inFlt])).size, profile.rotations.length * 2, 'unique flight numbers');

  // Rosters are FTL-legal for every duty style under the profile's rule set
  for (const dutyStyle of ['balanced', 'turns_only', 'layovers_preferred', 'high_sector']) {
    for (const startDateStr of ['2026-12-06', '2026-07-10']) {
      const roster = generateCrewRoster({ profile, startDateStr, lengthDays: 14, bids: { dutyStyle }, seed: 7 });
      for (const p of roster.pairings) {
        for (const d of p.days) assert.equal(d.ftlLegal, true, `${dutyStyle} ${p.id} ${d.dateStr}`);
        if (p.legs.length > 0) {
          assert.equal(p.legs[0].orig, 'LHR');
          assert.equal(p.legs[p.legs.length - 1].dest, 'LHR');
          assert.ok(p.legs[0].flightNumber.startsWith('SK'));
        }
      }
    }
  }

  // Loadsheets stay within structural limits and use the airline's identity
  const ac = getAircraftByReg(profile, profile.fleets.A320.aircraft[0].reg);
  const spec = getVariantSpec(profile, ac.variant);
  for (const rot of profile.rotations) {
    for (const dir of ['outbound', 'inbound']) {
      const demand = estimateSectorDemand({ profile, rotation: rot, direction: dir, dateStr: '2026-12-24', aircraftVariant: ac.variant });
      assert.equal(demand.currencyCode, 'GBP');
      assert.ok(demand.paxJ <= spec.businessSeats && demand.paxY <= spec.economySeats);
      const leg = {
        legId: `T-${rot.id}-${dir}`, fltNumDigits: dir === 'outbound' ? rot.outFlt : rot.inFlt,
        orig: dir === 'outbound' ? 'LHR' : rot.dest, dest: dir === 'outbound' ? rot.dest : 'LHR',
        dateStr: '2026-12-24', arrDateStr: '2026-12-24', stdLocal: rot.depHubLocal, staLocal: '14:00',
        blockMin: dir === 'outbound' ? rot.outBlockMin : rot.inBlockMin
      };
      const rel = buildDispatchRelease({ profile, leg, aircraft: ac, demand, extraFuelKg: 1000 });
      assert.ok(rel.weights.towKg <= spec.mtowKg && rel.weights.lwKg <= spec.mlwKg && rel.weights.zfwKg <= spec.mzfwKg);
      assert.ok(rel.fuel.blockFuelKg <= spec.maxFuelKg);
      assert.ok(rel.flightNumber.startsWith('SK'));
      assert.equal(rel.callsign, `SKT${leg.fltNumDigits}`);
    }
  }

  // SimBrief identity follows the profile, and summer DST shifts local -> UTC by an hour
  const rot = profile.rotations[0];
  const adhoc = createAdHocPairing({ profile, rotation: rot, dateStr: '2026-07-10', isLayover: false });
  const demand = estimateSectorDemand({ profile, rotation: rot, direction: 'outbound', dateStr: '2026-07-10', aircraftVariant: ac.variant });
  const rel = buildDispatchRelease({ profile, leg: { ...adhoc.legs[0], fltNumDigits: rot.outFlt }, aircraft: ac, demand });
  const url = new URL(buildSimBriefUrl(rel));
  assert.equal(url.searchParams.get('airline'), 'SKT');
  assert.equal(url.searchParams.get('orig'), 'EGLL');
  const stdMin = Number(adhoc.legs[0].stdLocal.slice(0, 2)) * 60 + Number(adhoc.legs[0].stdLocal.slice(3));
  const utcMin = Number(rel.stdUtc.slice(0, 2)) * 60 + Number(rel.stdUtc.slice(3));
  assert.equal(((stdMin - 60) % 1440 + 1440) % 1440, utcMin, 'BST (UTC+1) applied in July');
});

test('Profile generation reports useful errors', () => {
  assert.throws(() => generateProfileFromOpenFlights(index, { airlineId: '99', hub: 'LHR' }), /Unknown airline/);
  assert.throws(() => generateProfileFromOpenFlights(index, { airlineId: '1', hub: 'ZZZ' }), /Hub ZZZ/);
  assert.throws(() => generateProfileFromOpenFlights(index, { airlineId: '1', hub: 'LHR', fleetTypeId: 'AT76' }), /No ATR 72-600 routes/);
});

test('Generator: pasted registrations become the fleet, and the old 60 cap is gone', () => {
  const real = generateProfileFromOpenFlights(index, { airlineId: '1', hub: 'LHR', fleetSize: 3, registrations: 'g-euua, G-EUUB\nG-EUUC G-EUUA' });
  const tails = real.fleets[real.activeFleet].aircraft.map((a) => a.reg);
  assert.deepEqual(tails, ['G-EUUA', 'G-EUUB', 'G-EUUC']);
  const big = generateProfileFromOpenFlights(index, { airlineId: '1', hub: 'LHR', fleetSize: 100 });
  const regs = big.fleets[big.activeFleet].aircraft.map((a) => a.reg);
  assert.equal(new Set(regs).size, 100);
  assert.throws(() => generateProfileFromOpenFlights(index, { airlineId: '1', hub: 'LHR', registrations: '<b>' }), /Not a registration/);
});

test('Generator: codeshare routes are ignored, and a type new to the hub can be asked for', () => {
  const fallback = generateProfileFromOpenFlights(index, { airlineId: '1', hub: 'LHR', fleetTypeId: 'AT76', anyTypeRoutes: true });
  assert.ok(fallback.rotations.length > 0);
  assert.deepEqual(suggestFleetTypes(index, '1', 'LHR').map((t) => t.typeId),
    suggestFleetTypes({ ...index, routesByAirline: new Map([['1', [...index.routesByAirline.get('1'), { src: 'LHR', dst: 'JFK', stops: 0, codeshare: true, equipment: ['AT7'] }]]]) }, '1', 'LHR').map((t) => t.typeId));
});
