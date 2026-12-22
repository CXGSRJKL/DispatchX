/**
 * Flight Dispatch Loadsheet, Navigation Geometry, Fuel Planner & Weight/Balance Engine
 */

import { getFleet, getVariantSpec, getEffectiveIcao, airportUtcOffset, formatFlightNumber } from './profile.js';

const EARTH_RADIUS_NM = 3440.065;
const MONTHS_UPPER = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

export function calcDistanceAndBearing(origAirport, destAirport) {
  const lat1 = toRad(origAirport.lat);
  const lon1 = toRad(origAirport.lon);
  const lat2 = toRad(destAirport.lat);
  const lon2 = toRad(destAirport.lon);

  const dLat = lat2 - lat1;
  const dLon = lon2 - lon1;

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const distanceNm = Math.round(EARTH_RADIUS_NM * c);

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const bearingDeg = Math.round((toDeg(Math.atan2(y, x)) + 360) % 360);

  return { distanceNm, bearingDeg };
}

/**
 * Convert local date & HH:MM at an airport with utcOffset into UTC date/time and SimBrief DDMMMYY.
 */
export function localToUtc(localDateStr, localTimeHHMM, utcOffsetHours) {
  const [y, m, d] = localDateStr.split('-').map(Number);
  const [hh, mm] = localTimeHHMM.split(':').map(Number);
  const localEpochMs = Date.UTC(y, m - 1, d, hh, mm, 0);
  const utcEpochMs = localEpochMs - utcOffsetHours * 3600 * 1000;
  const utcDt = new Date(utcEpochMs);

  const uY = utcDt.getUTCFullYear();
  const uM = utcDt.getUTCMonth();
  const uD = utcDt.getUTCDate();
  const uH = utcDt.getUTCHours();
  const uMin = utcDt.getUTCMinutes();

  const pad2 = (n) => String(n).padStart(2, '0');
  return {
    utcDateStr: `${uY}-${pad2(uM + 1)}-${pad2(uD)}`,
    utcTimeHHMM: `${pad2(uH)}:${pad2(uMin)}`,
    utcHour: pad2(uH),
    utcMin: pad2(uMin),
    simbriefDate: `${pad2(uD)}${MONTHS_UPPER[uM]}${String(uY).slice(-2)}`
  };
}

export function selectCruiseFlightLevel(distanceNm, bearingDeg, origAirport, destAirport, maxFl = null) {
  const eastbound = bearingDeg >= 0 && bearingDeg < 180;
  let fl;

  if (distanceNm < 160) {
    fl = eastbound ? 210 : 220;
  } else if (distanceNm < 340) {
    fl = eastbound ? 290 : 300;
  } else if (distanceNm < 560) {
    fl = eastbound ? 330 : 340;
  } else if (distanceNm < 1050) {
    fl = eastbound ? 350 : 360;
  } else {
    fl = eastbound ? 370 : 380;
  }

  // A deferred defect may cap the cruise level: take the highest level for this direction at or below it
  if (maxFl && fl > maxFl) {
    const levels = eastbound ? [210, 290, 310, 330, 350, 370] : [220, 300, 320, 340, 360, 380];
    fl = levels.filter((l) => l <= maxFl).pop() || (maxFl >= 280 ? 280 : 240);
  }

  const metricAirspace = Boolean(origAirport.metricAirspace || destAirport.metricAirspace);
  const metricMap = {
    240: 'S0730',
    280: 'S0850',
    310: 'S0950',
    320: 'S0980',
    210: 'S0630',
    220: 'S0660',
    290: 'S0890',
    300: 'S0920',
    330: 'S1010',
    340: 'S1040',
    350: 'S1070',
    360: 'S1100',
    370: 'S1130',
    380: 'S1160'
  };

  return {
    fl,
    flFormatted: `FL${fl}`,
    metricCode: metricAirspace ? (metricMap[fl] || 'S1070') : null,
    display: metricAirspace ? `FL${fl} (${metricMap[fl] || 'S1070'})` : `FL${fl}`,
    directionLabel: eastbound ? 'Eastbound RVSM (Odd)' : 'Westbound RVSM (Even)'
  };
}

