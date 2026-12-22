import test from 'node:test';
import assert from 'node:assert/strict';

import { getAircraftByReg, getVariantSpec, getOutstations, getEffectiveIcao } from '../engine/profile.js';
import { loadProfile } from './helpers.mjs';
import { estimateSectorDemand } from '../engine/demand-model.js';
import { buildDispatchRelease, localToUtc } from '../engine/loadsheet.js';
import { buildSimBriefUrl, formatMcduBriefing } from '../engine/simbrief.js';
import { generateCrewRoster, createAdHocPairing } from '../engine/roster-engine.js';
import {
  createDefaultCareerState,
  getRankForHours,
  recordCompletedFlight,
  exportCareerJson,
  importCareerJson
} from '../engine/career.js';

const profile = loadProfile('cathay-a321neo');
const AIRPORTS = profile.airports;
const A321NEO_ROTATIONS = profile.rotations;
const FLEET_REGISTRY = profile.fleets;

test('Network completeness: all 33 real A321neo outstations, verified pairs, zero duplicates, HRB added & CTU removed', () => {
  const outstations = getOutstations(profile);
  assert.equal(outstations.length, 33, 'Expected 33 A321neo outstations');
  assert.equal(AIRPORTS.CTU, undefined, 'Obsolete CTU must be removed');
  assert.equal(AIRPORTS.HRB?.icao, 'ZYHB', 'HRB (Harbin ZYHB) must exist in AIRPORTS');
  assert.equal(AIRPORTS.PVG?.network, false, 'PVG must be tagged network: false');

  const servedDests = new Set(A321NEO_ROTATIONS.map((r) => r.dest));
  assert.equal(A321NEO_ROTATIONS.length, 45, `Expected 45 verified rotations, got ${A321NEO_ROTATIONS.length}`);

  for (const ap of outstations) {
    assert.ok(servedDests.has(ap.iata), `Outstation ${ap.iata} must be served by at least one rotation`);
  }

  const seenFlightNums = new Set();
  for (const rot of A321NEO_ROTATIONS) {
    assert.ok(AIRPORTS[rot.dest], `Rotation ${rot.id} references unknown airport ${rot.dest}`);
    assert.notEqual(AIRPORTS[rot.dest].network, false, `Rotation ${rot.id} should only target A21N outstations`);
    assert.match(rot.outFlt, /^\d{3}$/, `Rotation ${rot.id} outFlt must be 3 digits, got ${rot.outFlt}`);
    assert.match(rot.inFlt, /^\d{3}$/, `Rotation ${rot.id} inFlt must be 3 digits, got ${rot.inFlt}`);
    assert.ok(!seenFlightNums.has(rot.outFlt), `Duplicate outFlt CX${rot.outFlt} on ${rot.id}`);
    seenFlightNums.add(rot.outFlt);
    assert.ok(!seenFlightNums.has(rot.inFlt), `Duplicate inFlt CX${rot.inFlt} on ${rot.id}`);
    seenFlightNums.add(rot.inFlt);
  }
  assert.equal(seenFlightNums.size, 90, 'Expected 90 unique verified 3-digit CX flight numbers');

  const expectedPairs = [
    ['CX466', 'CX461'], ['CX464', 'CX469'], ['CX424', 'CX423'], ['CX448', 'CX449'],
    ['CX512', 'CX513'], ['CX528', 'CX529'], ['CX598', 'CX569'], ['CX532', 'CX563'],
    ['CX434', 'CX453'], ['CX426', 'CX427'], ['CX717', 'CX774'], ['CX653', 'CX654'],
    ['CX787', 'CX770'], ['CX773', 'CX778'], ['CX635', 'CX636'], ['CX729', 'CX730'],
    ['CX733', 'CX732'], ['CX633', 'CX634'], ['CX741', 'CX740'], ['CX743', 'CX742'],
    ['CX721', 'CX772'], ['CX605', 'CX600'], ['CX907', 'CX906'], ['CX921', 'CX922'],
    ['CX915', 'CX926'], ['CX988', 'CX989'], ['CX310', 'CX313'], ['CX978', 'CX979'],
    ['CX990', 'CX991'], ['CX384', 'CX355'], ['CX396', 'CX375'], ['CX962', 'CX963'],
    ['CX956', 'CX949'], ['CX356', 'CX357'], ['CX916', 'CX917'], ['CX966', 'CX929'],
    ['CX936', 'CX937'], ['CX968', 'CX927'], ['CX920', 'CX943'], ['CX952', 'CX957'],
    ['CX946', 'CX947'], ['CX942', 'CX933'], ['CX954', 'CX951'], ['CX340', 'CX395'],
    ['CX908', 'CX941']
  ];
  for (const [expOut, expIn] of expectedPairs) {
    const match = A321NEO_ROTATIONS.find((r) => `CX${r.outFlt}` === expOut && `CX${r.inFlt}` === expIn);
    assert.ok(match, `Missing verified Cathay pair ${expOut}/${expIn}`);
  }

  assert.equal(getEffectiveIcao(AIRPORTS.KTI, false), 'VDTI');
  assert.equal(getEffectiveIcao(AIRPORTS.KTI, true), 'VDPP');
});

