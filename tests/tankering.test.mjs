import test from 'node:test';
import assert from 'node:assert/strict';

import { loadProfile } from './helpers.mjs';
import { evaluateTankering, DEFAULT_TANKER_BURN_PENALTY_PER_HOUR } from '../engine/tankering.js';
import { buildDispatchRelease } from '../engine/loadsheet.js';
import { estimateSectorDemand } from '../engine/demand-model.js';
import { FuelReleaseTracker } from '../engine/fuel-release.js';
import { FUEL_PRICES, getFuelPrice, isFuelPriceDataStale } from '../data/fuel-prices.js';

const profile = loadProfile('cathay-a321neo');
const D1 = '2026-12-06';

const baseArgs = {
  origPriceUsdPerKg: 0.8,
  destPriceUsdPerKg: 1.1,
  flightHours: 2,
  nextSectorFuelNeedKg: 2000,
  maxExtraKg: 3000,
  burnPenaltyPerHour: DEFAULT_TANKER_BURN_PENALTY_PER_HOUR,
  minSavingUsd: 0,
  carryFraction: 1,
  tankCapacityKg: 5000,
  mtowHeadroomKg: 8000,
  mlwHeadroomKg: 7000
};

function releaseFor(ac, extra = {}) {
  const rot = profile.rotations.find((r) => r.dest === 'TPE') || profile.rotations[0];
  const demand = estimateSectorDemand({ profile, rotation: rot, direction: 'outbound', dateStr: D1, aircraftVariant: ac.variant });
  const leg = {
    legId: 'TANK-1', fltNumDigits: rot.outFlt, orig: 'HKG', dest: rot.dest, dateStr: D1, arrDateStr: D1,
    stdLocal: rot.depHubLocal, staLocal: '14:00', blockMin: rot.outBlockMin, direction: 'outbound'
  };
  return buildDispatchRelease({ profile, leg, aircraft: ac, demand, extraFuelKg: 0, ...extra });
}

test('Fuel data: staleness, profile override, missing prices and stub warning flag', () => {
  assert.equal(isFuelPriceDataStale('2026-01-01', '2026-12-06', 90), true);  assert.equal(isFuelPriceDataStale('2026-11-01', '2026-12-06', 90), false);
  assert.equal(isFuelPriceDataStale(null, '2026-12-06', 90), true);
  assert.equal(isFuelPriceDataStale('not-a-date', '2026-12-06', 90), true);

  assert.equal(getFuelPrice('ZZZZ'), null, 'missing price is null, never NaN');
  assert.equal(getFuelPrice(''), null);
  const vhhh = getFuelPrice('VHHH');
  assert.ok(vhhh && vhhh.usdPerKg > 0);
  assert.equal(vhhh.source, 'dataset');
  const override = getFuelPrice('VHHH', { profile: { fuelPrices: { VHHH: 1.25 } } });
  assert.equal(override.usdPerKg, 1.25);
  assert.equal(override.source, 'profile');
  assert.equal(FUEL_PRICES.stub, false);
  assert.equal(FUEL_PRICES.asOf, '2026-12-06');
  assert.ok(FUEL_PRICES.airports.VHHH);

  const noPrice = evaluateTankering({ ...baseArgs, origPriceUsdPerKg: null, destPriceUsdPerKg: 1.1 });
  assert.equal(noPrice.recommended, false);
  assert.equal(noPrice.extraFuelKg, 0);
  assert.equal(Number.isNaN(noPrice.netSavingUsd), false);
});

test('Tankering: no recommendation at or below the break-even price ratio', () => {
  const even = evaluateTankering({ ...baseArgs, destPriceUsdPerKg: baseArgs.origPriceUsdPerKg });
  assert.equal(even.recommended, false);
  assert.equal(even.extraFuelKg, 0);
  assert.ok(even.netSavingUsd <= 0);

  const slightlyAbove = evaluateTankering({ ...baseArgs, destPriceUsdPerKg: 0.8 * 1.05 });
  assert.equal(slightlyAbove.recommended, false);
  assert.ok(slightlyAbove.reasons.some((r) => /break-even/i.test(r)));

  const missing = evaluateTankering({ ...baseArgs, destPriceUsdPerKg: null });
  assert.equal(missing.recommended, false);
  assert.equal(Number.isNaN(missing.netSavingUsd), false, 'never NaN');
});

