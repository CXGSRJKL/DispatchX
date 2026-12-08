/**
 * IOC diversion ranking, fuel-deviation detection and the experimental fuel-leak simulator.
 *
 * These helpers are pure: coordinates and samples come from the caller, time is injected.
 */

import { calcDistanceAndBearing } from './loadsheet.js';

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return Object.values(value);
  return [];
}

function normIcao(value) {
  return String(value || '').toUpperCase();
}

function bearingDelta(a, b) {
  const d = Math.abs(((a - b) % 360 + 360) % 360);
  return d > 180 ? 360 - d : d;
}

function validPoint(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lon);
}

/**
 * Rank diversion airports ahead of the aircraft.
 *
 * Candidate airports come from the armed profile's airports plus any `airportOps` entry that also
 * carries coordinates. Airports below `minRunwayM`, without ops data (unless `allowUnknownOps`) or
 * behind the aircraft are excluded. The recommendation is advisory only: the pilot decides.
 */
export function rankDiversionAirports({
  position = null,
  destination = null,
  fuelOnBoardKg = 0,
  burnKgPerHr = 0,
  airports = {},
  airportOps = {},
  minRunwayM = 1800,
  allowUnknownOps = false,
  maxCandidates = 3,
  gsKt = 400,
  severity = 'moderate',
  diversionShare = 0.5,
  remainingMin = null,
  reserveMinutes = 30,
  criteria = null
} = {}) {
  const reasons = [];
  const continueEtaMin = validPoint(position) && validPoint(destination)
    ? Number((calcDistanceAndBearing(position, destination).distanceNm / Math.max(120, gsKt) * 60).toFixed(1))
    : null;

  if (!validPoint(position) || !validPoint(destination)) {
    return { divertTo: null, continueEtaMin, recommendation: 'CONTINUE', reasons: ['POSITION OR DESTINATION UNKNOWN'], candidates: [] };
  }

  const destIcao = normIcao(destination.icao);
  const destBearing = calcDistanceAndBearing(position, destination).bearingDeg;

  const merged = new Map();
  for (const ap of asArray(airports)) {
    if (validPoint(ap) && ap.icao) merged.set(normIcao(ap.icao), ap);
  }
  for (const [key, ops] of Object.entries(airportOps || {})) {
    const icao = normIcao(ops?.icao || key);
    if (!icao) continue;
    if (!merged.has(icao) && validPoint(ops)) {
      merged.set(icao, { icao, iata: ops.iata || null, city: ops.city || '', name: ops.name || '', lat: ops.lat, lon: ops.lon });
    }
  }

  const candidates = [];
  let excludedRunway = 0;
  let excludedUnknown = 0;
  let excludedBehind = 0;
  let excludedCriteria = 0;

  for (const ap of merged.values()) {
    const icao = normIcao(ap.icao);
    if (!icao || icao === destIcao) continue;
    if (!validPoint(ap)) continue;

    const toCand = calcDistanceAndBearing(position, ap);
    if (bearingDelta(toCand.bearingDeg, destBearing) > 90) {
      excludedBehind += 1;
      continue;
    }

    const ops = airportOps?.[icao] || null;
    const runwayM = Number.isFinite(Number(ops?.longestRunwayM)) ? Number(ops.longestRunwayM) : null;
    if (!ops) {
      if (!allowUnknownOps) {
        excludedUnknown += 1;
        continue;
      }
    } else if (runwayM == null) {
      if (!allowUnknownOps) {
        excludedUnknown += 1;
        continue;
      }
    } else if (runwayM < minRunwayM) {
      excludedRunway += 1;
      continue;
    }

    // Named scenario criteria. Unknown fields are treated as unknown (not as a failure), so the
    // empty airport-ops stub does not exclude everything.
    if (ops && criteria) {
      const key = String(criteria);
      const fails = (key === 'open24h' && ops.open24h === false)
        || (key === 'cat3_or_clear' && ops.cat3 === false && (runwayM == null || runwayM < 3000))
        || (key === 'customs_police' && (ops.customs === false || ops.police === false))
        || (key === 'hospitalAccess' && ops.hospitalAccess === false)
        || (key === 'hospitalAccess_24h' && (ops.hospitalAccess === false || ops.open24h === false));
      if (fails) {
        excludedCriteria += 1;
        continue;
      }
    }

    const distNm = toCand.distanceNm;
    const etaMin = Number((distNm / Math.max(120, gsKt) * 60).toFixed(1));
    const fuelNeededKg = Math.max(0, burnKgPerHr) * ((etaMin + reserveMinutes) / 60);
    const fuelOk = !(fuelOnBoardKg > 0) || fuelOnBoardKg >= fuelNeededKg;
    const arff = Number(ops?.arffCategory) || 0;
    const runwayBonus = runwayM == null ? 0 : Math.min(8, Math.max(0, runwayM - minRunwayM) / 400);
    const score = Number((distNm - runwayBonus - arff * 1.5).toFixed(2));

    candidates.push({
      icao,
      iata: ap.iata || ops?.iata || null,
      city: ap.city || ops?.city || '',
      name: ap.name || ops?.name || '',
      lat: ap.lat,
      lon: ap.lon,
      distNm,
      etaMin,
      runwayM,
      arffCategory: Number.isFinite(arff) ? arff : null,
      surface: ops?.surface || null,
      score,
      fuelOk,
      fuelNeededKg: Math.round(fuelNeededKg)
    });
  }

  candidates.sort((a, b) => (Number(b.fuelOk) - Number(a.fuelOk)) || (a.score - b.score) || a.distNm - b.distNm);
  const top = candidates.slice(0, Math.max(1, maxCandidates));
  const best = top[0] || null;

  if (excludedRunway) reasons.push(`${excludedRunway} AIRPORT(S) BELOW ${minRunwayM} M RUNWAY`);
  if (excludedUnknown) reasons.push(`${excludedUnknown} AIRPORT(S) WITHOUT OPS DATA`);
  if (excludedBehind) reasons.push(`${excludedBehind} AIRPORT(S) BEHIND THE AIRCRAFT`);
  if (excludedCriteria) reasons.push(`${excludedCriteria} AIRPORT(S) DO NOT MEET ${String(criteria).toUpperCase()} CRITERIA`);
  if (best && !best.fuelOk) reasons.push(`NEAREST SUITABLE AIRPORT MAY BE FUEL-CRITICAL (${best.fuelNeededKg} KG NEEDED)`);

  let recommendation;
  if (severity === 'severe') {
    recommendation = best ? 'DIVERT' : 'CONTINUE';
    reasons.unshift(best
      ? `SEVERE CASE: DIVERT IMMEDIATELY TO ${best.icao}`
      : 'SEVERE CASE BUT NO SUITABLE AIRPORT AHEAD — CONTINUE TO DESTINATION');
  } else if (severity === 'minor') {
    recommendation = 'CONTINUE';
    reasons.unshift('MINOR CASE: CONTINUE AND MONITOR');
  } else {
    const budgetMin = Number.isFinite(remainingMin) ? remainingMin : continueEtaMin;
    const thresholdMin = budgetMin == null ? null : budgetMin * diversionShare;
    if (best && thresholdMin != null && best.etaMin <= thresholdMin) {
      recommendation = 'DIVERT';
      reasons.unshift(`MODERATE CASE: ${best.icao} ETA ${Math.round(best.etaMin)} MIN <= ${Math.round(thresholdMin)} MIN THRESHOLD`);
    } else {
      recommendation = 'CONTINUE';
      reasons.unshift(best
        ? `MODERATE CASE: DIVERSION ETA ${Math.round(best.etaMin)} MIN EXCEEDS ${Math.round(thresholdMin ?? 0)} MIN THRESHOLD`
        : 'MODERATE CASE BUT NO SUITABLE AIRPORT AHEAD — CONTINUE');
    }
  }

  return {
    divertTo: best ? { icao: best.icao, iata: best.iata, distNm: best.distNm, etaMin: best.etaMin, fuelOk: best.fuelOk } : null,
    continueEtaMin,
    recommendation,
    reasons,
    candidates: top
  };
}