test('Fleet integrity: 18 unique real Cathay A321neo tails with valid variants and SELCAL', () => {
  const fleet = FLEET_REGISTRY.A21N;
  assert.equal(fleet.aircraft.length, 18);

  const regs = new Set();
  const selcals = new Set();
  for (const ac of fleet.aircraft) {
    assert.match(ac.reg, /^B-H(P|Q)[A-Z]$/);
    assert.ok(!regs.has(ac.reg), `Duplicate registration ${ac.reg}`);
    regs.add(ac.reg);

    assert.ok(ac.variant === '32Q' || ac.variant === '32P', `Unexpected variant ${ac.variant}`);
    assert.match(ac.selcal, /^[A-S]{4}$/);
    assert.ok(!selcals.has(ac.selcal), `Duplicate SELCAL ${ac.selcal}`);
    selcals.add(ac.selcal);
  }

  assert.equal(fleet.aircraft.filter((a) => a.variant === '32Q').length, 16);
  assert.equal(fleet.aircraft.filter((a) => a.variant === '32P').length, 2);
});

test('Pricing & seasonal demand model: peak seasons yield strictly higher fares and loads than shoulder dates', () => {
  const fukRot = A321NEO_ROTATIONS.find((r) => r.id === 'FUK-M1');
  const hktRot = A321NEO_ROTATIONS.find((r) => r.id === 'HKT-M1');
  const pekRot = A321NEO_ROTATIONS.find((r) => r.id === 'PEK-N1');

  // Sakura Saturday vs June Tuesday
  const fukPeak = estimateSectorDemand({ profile, rotation: fukRot, direction: 'outbound', dateStr: '2026-04-04', aircraftVariant: '32P' });
  const fukShoulder = estimateSectorDemand({ profile, rotation: fukRot, direction: 'outbound', dateStr: '2026-06-09', aircraftVariant: '32P' });
  assert.ok(fukPeak.estEconomyFare > fukShoulder.estEconomyFare, 'Sakura fare should exceed June shoulder');
  assert.ok(fukPeak.loadFactorPct > fukShoulder.loadFactorPct, 'Sakura LF should exceed June shoulder');

  // Christmas vs June Tuesday
  const hktPeak = estimateSectorDemand({ profile, rotation: hktRot, direction: 'outbound', dateStr: '2026-12-23', aircraftVariant: '32Q' });
  const hktShoulder = estimateSectorDemand({ profile, rotation: hktRot, direction: 'outbound', dateStr: '2026-06-09', aircraftVariant: '32Q' });
  assert.ok(hktPeak.estEconomyFare > hktShoulder.estEconomyFare);
  assert.ok(hktPeak.loadFactorPct > hktShoulder.loadFactorPct);

  // Lunar New Year vs June Tuesday
  const pekPeak = estimateSectorDemand({ profile, rotation: pekRot, direction: 'outbound', dateStr: '2027-02-05', aircraftVariant: '32Q' });
  const pekShoulder = estimateSectorDemand({ profile, rotation: pekRot, direction: 'outbound', dateStr: '2026-06-09', aircraftVariant: '32Q' });
  assert.ok(pekPeak.estEconomyFare > pekShoulder.estEconomyFare);
  assert.ok(pekPeak.loadFactorPct > pekShoulder.loadFactorPct);

  // Determinism & cabin capacity bounds
  const fukPeakRepeat = estimateSectorDemand({ profile, rotation: fukRot, direction: 'outbound', dateStr: '2026-04-04', aircraftVariant: '32P' });
  assert.deepEqual(fukPeak, fukPeakRepeat);

  assert.ok(fukPeak.paxJ <= 12 && fukPeak.paxY <= 183);
  assert.ok(hktPeak.paxJ <= 12 && hktPeak.paxY <= 190);
});

