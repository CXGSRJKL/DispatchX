/**
 * Pricing & Seasonal Demand Model
 * Generates realistic passenger counts, cabin load factors, market fare estimates,
 * fare bucket tightness, and belly cargo demand from route economics, seasonal calendar,
 * named Asia-Pacific events, and day-of-week business/leisure curves.
 */

import { getVariantSpec, getMonthlyFactor, getActiveEventsForDate } from './profile.js';

export function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededFloat(seedStr) {
  let t = hashString(seedStr) + 0x6d2b79f5;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function parseUtcDayOfWeekAndMonth(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return {
    year: y,
    monthIndex: m - 1, // 0..11
    day: d,
    dow: dt.getUTCDay() // 0=Sun..6=Sat
  };
}

function getTimeWaveFactor(depLocal, marketType) {
  const [hh, mm] = depLocal.split(':').map(Number);
  const mins = hh * 60 + mm;
  if (marketType === 'trunk_business') {
    if ((mins >= 450 && mins <= 600) || (mins >= 990 && mins <= 1170)) return 1.06;
    if (mins >= 1260 || mins < 420) return 0.93;
    return 0.99;
  }
  if (marketType === 'leisure_resort') {
    if (mins >= 480 && mins <= 840) return 1.05;
    if (mins >= 1200) return 0.94;
    return 1.00;
  }
  if (mins >= 480 && mins <= 660) return 1.03;
  if (mins >= 1260) return 0.94;
  return 1.00;
}

function logisticLoadFactor(pressure, baseMid, steepness, minLf, maxLf) {
  const z = (pressure - 1.0) * steepness;
  const sig = 1 / (1 + Math.exp(-z));
  const raw = minLf + (maxLf - minLf) * sig;
  return clamp(raw + (baseMid - 0.5) * 0.08, minLf, maxLf);
}

function buildFareBuckets(fareIndex, lfPct) {
  if (fareIndex >= 1.24 || lfPct >= 92) {
    return 'Y4 B3 M2 K0 Q0 (Peak Tight)';
  }
  if (fareIndex >= 1.10 || lfPct >= 83) {
    return 'Y9 B7 M5 H3 L0 (High Demand)';
  }
  if (fareIndex >= 0.96 || lfPct >= 72) {
    return 'Y9 B9 M9 H7 Q4 N2 (Balanced)';
  }
  return 'Y9 B9 M9 Q9 N9 S9 (Value Open)';
}

/**
 * Estimate passenger, fare, baggage, and cargo demand for one flight sector.
 */
export function estimateSectorDemand({
  profile,
  rotation,
  direction = 'outbound',
  dateStr,
  depLocal,
  aircraftVariant = null,
  rerollSalt = 0
}) {
  const destAirport = profile.airports[rotation.dest];
  const region = destAirport.region;
  const variant = getVariantSpec(profile, aircraftVariant, rotation.fleet);
  const { monthIndex, dow } = parseUtcDayOfWeekAndMonth(dateStr);

  const fltNum = direction === 'outbound' ? rotation.outFlt : rotation.inFlt;
  const effectiveDep = depLocal || rotation.depHubLocal;

  const monthlyFactor = getMonthlyFactor(profile, region, monthIndex);
  const activeEvents = getActiveEventsForDate(profile, dateStr, region);
  const maxEventBoost = activeEvents.reduce((acc, evt) => Math.max(acc, evt.boost), 0);

  const dowProfile = profile.seasonality.dow[rotation.marketType] || profile.seasonality.dow.regional_mixed;
  const dirProfile = direction === 'outbound' ? dowProfile.outbound : dowProfile.inbound;
  const dowFactorY = dirProfile.Y[dow];
  const dowFactorJ = dirProfile.J[dow];

  const waveFactor = getTimeWaveFactor(effectiveDep, rotation.marketType);

  // Small reproducible stochastic micro-variance (+/- 5% around market trend)
  const seedBase = `${profile.airline.iata}${fltNum}|${dateStr}|${direction}|${rerollSalt}`;
  const noiseY = (seededFloat(`${seedBase}|Y`) - 0.5) * 0.09;
  const noiseJ = (seededFloat(`${seedBase}|J`) - 0.5) * 0.14;
  const noiseCargo = 0.85 + seededFloat(`${seedBase}|C`) * 0.32;

  const marketPressureY =
    rotation.baseYieldIndex *
    monthlyFactor *
    (1 + maxEventBoost) *
    dowFactorY *
    waveFactor *
    (1 + noiseY);

  const marketPressureJ =
    rotation.baseYieldIndex *
    (0.95 + (monthlyFactor - 1) * 0.7) *
    (1 + maxEventBoost * 0.75) *
    dowFactorJ *
    waveFactor *
    (1 + noiseJ);

  // Pricing estimation (market fare responds strongly to seasonal & event compression)
  const estEconomyFare = Math.round((rotation.refEconomyFare * clamp(marketPressureY, 0.78, 1.72)) / 10) * 10;
  const estBusinessFare = Math.round((rotation.refBusinessFare * clamp(marketPressureJ, 0.82, 1.58)) / 50) * 50;
  const fareIndex = Number((estEconomyFare / rotation.refEconomyFare).toFixed(2));

  // Revenue-managed load factors (high fare index implies strong demand -> tighter buckets & higher LF)
  const lfY = logisticLoadFactor(marketPressureY, 0.54, 4.3, 0.56, 0.99);
  const lfJ = logisticLoadFactor(marketPressureJ, 0.48, 3.8, 0.35, 1.00);

  const paxY = clamp(Math.round(lfY * variant.economySeats), 0, variant.economySeats);
  const paxJ = clamp(Math.round(lfJ * variant.businessSeats), 0, variant.businessSeats);
  const totalPax = paxJ + paxY;
  const loadFactorPct = Math.round((totalPax / variant.seats) * 100);

  let demandTier = 'MODERATE';
  if (fareIndex >= 1.24 || loadFactorPct >= 91) demandTier = 'PEAK';
  else if (fareIndex >= 1.09 || loadFactorPct >= 82) demandTier = 'HIGH';
  else if (fareIndex < 0.92 && loadFactorPct < 70) demandTier = 'SOFT';

  // Checked baggage estimation
  const avgBagKg = direction === 'outbound'
    ? destAirport.avgBagKgOutbound
    : destAirport.avgBagKgInbound;
  const bagRatio = rotation.marketType === 'leisure_resort'
    ? 0.92
    : rotation.marketType === 'trunk_business'
      ? 0.74
      : 0.83;
  const checkedBagsCount = Math.round(totalPax * bagRatio + paxJ * 0.15);
  const baggageKg = Math.round(totalPax * bagRatio * avgBagKg + paxJ * 4);

  // Belly freight demand (scaled by cargo profile & Q4 / pre-LNY trade seasonality)
  const cargoBaseMap = { high: 2850, medium: 1750, low: 920 };
  const baseCargo = cargoBaseMap[rotation.cargoProfile] || 1600;
  const tradeSeasonBoost = [0, 9, 10, 11].includes(monthIndex) ? 1.18 : 1.0;
  const targetFreightKg = Math.round((baseCargo * tradeSeasonBoost * noiseCargo) / 10) * 10;

  // Transparent drivers list for the UI
  const drivers = [];
  if (activeEvents.length > 0) {
    for (const evt of activeEvents) {
      drivers.push(`${evt.name} (+${Math.round(evt.boost * 100)}% seasonal surge)`);
    }
  } else if (monthlyFactor >= 1.12) {
    drivers.push(`High Season (${destAirport.region} ×${monthlyFactor.toFixed(2)})`);
  } else if (monthlyFactor <= 0.94) {
    drivers.push(`Shoulder Travel Period (${destAirport.region} ×${monthlyFactor.toFixed(2)})`);
  } else {
    drivers.push(`Standard Seasonal Baseline (×${monthlyFactor.toFixed(2)})`);
  }

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dowWord = dowFactorY >= 1.08
    ? 'Peak travel wave'
    : dowFactorY <= 0.92
      ? 'Midweek softer demand'
      : 'Normal day-of-week flow';
  drivers.push(`${dayNames[dow]} ${direction === 'outbound' ? 'Outbound' : 'Inbound'} · ${dowWord}`);

  if (waveFactor >= 1.04) {
    drivers.push(`Prime Departure Bank (${effectiveDep}L)`);
  } else if (waveFactor <= 0.95) {
    drivers.push(`Off-Peak Bank (${effectiveDep}L)`);
  }

  return {
    fltNum: `${profile.airline.iata}${fltNum}`,
    direction,
    dateStr,
    currencyCode: profile.currency.code,
    variantCode: variant.code,
    seatsJ: variant.businessSeats,
    seatsY: variant.economySeats,
    seatsTotal: variant.seats,
    paxJ,
    paxY,
    totalPax,
    loadFactorPct,
    lfJPct: variant.businessSeats > 0 ? Math.round((paxJ / variant.businessSeats) * 100) : 0,
    lfYPct: variant.economySeats > 0 ? Math.round((paxY / variant.economySeats) * 100) : 0,
    estEconomyFare,
    estBusinessFare,
    refEconomyFare: rotation.refEconomyFare,
    refBusinessFare: rotation.refBusinessFare,
    fareIndex,
    fareBuckets: buildFareBuckets(fareIndex, loadFactorPct),
    demandTier,
    checkedBagsCount,
    avgBagKg,
    baggageKg,
    targetFreightKg,
    cargoCommodity: rotation.cargoCommodity,
    activeEvents,
    drivers
  };
}