/**
 * True when fuel on board has been falling faster than `expectedBurnKgPerHr + thresholdKgPerHr`
 * for `consecutiveSamples` consecutive intervals.
 */
export function detectFuelDeviation({
  samples = [],
  expectedBurnKgPerHr = 0,
  thresholdKgPerHr = 100,
  consecutiveSamples = 3
} = {}) {
  const usable = samples.filter((s) => s && Number.isFinite(Number(s.fuelWeightKg ?? s.fuelKg)) && Number.isFinite(Number(s.timestampMs ?? s.ts)));
  const limit = Math.max(0, Number(thresholdKgPerHr) || 0);
  const expected = Math.max(0, Number(expectedBurnKgPerHr) || 0);
  const target = Math.max(1, Math.round(Number(consecutiveSamples) || 3));

  let streak = 0;
  let maxStreak = 0;
  let latestRate = null;
  let latestExcess = null;

  for (let i = 1; i < usable.length; i += 1) {
    const a = usable[i - 1];
    const b = usable[i];
    const t0 = Number(a.timestampMs ?? a.ts);
    const t1 = Number(b.timestampMs ?? b.ts);
    const dtHr = (t1 - t0) / 3600000;
    if (!(dtHr > 0)) continue;
    const burnKg = Number(a.fuelWeightKg ?? a.fuelKg) - Number(b.fuelWeightKg ?? b.fuelKg);
    const rate = burnKg / dtHr;
    latestRate = Math.round(rate);
    latestExcess = Math.round(rate - expected);
    if (rate > expected + limit) {
      streak += 1;
      maxStreak = Math.max(maxStreak, streak);
    } else {
      streak = 0;
    }
  }

  return {
    detected: streak >= target,
    consecutive: streak,
    maxConsecutive: maxStreak,
    observedBurnKgPerHr: latestRate,
    excessKgPerHr: latestExcess,
    thresholdKgPerHr: limit,
    expectedBurnKgPerHr: expected,
    reasons: streak >= target
      ? [`FUEL BURN ${latestRate} KG/H, ${latestExcess} KG/H ABOVE EXPECTED FOR ${streak} INTERVALS`]
      : [latestRate == null ? 'NOT ENOUGH SAMPLES' : `FUEL BURN WITHIN ${limit} KG/H OF EXPECTED`]
  };
}