test('Loadsheet structural legality across all 48 rotations, both directions, both variants, peak season + 1500kg extra fuel', () => {
  const ac32Q = getAircraftByReg(profile, 'B-HPB');
  const ac32P = getAircraftByReg(profile, 'B-HQD');

  for (const rot of A321NEO_ROTATIONS) {
    for (const dir of ['outbound', 'inbound']) {
      for (const ac of [ac32Q, ac32P]) {
        const demand = estimateSectorDemand({
          profile,
          rotation: rot,
          direction: dir,
          dateStr: '2026-12-24',
          aircraftVariant: ac.variant
        });

        const leg = {
          legId: `TEST-${rot.id}-${dir}`,
          fltNumDigits: dir === 'outbound' ? rot.outFlt : rot.inFlt,
          orig: dir === 'outbound' ? 'HKG' : rot.dest,
          dest: dir === 'outbound' ? rot.dest : 'HKG',
          dateStr: '2026-12-24',
          arrDateStr: '2026-12-24',
          stdLocal: rot.depHubLocal,
          staLocal: '14:00',
          blockMin: dir === 'outbound' ? rot.outBlockMin : rot.inBlockMin
        };

        const rel = buildDispatchRelease({
          profile,
          leg,
          aircraft: ac,
          demand,
          extraFuelKg: 1500
        });

        const v = getVariantSpec(profile, ac.variant);
        assert.ok(rel.weights.zfwKg <= v.mzfwKg, `${rot.id} ${dir} ${ac.variant} ZFW exceeded`);
        assert.ok(rel.weights.towKg <= v.mtowKg, `${rot.id} ${dir} ${ac.variant} TOW exceeded`);
        assert.ok(rel.weights.lwKg <= v.mlwKg, `${rot.id} ${dir} ${ac.variant} LW exceeded`);
        assert.ok(rel.fuel.blockFuelKg <= v.maxFuelKg, `${rot.id} ${dir} ${ac.variant} Fuel exceeded`);
        assert.ok(rel.weights.freightKg >= 0, `${rot.id} ${dir} ${ac.variant} negative freight`);
      }
    }
  }
});