test('Tankering: recommends and rounds down to 50 kg when the price advantage clears the break-even', () => {
  const r = evaluateTankering(baseArgs);
  assert.equal(r.recommended, true);
  assert.equal(r.extraFuelKg, 2000);
  assert.ok(r.netSavingUsd > 0);
  assert.ok(r.breakEvenRatio > 1 && r.breakEvenRatio < 1.1);

  const rounded = evaluateTankering({ ...baseArgs, nextSectorFuelNeedKg: 737 });
  assert.equal(rounded.extraFuelKg, 700);
});

test('Tankering: each structural cap binds and is reported', () => {
  const cases = [
    ['next sector', { nextSectorFuelNeedKg: 737 }, 700, /next-sector/i],
    ['max extra', { maxExtraKg: 480 }, 450, /maximum extra/i],
    ['tank capacity', { tankCapacityKg: 620 }, 600, /tank capacity/i],
    ['MTOW', { mtowHeadroomKg: 480 }, 450, /MTOW/i],
    ['MLW', { mlwHeadroomKg: 120 }, 100, /MLW/i]
  ];
  for (const [name, patch, expected, reason] of cases) {
    const r = evaluateTankering({ ...baseArgs, ...patch });
    assert.equal(r.extraFuelKg, expected, name);
    assert.ok(r.reasons.some((x) => reason.test(x)), `${name} reason: ${r.reasons.join(' | ')}`);
  }
});

test('Tankering: a carry fraction limits the next-sector need', () => {
  const r = evaluateTankering({ ...baseArgs, carryFraction: 0.25 });
  assert.equal(r.extraFuelKg, 500);
  assert.ok(r.reasons.some((x) => /next-sector/i.test(x)));
});

test('Dispatch release is byte-identical when tankerFuelKg is omitted and exposes tankered fuel when present', () => {
  const ac = profile.fleets[profile.activeFleet].aircraft[0];
  const omitted = releaseFor(ac);
  const explicitZero = releaseFor(ac, { tankerFuelKg: 0 });
  assert.deepEqual(explicitZero.fuel, omitted.fuel);
  assert.equal(omitted.fuel.tankerFuelKg, 0);

  const tankered = releaseFor(ac, { tankerFuelKg: 1200 });
  assert.equal(tankered.fuel.tankerFuelKg, 1200);
  assert.equal(tankered.fuel.blockFuelKg, omitted.fuel.blockFuelKg + 1200);
  assert.equal(tankered.fuel.takeoffFuelKg, omitted.fuel.takeoffFuelKg + 1200);
  assert.equal(tankered.fuel.landingFuelKg, omitted.fuel.landingFuelKg + 1200);
  assert.equal(tankered.weights.towKg, omitted.weights.towKg + 1200);
  assert.equal(tankered.weights.lwKg, omitted.weights.lwKg + 1200);

  const huge = releaseFor(ac, { tankerFuelKg: 50000 });
  assert.ok(huge.fuel.tankerFuelKg <= 50000);
  assert.ok(huge.fuel.blockFuelKg <= huge.fuel.maxFuelKg, 'max fuel respected');
  assert.ok(huge.weights.towKg <= huge.weights.mtowKg + 1e-6, 'MTOW respected');
  assert.ok(huge.weights.lwKg <= huge.weights.mlwKg + 1e-6, 'MLW respected');

  // The fuel-release flow compares fuel on board with blockFuelKg, so tankered fuel is included.
  const tracker = new FuelReleaseTracker();
  const snap = tracker.sign({
    releaseId: tankered.releaseId,
    flightNumber: tankered.flightNumber,
    aircraftReg: tankered.aircraft.reg,
    plannedFuelKg: tankered.fuel.blockFuelKg - tankered.fuel.extraFuelKg,
    extraFuelKg: tankered.fuel.extraFuelKg,
    finalFuelKg: tankered.fuel.blockFuelKg,
    signedBy: 'A. WONG'
  }, { nowMs: 0 });
  assert.equal(snap.finalFuelKg, omitted.fuel.blockFuelKg + 1200);
  assert.ok(snap.finalFuelKg > omitted.fuel.blockFuelKg);
});