export function computeDynamicCostIndex(demandTier, blockMin, baseCI = 25) {
  let ci = baseCI;
  if (demandTier === 'PEAK') ci += 6;
  else if (demandTier === 'HIGH') ci += 3;
  else if (demandTier === 'SOFT') ci -= 5;
  if (blockMin >= 210) ci += 2;
  return Math.max(15, Math.min(40, ci));
}

/**
 * Build a complete operational flight dispatch release & loadsheet for the given airline profile.
 */
export function buildDispatchRelease({
  profile,
  leg,
  aircraft,
  demand,
  extraFuelKg = 0,
  tankerFuelKg = 0,
  pilotProfile = null,
  useLegacyKti = false,
  maintenance = null
}) {
  const fleet = getFleet(profile, leg.fleetCode || aircraft.fleet);
  const variant = getVariantSpec(profile, aircraft.variant, fleet.code);
  const origAirport = profile.airports[leg.orig];
  const destAirport = profile.airports[leg.dest];
  const pilot = pilotProfile || profile.defaultPilot;
  const fmtKg = (n) => Number(n).toLocaleString('en-US');
  const origIcao = getEffectiveIcao(origAirport, useLegacyKti);
  const destIcao = getEffectiveIcao(destAirport, useLegacyKti);
  const altnIcao = destAirport.altn;

  const { distanceNm, bearingDeg } = calcDistanceAndBearing(origAirport, destAirport);
  // Deferred defects (accepted under the simulated MEL) restrict the operation
  const mx = maintenance?.effects || null;
  const mlwKg = variant.mlwKg - (mx?.mlwPenaltyKg || 0);
  const maxFuelKg = variant.maxFuelKg - (mx?.usableFuelPenaltyKg || 0);
  const cruise = selectCruiseFlightLevel(distanceNm, bearingDeg, origAirport, destAirport, mx?.maxFlightLevel || null);
  const costIndex = computeDynamicCostIndex(demand.demandTier, leg.blockMin, fleet.baseCI);

  // Block time & estimated air time
  const taxiOutMin = origAirport.taxiOut || 12;
  const taxiInMin = destAirport.taxiIn || 7;
  const airMin = Math.max(35, leg.blockMin - taxiOutMin - taxiInMin);
  const airHours = airMin / 60;

  // Weights: standard adult + carry-on mass (84 kg unless the profile overrides it)
  const oewKg = variant.oewKg;
  const paxMassKg = profile.paxMassKg || 84;
  const paxWeightKg = demand.totalPax * paxMassKg;
  const baggageKg = demand.baggageKg;

  // Fuel calculation (iterative adjustment for payload weight)
  const taxiFuelKg = Math.round((taxiOutMin * 14 + 30) / 10) * 10;
  const rawTripBurn = airHours * fleet.burnKgPerHr + fleet.climbBiasKg + (distanceNm * 0.14);
  const alternateFuelKg = destAirport.altnFuelKg || 1380;
  const finalReserveKg = fleet.finalReserveKg; // 1,150 kg (30 min hold)
  const clampedExtraKg = Math.max(0, Math.min(2500, Math.round(extraFuelKg / 50) * 50));
  const requestedTankerKg = Math.max(0, Math.round(Number(tankerFuelKg) / 50) * 50 || 0);

  // Initial freight capped to hold limit
  let freightKg = Math.min(demand.targetFreightKg, variant.maxCargoHoldKg);
  let payloadRestricted = false;
  let restrictionReason = '';

  const baseNonFreightZfw = oewKg + paxWeightKg + baggageKg;
  if (baseNonFreightZfw + freightKg > variant.mzfwKg) {
    freightKg = Math.max(0, variant.mzfwKg - baseNonFreightZfw);
    payloadRestricted = true;
    restrictionReason = `Capped by MZFW (${fmtKg(variant.mzfwKg)} kg)`;
  }

  // Refine trip fuel using actual ZFW factor
  let zfwKg = baseNonFreightZfw + freightKg;
  const weightMultiplier = 0.92 + ((zfwKg - oewKg) / (variant.mzfwKg - oewKg)) * 0.14;
  const baseTripFuelKg = Math.round((rawTripBurn * weightMultiplier) / 10) * 10;
  const mxFuelPenaltyKg = mx?.fuelPenaltyPct ? Math.round((baseTripFuelKg * mx.fuelPenaltyPct) / 10) * 10 : 0;
  const tripFuelKg = baseTripFuelKg + mxFuelPenaltyKg;
  const contingencyFuelKg = Math.max(200, Math.round((tripFuelKg * 0.05) / 10) * 10);
  let takeoffFuelKg = tripFuelKg + contingencyFuelKg + alternateFuelKg + finalReserveKg + clampedExtraKg;
  let landingFuelKg = contingencyFuelKg + alternateFuelKg + finalReserveKg + clampedExtraKg;
  const baseBlockFuelKg = takeoffFuelKg + taxiFuelKg;
  let blockFuelKg = baseBlockFuelKg;

  // Enforce MLW and MTOW structural protection by trimming freight if ever needed
  if (zfwKg + landingFuelKg > mlwKg) {
    const excessMlw = zfwKg + landingFuelKg - mlwKg;
    freightKg = Math.max(0, freightKg - excessMlw);
    zfwKg = baseNonFreightZfw + freightKg;
    payloadRestricted = true;
    restrictionReason = `Freight trimmed for MLW (${fmtKg(mlwKg)} kg${mx?.mlwPenaltyKg ? ', reduced by deferred defects' : ''})`;
  }

  if (zfwKg + takeoffFuelKg > variant.mtowKg) {
    const excessMtow = zfwKg + takeoffFuelKg - variant.mtowKg;
    freightKg = Math.max(0, freightKg - excessMtow);
    zfwKg = baseNonFreightZfw + freightKg;
    payloadRestricted = true;
    restrictionReason = `Freight trimmed for MTOW (${fmtKg(variant.mtowKg)} kg)`;
  }

  // IOC tankered fuel is separate from captain extra fuel and is not subject to the 2,500 kg clamp.
  // It is still limited by the remaining tank capacity, MTOW headroom and MLW headroom; if a limit
  // binds, the tankered quantity is reduced (freight is never trimmed for tankering).
  const tankerCaps = [
    requestedTankerKg,
    Math.max(0, maxFuelKg - baseBlockFuelKg),
    Math.max(0, variant.mtowKg - (zfwKg + takeoffFuelKg)),
    Math.max(0, mlwKg - (zfwKg + landingFuelKg))
  ];
  const tankerLimitKg = Math.min(...tankerCaps);
  const tankerFuelKgFinal = tankerLimitKg >= 50 ? Math.floor(tankerLimitKg / 50) * 50 : 0;
  const tankerCapped = tankerFuelKgFinal < requestedTankerKg;

  takeoffFuelKg += tankerFuelKgFinal;
  landingFuelKg += tankerFuelKgFinal;
  blockFuelKg = baseBlockFuelKg + tankerFuelKgFinal;
  if (blockFuelKg > maxFuelKg) blockFuelKg = maxFuelKg;

  const towKg = zfwKg + takeoffFuelKg;
  const lwKg = zfwKg + landingFuelKg;
  const totalPayloadKg = paxWeightKg + baggageKg + freightKg;

  // Approximate narrowbody-style CG (%MAC) and stabilizer trim estimate
  const payloadRatio = totalPayloadKg / (variant.mzfwKg - oewKg);
  const zfwMacPct = Number((25.2 + payloadRatio * 4.4 + (variant.businessSeats > 0 ? demand.paxJ / variant.businessSeats : 0) * 0.8).toFixed(1));
  const stabTrimVal = Number((0.4 - (zfwMacPct - 27.0) * 0.14).toFixed(1));
  const stabTrim = stabTrimVal >= 0 ? `UP ${stabTrimVal.toFixed(1)}` : `DN ${Math.abs(stabTrimVal).toFixed(1)}`;

  // UTC conversions
  const depUtc = localToUtc(leg.dateStr, leg.stdLocal, airportUtcOffset(origAirport, leg.dateStr));
  const arrDate = leg.arrDateStr || leg.dateStr;
  const arrUtc = localToUtc(arrDate, leg.staLocal, airportUtcOffset(destAirport, arrDate));

  const steh = Math.floor(leg.blockMin / 60);
  const stem = String(leg.blockMin % 60).padStart(2, '0');

  // Gate assignment deterministic per leg (prefer live HKIA gate on HKG outbound when present)
  const gateIdx = (Number(leg.fltNumDigits) + origAirport.iata.charCodeAt(0)) % origAirport.gates.length;
  const destGateIdx = (Number(leg.fltNumDigits) + destAirport.iata.charCodeAt(1)) % destAirport.gates.length;

  return {
    releaseId: `${profile.airline.iata}-REL-${leg.dateStr.replace(/-/g, '')}-${leg.fltNumDigits}`,
    profileId: profile.id,
    fleetCode: fleet.code,
    fleetName: fleet.name,
    fleetSpec: {
      simbriefDefaultType: fleet.simbriefDefaultType,
      cat: fleet.cat,
      equip: fleet.equip,
      transponder: fleet.transponder,
      pbn: fleet.pbn
    },
    airlineIata: profile.airline.iata,
    airlineIcao: profile.airline.icao,
    airlineName: profile.airline.name || profile.name,
    simbriefAirline: profile.simbrief.airline,
    operatorName: profile.simbrief.operatorName,
    currencyCode: profile.currency.code,
    fltNumDigits: leg.fltNumDigits,
    flightNumber: formatFlightNumber(profile, leg.fltNumDigits),
    callsign: `${profile.airline.icao}${leg.fltNumDigits}`,
    orig: leg.orig,
    dest: leg.dest,
    origIcao,
    destIcao,
    altnIcao,
    origName: origAirport.city,
    destName: destAirport.city,
    origGate: leg.live?.depGate || leg.liveGate || leg.depGate || origAirport.gates[gateIdx],
    destGate: leg.live?.arrGate || (origAirport.iata === profile.hub ? destAirport.gates[destGateIdx] : (leg.liveStand || destAirport.gates[destGateIdx])),
    // False when the gate above is a placeholder, not one the schedule feed reported
    origGateReal: Boolean(leg.live?.depGate || leg.liveGate || leg.depGate),
    destGateReal: Boolean(leg.live?.arrGate || (origAirport.iata !== profile.hub && leg.liveStand)),
    live: leg.live || null,
    liveStatus: leg.liveStatus || null,
    scheduleSource: leg.scheduleSource || 'PROFILE_STATIC',
    dateStr: leg.dateStr,
    stdLocal: leg.stdLocal,
    staLocal: leg.staLocal,
    stdUtc: depUtc.utcTimeHHMM,
    staUtc: arrUtc.utcTimeHHMM,
    utcDateStr: depUtc.utcDateStr,
    utcHour: depUtc.utcHour,
    utcMin: depUtc.utcMin,
    simbriefDate: depUtc.simbriefDate,
    blockMin: leg.blockMin,
    airMin,
    steh,
    stem,
    taxiOutMin,
    taxiInMin,
    distanceNm,
    bearingDeg,
    cruise,
    costIndex,
    aircraft,
    variant,
    demand,
    weights: {
      oewKg,
      paxWeightKg,
      baggageKg,
      freightKg,
      totalPayloadKg,
      zfwKg,
      mzfwKg: variant.mzfwKg,
      towKg,
      mtowKg: variant.mtowKg,
      lwKg,
      mlwKg,
      zfwMacPct,
      stabTrim,
      payloadRestricted,
      restrictionReason
    },
    fuel: {
      tripFuelKg,
      contingencyFuelKg,
      alternateFuelKg,
      finalReserveKg,
      extraFuelKg: clampedExtraKg,
      tankerFuelKg: tankerFuelKgFinal,
      tankerRequestedKg: requestedTankerKg,
      tankerCapped,
      taxiFuelKg,
      takeoffFuelKg,
      landingFuelKg,
      blockFuelKg,
      maxFuelKg,
      mxPenaltyKg: mxFuelPenaltyKg
    },
    maintenance: maintenance
      ? {
          status: maintenance.status,
          techDelayMin: maintenance.techDelayMin || 0,
          restrictions: [...(mx?.restrictions || [])],
          landingDistFactor: mx?.landingDistFactor || 1,
          maxFlightLevel: mx?.maxFlightLevel || null,
          deferred: (maintenance.deferred || []).map((d) => ({ id: d.id, title: d.title, category: d.category, dueDate: d.dueDate }))
        }
      : null,
    pilotProfile: pilot
  };
}