test('SimBrief URL accuracy, unit conversions, UTC midnight rollover, and custom airframe support', () => {
  // Test UTC midnight rollover: 01:00 HKT (UTC+8) on 2026-12-06 -> 17:00Z on 05DEC26
  const utcRoll = localToUtc('2026-12-06', '01:00', 8);
  assert.equal(utcRoll.utcDateStr, '2026-12-05');
  assert.equal(utcRoll.utcHour, '17');
  assert.equal(utcRoll.utcMin, '00');
  assert.equal(utcRoll.simbriefDate, '05DEC26');

  const kixRot = A321NEO_ROTATIONS.find((r) => r.id === 'KIX-A1');
  assert.ok(kixRot, 'KIX-A1 rotation must exist');
  const ac = getAircraftByReg(profile, 'B-HQD');
  const demand = estimateSectorDemand({ profile, rotation: kixRot, direction: 'outbound', dateStr: '2026-12-06', aircraftVariant: '32P' });
  const leg = {
    legId: '2026-12-06-CX598',
    fltNumDigits: '598',
    orig: 'HKG',
    dest: 'KIX',
    dateStr: '2026-12-06',
    arrDateStr: '2026-12-06',
    stdLocal: '01:00',
    staLocal: '05:55',
    blockMin: 235
  };

  const rel = buildDispatchRelease({ profile, leg, aircraft: ac, demand, extraFuelKg: 500 });
  const urlStr = buildSimBriefUrl(rel, { pilotName: 'A. WONG', simbriefPilotId: '991234' });
  const parsed = new URL(urlStr);

  assert.equal(parsed.origin + parsed.pathname, 'https://dispatch.simbrief.com/options/custom');
  assert.equal(parsed.searchParams.get('airline'), 'CPA');
  assert.equal(parsed.searchParams.get('fltnum'), '598');
  assert.equal(parsed.searchParams.get('callsign'), 'CPA598');
  assert.equal(parsed.searchParams.get('orig'), 'VHHH');
  assert.equal(parsed.searchParams.get('dest'), 'RJBB');
  assert.equal(parsed.searchParams.get('date'), '05DEC26');
  assert.equal(parsed.searchParams.get('deph'), '17');
  assert.equal(parsed.searchParams.get('depm'), '00');
  assert.equal(parsed.searchParams.get('units'), 'KGS');
  assert.equal(parsed.searchParams.get('cruise'), 'CI');
  assert.equal(parsed.searchParams.get('reg'), 'B-HQD');
  assert.equal(parsed.searchParams.get('pid'), '991234');

  const cargoVal = Number(parsed.searchParams.get('cargo'));
  assert.ok(cargoVal >= 0 && cargoVal < 10, `Cargo must be in tonnes (<10), got ${cargoVal}`);

  const acdata = JSON.parse(parsed.searchParams.get('acdata'));
  assert.ok(acdata.cat && acdata.equip && acdata.transponder, 'cat, equip, transponder must all be present');
  assert.ok(acdata.oew > 107 && acdata.oew < 109, `32P OEW in klbs expected ~108.357, got ${acdata.oew}`);

  // Test 32Q OEW ~ 107.806 klbs
  const rel32Q = buildDispatchRelease({ profile, leg, aircraft: getAircraftByReg(profile, 'B-HPB'), demand });
  const acdataQ = JSON.parse(new URL(buildSimBriefUrl(rel32Q)).searchParams.get('acdata'));
  assert.equal(acdataQ.oew, 107.806);

  // Test custom user airframe ID omits acdata
  const customUrl = new URL(buildSimBriefUrl(rel, { customSimbriefAirframeId: '524528_1630222030662' }));
  assert.equal(customUrl.searchParams.get('type'), '524528_1630222030662');
  assert.equal(customUrl.searchParams.get('acdata'), null);

  // Tankering fuel must reach SimBrief, or its block fuel is short of the release.
  const tankered = { ...rel, fuel: { ...rel.fuel, tankerFuelKg: 4200 } };
  const tankerUrl = new URL(buildSimBriefUrl(tankered));
  assert.equal(tankerUrl.searchParams.get('addedfuel'), '4.70');
  assert.match(tankerUrl.searchParams.get('manualrmk'), /TANKERING 4200KG/);

  const briefText = formatMcduBriefing(rel);
  assert.ok(briefText.includes('CPA598') && briefText.includes('VHHH/HKG') && briefText.includes('RJBB/KIX'));
});

test('Roster skips departures that have already left on the first day only', () => {
  const build = (earliestDepMin) => generateCrewRoster({
    profile, startDateStr: '2026-12-06', lengthDays: 7, seed: 42, earliestDepMin
  });
  const min = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

  const afternoon = build(12 * 60).pairings[0];
  if (afternoon.legs.length > 0) assert.ok(min(afternoon.legs[0].stdLocal) >= 12 * 60);

  const tooLate = build(1440);
  assert.equal(tooLate.pairings[0].type, 'RDO');
  assert.equal(tooLate.pairings[0].legs.length, 0);
  assert.ok(tooLate.pairings.slice(1).some((p) => p.legs.length > 0));
});

