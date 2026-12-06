/**
 * Airline Profile model.
 *
 * A profile is a plain JSON document (see profiles/*.json) describing one airline: branding, hub,
 * currency, crew rules, ranks, fleet & tails, airports, rotations and seasonality. Every engine
 * module receives a runtime profile built by `createProfile()` so the same code drives any airline.
 */

import { FTL_RULESETS } from './ftl.js';
import { DEFAULT_MONTHLY, DEFAULT_EVENTS, DOW_PROFILES } from '../data/seasonality.js';

export const PROFILE_SCHEMA_VERSION = 1;
export const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PATTERN_TYPES = new Set(['turn', 'layover', 'either']);

export function buildDefaultRanks(fleetCodes = []) {
  const all = [...fleetCodes];
  return [
    { code: 'SO', title: 'Second Officer', minHours: 0, badge: 'Junior line pilot', unlocks: all.slice(0, 1) },
    { code: 'FO', title: 'First Officer', minHours: 25, badge: 'Line First Officer', unlocks: all.slice(0, 1) },
    { code: 'SFO', title: 'Senior First Officer', minHours: 80, badge: 'Senior First Officer', unlocks: all },
    { code: 'CAPT', title: 'Captain', minHours: 150, badge: 'Line Captain', unlocks: all },
    { code: 'STC', title: 'Senior Training Captain', minHours: 250, badge: 'Fleet Examiner', unlocks: all }
  ];
}

/**
 * Returns a list of human-readable problems (empty when the raw profile is valid).
 */
export function validateProfile(raw) {
  const errors = [];
  const fail = (msg) => errors.push(msg);

  if (!raw || typeof raw !== 'object') return ['Profile must be a JSON object.'];
  if (raw.schemaVersion !== PROFILE_SCHEMA_VERSION) fail(`schemaVersion must be ${PROFILE_SCHEMA_VERSION}.`);
  if (typeof raw.id !== 'string' || !PROFILE_ID_PATTERN.test(raw.id)) fail('id must be lowercase letters, digits and dashes (2-64 chars).');
  if (!raw.name || typeof raw.name !== 'string') fail('name is required.');
  if (!raw.airline || !/^[A-Z0-9]{2,3}$/.test(raw.airline.iata || '')) fail('airline.iata must be 2-3 uppercase characters.');
  if (!raw.airline || !/^[A-Z0-9]{3}$/.test(raw.airline.icao || '')) fail('airline.icao must be 3 uppercase characters.');
  if (raw.ftl && !FTL_RULESETS[raw.ftl]) fail(`ftl must be one of ${Object.keys(FTL_RULESETS).join(', ')}.`);

  const airports = raw.airports && typeof raw.airports === 'object' ? raw.airports : null;
  if (!airports || Object.keys(airports).length < 2) {
    fail('airports must contain at least the hub and one outstation.');
  } else {
    for (const [key, ap] of Object.entries(airports)) {
      if (!ap || ap.iata !== key) fail(`airport ${key}: iata must match its key.`);
      else {
        if (!ap.icao) fail(`airport ${key}: icao is required.`);
        if (!Number.isFinite(ap.lat) || !Number.isFinite(ap.lon)) fail(`airport ${key}: lat/lon must be numbers.`);
        if (!Number.isFinite(ap.utcOffset)) fail(`airport ${key}: utcOffset must be a number.`);
        if (!Array.isArray(ap.gates) || ap.gates.length === 0) fail(`airport ${key}: gates must be a non-empty array.`);
      }
    }
    if (!raw.hub || !airports[raw.hub]) fail('hub must reference an airport in airports.');
  }

  const fleets = raw.fleets && typeof raw.fleets === 'object' ? raw.fleets : null;
  const activeFleet = fleets && raw.activeFleet ? fleets[raw.activeFleet] : null;
  if (!activeFleet) {
    fail('activeFleet must reference an entry in fleets.');
  } else {
    if (!activeFleet.variants || Object.keys(activeFleet.variants).length === 0) fail('active fleet needs at least one variant.');
    if (!Array.isArray(activeFleet.aircraft) || activeFleet.aircraft.length === 0) fail('active fleet needs at least one aircraft.');
    else {
      const regs = new Set();
      for (const ac of activeFleet.aircraft) {
        if (!ac.reg) fail('every aircraft needs a reg.');
        else if (regs.has(ac.reg)) fail(`duplicate registration ${ac.reg}.`);
        else regs.add(ac.reg);
        if (!activeFleet.variants?.[ac.variant]) fail(`aircraft ${ac.reg} references unknown variant ${ac.variant}.`);
      }
    }
    for (const [vc, v] of Object.entries(activeFleet.variants || {})) {
      for (const field of ['seats', 'businessSeats', 'economySeats', 'oewKg', 'mzfwKg', 'mtowKg', 'mlwKg', 'maxFuelKg', 'maxCargoHoldKg']) {
        if (!Number.isFinite(v[field])) fail(`variant ${vc}: ${field} must be a number.`);
      }
    }
    for (const field of ['burnKgPerHr', 'climbBiasKg', 'finalReserveKg', 'baseCI', 'cruiseMach']) {
      if (!Number.isFinite(activeFleet[field])) fail(`active fleet: ${field} must be a number.`);
    }
  }

  if (!Array.isArray(raw.rotations) || raw.rotations.length === 0) {
    fail('rotations must be a non-empty array.');
  } else {
    const ids = new Set();
    for (const r of raw.rotations) {
      if (!r.id || ids.has(r.id)) fail(`rotation id "${r.id}" is missing or duplicated.`);
      ids.add(r.id);
      if (airports && !airports[r.dest]) fail(`rotation ${r.id}: unknown destination ${r.dest}.`);
      if (!r.outFlt || !r.inFlt) fail(`rotation ${r.id}: outFlt and inFlt are required.`);
      if (!HHMM.test(r.depHubLocal || '')) fail(`rotation ${r.id}: depHubLocal must be HH:MM.`);
      if (!(r.outBlockMin > 0) || !(r.inBlockMin > 0)) fail(`rotation ${r.id}: block times must be positive.`);
      if (!(r.turnMin >= 0)) fail(`rotation ${r.id}: turnMin must be >= 0.`);
      if (!PATTERN_TYPES.has(r.patternType)) fail(`rotation ${r.id}: patternType must be turn, layover or either.`);
      if (!Array.isArray(r.daysOfWeek) || r.daysOfWeek.length === 0) fail(`rotation ${r.id}: daysOfWeek is required.`);
      if (!(r.refEconomyFare > 0) || !(r.refBusinessFare > 0)) fail(`rotation ${r.id}: reference fares must be positive.`);
      if (fleets && r.fleet && !fleets[r.fleet]) fail(`rotation ${r.id}: unknown fleet ${r.fleet}.`);
    }
  }
  return errors;
}