/**
 * EXPERIMENTAL: produces kg of fuel to remove per tick when a simulated leak is active.
 * Purely advisory to the bridge; the simulator write path is documented as unverified.
 */
export class FuelLeakSimulator {
  constructor({ now = Date.now } = {}) {
    this._now = now;
    this._reset();
  }

  _reset() {
    this.active = false;
    this.rateKgPerMin = 0;
    this.severity = null;
    this.startedMs = null;
    this.lastTickMs = null;
    this.totalKg = 0;
    this._remainder = 0;
  }

  start({ rateKgPerMin = 0, severity = 'moderate', atMs = null } = {}) {
    this._reset();
    const rate = Number(rateKgPerMin);
    if (!Number.isFinite(rate) || rate <= 0) return this.getSnapshot();
    this.active = true;
    this.rateKgPerMin = rate;
    this.severity = severity;
    this.startedMs = atMs == null ? this._now() : atMs;
    this.lastTickMs = this.startedMs;
    return this.getSnapshot();
  }

  tick(nowMs = this._now()) {
    if (!this.active) return 0;
    const ts = Number(nowMs);
    if (!Number.isFinite(ts)) return 0;
    const elapsedMin = Math.max(0, (ts - this.lastTickMs) / 60000);
    this.lastTickMs = ts;
    const exact = this._remainder + this.rateKgPerMin * elapsedMin;
    const whole = Math.floor(exact);
    this._remainder = exact - whole;
    this.totalKg += whole;
    return whole;
  }

  stop() {
    this.active = false;
    return this.getSnapshot();
  }

  isActive() {
    return this.active;
  }

  getSnapshot() {
    return {
      active: this.active,
      severity: this.severity,
      rateKgPerMin: this.rateKgPerMin,
      totalKg: this.totalKg,
      startedMs: this.startedMs,
      lastTickMs: this.lastTickMs
    };
  }
}
