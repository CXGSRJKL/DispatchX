/**
 * Accelerated Simulated MSFS 2024 ACARS Demo Flight Generator
 * Produces a realistic ~35-step OOOI telemetry sequence from Origin to Destination
 * so users and tests can verify live ACARS tracking and auto-PIREP filing without running MSFS.
 */

import { calcDistanceAndBearing } from '../engine/loadsheet.js';

export function createDemoFlightRunner({ armedFlight, airports = {}, onSample, onDone, tickMs = 600 }) {
  const origAp = airports[armedFlight?.orig];
  const destAp = airports[armedFlight?.dest];
  if (!origAp || !destAp) {
    throw new Error(`Demo flight needs coordinates for ${armedFlight?.orig || '?'} and ${armedFlight?.dest || '?'}.`);
  }
  const { bearingDeg } = calcDistanceAndBearing(origAp, destAp);
  const scheduledBlockMin = Number(armedFlight?.scheduledBlockMin) || 110;
  const startFuelKg = 9200;

  const lerp = (a, b, t) => a + (b - a) * t;

  // 35 realistic phase steps from gate departure to gate shutdown
  const plan = [
    // PREFLIGHT (2 ticks)
    { p: 0.00, alt: 28, agl: 0, gs: 0, ias: 0, vs: 0, onGnd: true, brk: true, eng: false, fuel: 9200 },
    { p: 0.00, alt: 28, agl: 0, gs: 0, ias: 0, vs: 0, onGnd: true, brk: true, eng: true, fuel: 9190 },
    // TAXI_OUT (3 ticks) -> OUT triggers here
    { p: 0.002, alt: 28, agl: 0, gs: 12, ias: 12, vs: 0, onGnd: true, brk: false, eng: true, fuel: 9160 },
    { p: 0.005, alt: 28, agl: 0, gs: 18, ias: 18, vs: 0, onGnd: true, brk: false, eng: true, fuel: 9120 },
    { p: 0.01, alt: 28, agl: 0, gs: 138, ias: 142, vs: 0, onGnd: true, brk: false, eng: true, fuel: 9060 },
    // CLIMB (7 ticks) -> OFF triggers on 2nd airborne tick
    { p: 0.02, alt: 450, agl: 420, gs: 175, ias: 168, vs: 2400, onGnd: false, brk: false, eng: true, fuel: 8990 },
    { p: 0.03, alt: 2100, agl: 2050, gs: 235, ias: 220, vs: 2700, onGnd: false, brk: false, eng: true, fuel: 8890 },
    { p: 0.06, alt: 8500, agl: 8400, gs: 295, ias: 255, vs: 2500, onGnd: false, brk: false, eng: true, fuel: 8740 },
    { p: 0.11, alt: 16400, agl: 16300, gs: 365, ias: 285, vs: 2100, onGnd: false, brk: false, eng: true, fuel: 8520 },
    { p: 0.16, alt: 25200, agl: 25100, gs: 410, ias: 290, vs: 1750, onGnd: false, brk: false, eng: true, fuel: 8260 },
    { p: 0.21, alt: 32500, agl: 32400, gs: 438, ias: 282, vs: 1100, onGnd: false, brk: false, eng: true, fuel: 8010 },
    { p: 0.25, alt: 35000, agl: 34900, gs: 452, ias: 278, vs: 420, onGnd: false, brk: false, eng: true, fuel: 7850 },
    // CRUISE (8 ticks)
    { p: 0.32, alt: 35000, agl: 34900, gs: 458, ias: 278, vs: 0, onGnd: false, brk: false, eng: true, fuel: 7580 },
    { p: 0.40, alt: 35000, agl: 34900, gs: 461, ias: 279, vs: 20, onGnd: false, brk: false, eng: true, fuel: 7290 },
    { p: 0.48, alt: 35000, agl: 34900, gs: 459, ias: 278, vs: -10, onGnd: false, brk: false, eng: true, fuel: 7000 },
    { p: 0.56, alt: 35000, agl: 34900, gs: 456, ias: 278, vs: 0, onGnd: false, brk: false, eng: true, fuel: 6720 },
    { p: 0.64, alt: 35000, agl: 34900, gs: 455, ias: 278, vs: 10, onGnd: false, brk: false, eng: true, fuel: 6440 },
    { p: 0.71, alt: 35000, agl: 34900, gs: 452, ias: 277, vs: -20, onGnd: false, brk: false, eng: true, fuel: 6200 },
    // DESCENT (6 ticks)
    { p: 0.76, alt: 31200, agl: 31100, gs: 425, ias: 280, vs: -1850, onGnd: false, brk: false, eng: true, fuel: 6040 },
    { p: 0.81, alt: 23800, agl: 23700, gs: 385, ias: 285, vs: -2100, onGnd: false, brk: false, eng: true, fuel: 5910 },
    { p: 0.86, alt: 16200, agl: 16100, gs: 335, ias: 275, vs: -1950, onGnd: false, brk: false, eng: true, fuel: 5790 },
    { p: 0.90, alt: 10400, agl: 10300, gs: 285, ias: 248, vs: -1600, onGnd: false, brk: false, eng: true, fuel: 5690 },
    { p: 0.93, alt: 6200, agl: 6100, gs: 245, ias: 225, vs: -1350, onGnd: false, brk: false, eng: true, fuel: 5610 },
    // APPROACH (6 ticks)
    { p: 0.96, alt: 3200, agl: 3120, gs: 195, ias: 188, vs: -850, onGnd: false, brk: false, eng: true, fuel: 5540 },
    { p: 0.98, alt: 1850, agl: 1790, gs: 162, ias: 158, vs: -740, onGnd: false, brk: false, eng: true, fuel: 5490 },
    { p: 0.992, alt: 820, agl: 780, gs: 145, ias: 142, vs: -690, onGnd: false, brk: false, eng: true, fuel: 5450 },
    { p: 0.997, alt: 260, agl: 220, gs: 138, ias: 136, vs: -620, onGnd: false, brk: false, eng: true, fuel: 5420 },
    { p: 0.999, alt: 75, agl: 35, gs: 134, ias: 132, vs: -132, onGnd: false, brk: false, eng: true, fuel: 5400 },
    // ON (touchdown frame zeroes VS just like MSFS!)
    { p: 1.00, alt: 35, agl: 0, gs: 126, ias: 124, vs: 0, onGnd: true, brk: false, eng: true, fuel: 5380 },
    // TAXI_IN (3 ticks)
    { p: 1.00, alt: 35, agl: 0, gs: 42, ias: 40, vs: 0, onGnd: true, brk: false, eng: true, fuel: 5350 },
    { p: 1.00, alt: 35, agl: 0, gs: 16, ias: 16, vs: 0, onGnd: true, brk: false, eng: true, fuel: 5310 },
    { p: 1.00, alt: 35, agl: 0, gs: 0, ias: 0, vs: 0, onGnd: true, brk: true, eng: true, fuel: 5280 },
    // IN (engines off at gate)
    { p: 1.00, alt: 35, agl: 0, gs: 0, ias: 0, vs: 0, onGnd: true, brk: true, eng: false, fuel: 5260 }
  ];

  let idx = 0;
  let timer = null;
  let stopped = false;

  const baseNow = Date.now();
  const simulatedBlockMs = (scheduledBlockMin + 2) * 60000;

  function step() {
    if (stopped || idx >= plan.length) {
      timer = null;
      if (!stopped) onDone?.();
      return;
    }

    const row = plan[idx];
    const isFinal = idx === plan.length - 1;
    // Spread simulated timestamps realistically so OOOI UTC times look authentic
    const simTs = baseNow + Math.round((idx / (plan.length - 1)) * simulatedBlockMs);

    onSample({
      timestampMs: simTs,
      lat: lerp(origAp.lat, destAp.lat, row.p),
      lon: lerp(origAp.lon, destAp.lon, row.p),
      altFt: row.alt,
      aglFt: row.agl,
      gsKt: row.gs,
      iasKt: row.ias,
      vsFpm: row.vs,
      hdgDeg: bearingDeg,
      onGround: row.onGnd,
      parkingBrake: row.brk,
      enginesRunning: row.eng,
      fuelWeightKg: row.fuel,
      aircraftTitle: `Demo Aircraft (${armedFlight?.aircraftReg || 'N/A'}) [DEMO]`,
      simRate: 1,
      paused: false,
      demoMode: true,
      overrideBlockMin: isFinal ? scheduledBlockMin + 2 : undefined
    });

    idx += 1;
    if (!stopped && idx < plan.length) {
      timer = setTimeout(step, tickMs);
    } else if (!stopped) {
      timer = null;
      onDone?.();
    }
  }

  return {
    start() {
      if (stopped || timer) return;
      step();
    },
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
  };
}