/**
 * Validate and build the runtime profile used by the engine and UI.
 */
export function createProfile(raw) {
  const errors = validateProfile(raw);
  if (errors.length > 0) {
    const err = new Error(`Invalid airline profile${raw?.id ? ` "${raw.id}"` : ''}: ${errors.slice(0, 6).join(' ')}`);
    err.details = errors;
    throw err;
  }

  const fleetCodes = Object.keys(raw.fleets);
  const hubAirport = raw.airports[raw.hub];

  return {
    ...raw,
    currency: { code: 'USD', symbol: '$', perUsd: 1, ...(raw.currency || {}) },
    ftl: raw.ftl || 'EASA',
    staffIdPrefix: raw.staffIdPrefix || raw.airline.iata,
    brand: {
      title: `${raw.airline.name || raw.name} // Flight Dispatch`,
      subtitle: `${hubAirport.icao} Crew Base · ${raw.fleets[raw.activeFleet].name} Line Operations`,
      ...(raw.brand || {})
    },
    regionLabels: { HUB: `${hubAirport.city} Hub`, ...(raw.regionLabels || {}) },
    defaultBids: { regions: [], pinnedDestinations: [], ...(raw.defaultBids || {}) },
    ranks: Array.isArray(raw.ranks) && raw.ranks.length > 0 ? raw.ranks : buildDefaultRanks(fleetCodes),
    simbrief: { airline: raw.airline.icao, operatorName: (raw.airline.name || raw.name).toUpperCase(), ...(raw.simbrief || {}) },
    seasonality: {
      monthly: { ...DEFAULT_MONTHLY, ...(raw.seasonality?.monthly || {}) },
      events: raw.seasonality?.events || DEFAULT_EVENTS,
      dow: raw.seasonality?.dow || DOW_PROFILES
    },
    defaultPilot: {
      name: 'A. PILOT',
      staffId: `${raw.staffIdPrefix || raw.airline.iata}10001`,
      ...(raw.defaultPilot || {})
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Profile accessors
// ---------------------------------------------------------------------------------------------

export function getHubAirport(profile) {
  return profile.airports[profile.hub];
}

export function getOutstations(profile) {
  return Object.values(profile.airports).filter((a) => a.iata !== profile.hub && a.network !== false);
}

export function getFleet(profile, fleetCode) {
  return profile.fleets[fleetCode || profile.activeFleet] || profile.fleets[profile.activeFleet];
}

export function getActiveFleet(profile) {
  return profile.fleets[profile.activeFleet];
}

export function getAircraftByReg(profile, reg, fleetCode) {
  const fleet = getFleet(profile, fleetCode);
  return fleet.aircraft.find((ac) => ac.reg === reg) || fleet.aircraft[0];
}

export function getVariantSpec(profile, variantCode, fleetCode) {
  const fleet = getFleet(profile, fleetCode);
  return fleet.variants[variantCode] || Object.values(fleet.variants)[0];
}

export function getRotationById(profile, id) {
  return profile.rotations.find((r) => r.id === id) || null;
}

export function getEffectiveIcao(airport, useLegacyKti = false) {
  if (!airport) return '';
  if (useLegacyKti && airport.legacyIcao) return airport.legacyIcao;
  return airport.icao;
}

export function formatFlightNumber(profile, digits) {
  return `${profile.airline.iata}${digits}`;
}

export function formatMoney(profile, amount) {
  const sym = profile.currency.symbol || profile.currency.code || '';
  return `${sym}${Number(amount).toLocaleString('en-US')}`;
}

// ---------------------------------------------------------------------------------------------
// Time zones with optional daylight saving (airport.dst uses OpenFlights letter codes)
// ---------------------------------------------------------------------------------------------

function nthSundayUtc(year, monthIdx, n) {
  if (n > 0) {
    const first = new Date(Date.UTC(year, monthIdx, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(year, monthIdx + 1, 0));
  return lastDay.getUTCDate() - lastDay.getUTCDay();
}

function isDstActive(code, dateStr) {
  if (!code || !dateStr) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const md = (mm, dd) => mm * 100 + dd;
  const cur = md(m, d);
  switch (code) {
    case 'E': return cur >= md(3, nthSundayUtc(y, 2, -1)) && cur < md(10, nthSundayUtc(y, 9, -1));
    case 'A': return cur >= md(3, nthSundayUtc(y, 2, 2)) && cur < md(11, nthSundayUtc(y, 10, 1));
    case 'O': return cur >= md(10, nthSundayUtc(y, 9, 1)) || cur < md(4, nthSundayUtc(y, 3, 1));
    case 'Z': return cur >= md(9, nthSundayUtc(y, 8, -1)) || cur < md(4, nthSundayUtc(y, 3, 1));
    default: return false;
  }
}

/**
 * UTC offset (hours) for an airport on a given local date, including DST when the airport declares it.
 */
export function airportUtcOffset(airport, dateStr) {
  return airport.utcOffset + (isDstActive(airport.dst, dateStr) ? 1 : 0);
}

// ---------------------------------------------------------------------------------------------
// Seasonality lookups
// ---------------------------------------------------------------------------------------------

export function getMonthlyFactor(profile, region, monthIndex) {
  const series = profile.seasonality.monthly[region] || profile.seasonality.monthly.DEFAULT;
  return (series && series[monthIndex]) || 1.0;
}

export function getActiveEventsForDate(profile, dateStr, region) {
  const [, mm, dd] = dateStr.split('-').map(Number);
  const mmdd = mm * 100 + dd;

  const matched = [];
  for (const evt of profile.seasonality.events) {
    const start = evt.startMM * 100 + evt.startDD;
    const end = evt.endMM * 100 + evt.endDD;
    const inRange = start <= end ? (mmdd >= start && mmdd <= end) : (mmdd >= start || mmdd <= end);
    if (inRange) {
      const boost = evt.boosts[region] ?? evt.boosts.DEFAULT ?? 0;
      if (boost > 0) matched.push({ id: evt.id, name: evt.name, boost });
    }
  }
  return matched;
}