test('Roster engine & HKCAD CAD 371 legality across all duty styles and lengths', () => {
  const styles = ['balanced', 'turns_only', 'layovers_preferred', 'high_sector'];
  for (const dutyStyle of styles) {
    for (const lengthDays of [7, 14]) {
      const roster = generateCrewRoster({
        profile,
        startDateStr: '2026-12-06',
        lengthDays,
        bids: {
          regions: ['TW', 'JP_KR', 'SEA', 'CN'],
          pinnedDestinations: ['TPE', 'KIX'],
          dutyStyle
        },
        seed: 42
      });

      assert.ok(roster.pairings.length > 0);
      for (const p of roster.pairings) {
        for (const d of p.days) {
          assert.equal(d.ftlLegal, true, `${dutyStyle} ${p.id} ${d.dateStr} violated CAD 371`);
          assert.ok(d.fdpMinutes <= d.maxFdpMinutes);
        }
        if (p.legs.length > 0) {
          assert.equal(p.legs[0].orig, 'HKG', `${p.id} must start at HKG`);
          assert.equal(p.legs[p.legs.length - 1].dest, 'HKG', `${p.id} must finish at HKG`);
          for (let i = 1; i < p.legs.length; i += 1) {
            assert.equal(p.legs[i].orig, p.legs[i - 1].dest, `${p.id} leg chain broken`);
          }
        }
        if (dutyStyle === 'turns_only') {
          assert.notEqual(p.type, 'LAYOVER-2D', 'turns_only should produce zero overnight layovers');
        }
      }
    }
  }

  // Ad-hoc open time pickup test
  const ktiRot = A321NEO_ROTATIONS.find((r) => r.dest === 'KTI');
  const adhoc = createAdHocPairing({ profile, rotation: ktiRot, dateStr: '2026-12-10', isLayover: false });
  assert.equal(adhoc.legs[0].orig, 'HKG');
  assert.equal(adhoc.legs[1].orig, 'KTI');
  assert.equal(adhoc.ftlLegal, true);
});

test('Career progression, rank thresholds, fleet tracking, and JSON export/import round-trip', () => {
  let state = createDefaultCareerState('2026-12-06', profile);
  assert.equal(getRankForHours(0, profile.ranks).current.code, 'SO');
  assert.equal(getRankForHours(15, profile.ranks).current.code, 'JFO');
  assert.equal(getRankForHours(85, profile.ranks).current.code, 'SFO');
  assert.equal(getRankForHours(150, profile.ranks).current.code, 'CAPT');

  const initialHpbHours = state.fleetState.find((a) => a.reg === 'B-HPB').hours;

  state = recordCompletedFlight(state, {
    legId: '2026-12-06-CX464',
    dateStr: '2026-12-06',
    flightNumber: 'CX464',
    orig: 'HKG',
    dest: 'TPE',
    destIcao: 'RCTP',
    aircraftReg: 'B-HPB',
    variantCode: '32Q',
    scheduledBlockMin: 110,
    actualBlockMin: 114,
    landingRateFpm: -128,
    fuelRemainingKg: 2650,
    paxCount: 184,
    freightKg: 2400,
    loadFactorPct: 91,
    onTime: true,
    remarks: 'Smooth vector onto RWY 05L'
  }, profile);

  assert.equal(state.careerStats.sectorsFlown, 1);
  assert.equal(state.careerStats.totalBlockMin, 114);
  assert.equal(state.careerStats.paxCarried, 184);
  assert.equal(state.careerStats.cargoKgCarried, 2400);
  assert.ok(state.visitedAirports.includes('TPE'));
  assert.equal(state.fleetState.find((a) => a.reg === 'B-HPB').currentStation, 'RCTP');
  assert.ok(state.fleetState.find((a) => a.reg === 'B-HPB').hours > initialHpbHours);

  const json = exportCareerJson(state);
  const restored = importCareerJson(json, profile);
  assert.deepEqual(restored, state);
});

test('Sector Length limits the rostered flights, not just their ranking', () => {
  const roster = generateCrewRoster({
    profile, startDateStr: '2026-12-06', lengthDays: 14, seed: 7, bids: { lengthPref: 'short' }
  });
  const outbound = roster.pairings.flatMap((p) => p.legs).filter((l) => l.direction === 'outbound');
  assert.ok(outbound.length > 0);
  for (const leg of outbound) assert.ok(leg.blockMin <= 120, `${leg.flightNumber} is ${leg.blockMin} min`);
});
