/**
 * OpenFlights (https://openflights.org/data) parsing, flight search and airline-profile generation.
 *
 * Pure functions only: the bridge downloads/caches the .dat files, this module turns their text into
 * a searchable index and can synthesize a complete airline profile (airports, fleet, rotations) from
 * an airline's real route network.
 *
 * Data caveats (shown in the UI): OpenFlights routes carry NO departure times or flight numbers and
 * the dataset was last substantially updated in 2017, so generated schedules, fares and tails are
 * synthetic. The route network and equipment types are the real-world part.
 */

import { calcDistanceAndBearing } from './loadsheet.js';
import { hashString } from './demand-model.js';
import { AIRCRAFT_TYPES, catalogTypeForEquipment, getAircraftType } from '../data/aircraft-types.js';
import { createProfile, PROFILE_SCHEMA_VERSION } from './profile.js';

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

/** Parse one OpenFlights CSV line (quoted fields, \N = null) into trimmed strings. */
export function parseDatLine(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields.map((f) => (f === '\\N' ? '' : f.trim()));
}

function datRows(text) {
  return String(text || '').split(/\r?\n/).filter((l) => l.trim().length > 0).map(parseDatLine);
}

export function parseAirlines(text) {
  return datRows(text).map((f) => ({
    id: f[0],
    name: f[1],
    alias: f[2],
    iata: f[3] && f[3] !== '-' && f[3] !== 'N/A' ? f[3].toUpperCase() : '',
    icao: f[4] && f[4] !== 'N/A' ? f[4].toUpperCase() : '',
    callsign: f[5],
    country: f[6],
    active: f[7] === 'Y'
  })).filter((a) => a.id && a.name);
}

export function parseAirports(text) {
  return datRows(text).map((f) => ({
    id: f[0],
    name: f[1],
    city: f[2],
    country: f[3],
    iata: f[4].toUpperCase(),
    icao: f[5].toUpperCase(),
    lat: Number(f[6]),
    lon: Number(f[7]),
    altFt: Number(f[8]) || 0,
    tz: f[9] === '' ? NaN : Number(f[9]),
    dst: f[10],
    tzName: f[11],
    type: f[12]
  })).filter((a) => a.id && Number.isFinite(a.lat) && Number.isFinite(a.lon));
}

export function parseRoutes(text) {
  return datRows(text).map((f) => ({
    airlineCode: f[0],
    airlineId: f[1],
    src: f[2].toUpperCase(),
    dst: f[4].toUpperCase(),
    codeshare: f[6] === 'Y',
    stops: Number(f[7]) || 0,
    equipment: f[8] ? f[8].split(/\s+/).filter(Boolean) : []
  })).filter((r) => r.src && r.dst);
}

// ---------------------------------------------------------------------------------------------
// Index & search
// ---------------------------------------------------------------------------------------------

export function buildOpenFlightsIndex({ airlinesText, airportsText, routesText }) {
  const airlines = parseAirlines(airlinesText);
  const airports = parseAirports(airportsText);
  const routes = parseRoutes(routesText);

  const airlineById = new Map(airlines.map((a) => [a.id, a]));
  const airportByIata = new Map();
  const airportByIcao = new Map();
  for (const ap of airports) {
    if (ap.iata && ap.iata.length === 3 && !airportByIata.has(ap.iata)) airportByIata.set(ap.iata, ap);
    if (ap.icao && ap.icao.length === 4 && !airportByIcao.has(ap.icao)) airportByIcao.set(ap.icao, ap);
  }

  const routesByAirline = new Map();
  for (const r of routes) {
    const key = r.airlineId || r.airlineCode;
    if (!routesByAirline.has(key)) routesByAirline.set(key, []);
    routesByAirline.get(key).push(r);
  }

  return { airlines, airports, routes, airlineById, airportByIata, airportByIcao, routesByAirline };
}

function summarizeAirline(index, airline) {
  return {
    id: airline.id,
    name: airline.name,
    iata: airline.iata,
    icao: airline.icao,
    callsign: airline.callsign,
    country: airline.country,
    active: airline.active,
    routeCount: (index.routesByAirline.get(airline.id) || []).length
  };
}

/** Airlines matching a name / IATA / ICAO fragment, most routes first. Airlines without routes are omitted. */
export function searchAirlines(index, query, { activeOnly = true, limit = 25 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const results = [];
  for (const airline of index.airlines) {
    if (activeOnly && !airline.active) continue;
    const routeCount = (index.routesByAirline.get(airline.id) || []).length;
    if (routeCount === 0) continue;
    if (q) {
      const hay = `${airline.name} ${airline.iata} ${airline.icao} ${airline.callsign} ${airline.country}`.toLowerCase();
      const exactCode = airline.iata.toLowerCase() === q || airline.icao.toLowerCase() === q;
      if (!exactCode && !hay.includes(q)) continue;
    }
    results.push({ ...summarizeAirline(index, airline), routeCount });
  }
  results.sort((a, b) => b.routeCount - a.routeCount || a.name.localeCompare(b.name));
  return results.slice(0, limit);
}

export function searchAirports(index, query, limit = 15) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const ap of index.airports) {
    if (!ap.iata || ap.iata.length !== 3) continue;
    const hay = `${ap.iata} ${ap.icao} ${ap.name} ${ap.city} ${ap.country}`.toLowerCase();
    if (hay.includes(q)) out.push({ iata: ap.iata, icao: ap.icao, name: ap.name, city: ap.city, country: ap.country });
    if (out.length >= limit) break;
  }
  return out;
}

function airportPoint(index, code) {
  return index.airportByIata.get(code) || index.airportByIcao.get(code) || null;
}

/**
 * Search real-world routes. Filters are all optional; `from`/`to` accept IATA or ICAO codes.
 */
export function searchRoutes(index, { airlineId = '', from = '', to = '', equipment = '', nonstopOnly = true, limit = 100 } = {}) {
  const fromCode = String(from).trim().toUpperCase();
  const toCode = String(to).trim().toUpperCase();
  const equipCode = String(equipment).trim().toUpperCase();
  const pool = airlineId ? (index.routesByAirline.get(String(airlineId)) || []) : index.routes;

  const out = [];
  for (const r of pool) {
    if (nonstopOnly && r.stops > 0) continue;
    if (fromCode && r.src !== fromCode) continue;
    if (toCode && r.dst !== toCode) continue;
    if (equipCode && !r.equipment.includes(equipCode)) continue;

    const a = airportPoint(index, r.src);
    const b = airportPoint(index, r.dst);
    const airline = index.airlineById.get(r.airlineId);
    out.push({
      airlineId: r.airlineId,
      airlineName: airline?.name || r.airlineCode,
      airlineIata: airline?.iata || r.airlineCode,
      from: r.src,
      to: r.dst,
      fromCity: a?.city || '',
      toCity: b?.city || '',
      toCountry: b?.country || '',
      distanceNm: a && b ? calcDistanceAndBearing(a, b).distanceNm : null,
      equipment: r.equipment,
      codeshare: r.codeshare
    });
    if (out.length >= limit) break;
  }
  return out;
}

// Codeshare rows are flights a partner operates, on the partner's aircraft (Qantas "flying" a 777).
const operatedRoutes = (index, airlineId) => (index.routesByAirline.get(String(airlineId)) || [])
  .filter((r) => r.stops === 0 && !r.codeshare);

/** Busiest airports in an airline's network (by number of route records touching them). */
export function listAirlineHubs(index, airlineId, top = 6) {
  const counts = new Map();
  for (const r of operatedRoutes(index, airlineId)) {
    counts.set(r.src, (counts.get(r.src) || 0) + 1);
    counts.set(r.dst, (counts.get(r.dst) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([code, routeCount]) => {
      const ap = airportPoint(index, code);
      return { iata: code, city: ap?.city || '', name: ap?.name || '', routeCount };
    });
}

/** Catalog aircraft types flown on the airline's nonstop routes touching `hub`, most routes first. */
export function suggestFleetTypes(index, airlineId, hub) {
  const counts = new Map();
  for (const r of operatedRoutes(index, airlineId)) {
    if (r.src !== hub && r.dst !== hub) continue;
    const seen = new Set();
    for (const code of r.equipment) {
      const typeId = catalogTypeForEquipment(code);
      if (typeId && !seen.has(typeId)) {
        seen.add(typeId);
        counts.set(typeId, (counts.get(typeId) || 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([typeId, routeCount]) => ({ typeId, name: AIRCRAFT_TYPES[typeId].name, routeCount }));
}

// ---------------------------------------------------------------------------------------------
// Profile generation
// ---------------------------------------------------------------------------------------------

const REG_PREFIX_BY_COUNTRY = {
  'United States': 'N', 'United Kingdom': 'G-', Germany: 'D-', France: 'F-', Japan: 'JA', Australia: 'VH-',
  Canada: 'C-', Singapore: '9V-', 'Hong Kong': 'B-H', China: 'B-', Taiwan: 'B-', 'South Korea': 'HL',
  Thailand: 'HS-', Malaysia: '9M-', Indonesia: 'PK-', Philippines: 'RP-C', India: 'VT-',
  'United Arab Emirates': 'A6-', Qatar: 'A7-', Turkey: 'TC-', Netherlands: 'PH-', Spain: 'EC-', Italy: 'I-',
  Switzerland: 'HB-', Ireland: 'EI-', Brazil: 'PR-', Mexico: 'XA-', 'New Zealand': 'ZK-', Vietnam: 'VN-A',
  'Saudi Arabia': 'HZ-', Ethiopia: 'ET-', Kenya: '5Y-', 'South Africa': 'ZS-', Norway: 'LN-', Sweden: 'SE-',
  Denmark: 'OY-', Finland: 'OH-', Austria: 'OE-', Belgium: 'OO-', Portugal: 'CS-', Poland: 'SP-', Russia: 'RA-'
};

const EASA_COUNTRIES = new Set([
  'Austria', 'Belgium', 'Bulgaria', 'Croatia', 'Cyprus', 'Czech Republic', 'Denmark', 'Estonia', 'Finland',
  'France', 'Germany', 'Greece', 'Hungary', 'Iceland', 'Ireland', 'Italy', 'Latvia', 'Lithuania', 'Luxembourg',
  'Malta', 'Netherlands', 'Norway', 'Poland', 'Portugal', 'Romania', 'Slovakia', 'Slovenia', 'Spain', 'Sweden',
  'Switzerland', 'United Kingdom'
]);

const DEP_BANKS = ['06:30', '07:45', '09:10', '10:40', '12:15', '14:05', '16:30', '18:20', '19:50'];
const SELCAL_LETTERS = 'ABCDEFGHJKLMPQRS'.split('');

function slugify(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function hhmmFromMinutes(total) {
  const w = ((Math.round(total) % 1440) + 1440) % 1440;
  return `${String(Math.floor(w / 60)).padStart(2, '0')}:${String(w % 60).padStart(2, '0')}`;
}

function roundTo(value, step) {
  return Math.round(value / step) * step;
}

function pickFtl(country) {
  if (country === 'United States') return 'FAR117';
  if (country === 'Hong Kong' || country === 'Hong Kong SAR') return 'CAD371';
  if (EASA_COUNTRIES.has(country)) return 'EASA';
  return 'EASA';
}

function buildAirportRecord(index, ap, { isHub, nearestAltn }) {
  return {
    iata: ap.iata,
    icao: ap.icao,
    name: ap.name,
    city: ap.city || ap.name,
    country: ap.country,
    region: isHub ? 'HUB' : ap.country,
    lat: Number(ap.lat.toFixed(4)),
    lon: Number(ap.lon.toFixed(4)),
    utcOffset: Number.isFinite(ap.tz) ? ap.tz : 0,
    ...(ap.dst && ap.dst !== 'N' && ap.dst !== 'U' ? { dst: ap.dst } : {}),
    altn: nearestAltn || ap.icao,
    gates: isHub ? ['A1', 'A3', 'A5', 'B2', 'B4', 'B6', 'C1', 'C3'] : ['1', '2', '3', '4'],
    taxiOut: isHub ? 15 : 10,
    taxiIn: isHub ? 9 : 6,
    metricAirspace: ap.country === 'China',
    avgBagKgOutbound: 17,
    avgBagKgInbound: 18,
    hotelArea: `${ap.city || ap.name} Crew Hotel`
  };
}

function nearestAlternate(index, ap) {
  let best = null;
  let bestDist = Infinity;
  for (const other of index.airports) {
    if (other.id === ap.id || !other.icao || other.icao.length !== 4 || other.type === 'heliport') continue;
    if (Math.abs(other.lat - ap.lat) > 3 || Math.abs(other.lon - ap.lon) > 4) continue;
    const { distanceNm } = calcDistanceAndBearing(ap, other);
    if (distanceNm < 20 || distanceNm >= bestDist) continue;
    bestDist = distanceNm;
    best = other;
  }
  return best?.icao || '';
}

// Generated registrations stay unique up to 26 × 26 tails; real ones supplied by the user share the cap.
export const MAX_FLEET_SIZE = 676;

/** Split a pasted list of real registrations (commas, spaces or new lines). Throws on anything else. */
export function parseRegistrations(input) {
  const tokens = (Array.isArray(input) ? input : String(input || '').split(/[\s,;]+/))
    .map((t) => String(t).trim().toUpperCase())
    .filter(Boolean);
  const bad = tokens.filter((t) => !/^(?=.{3,8}$)[A-Z0-9]+(-[A-Z0-9]+)?$/.test(t) || !/[A-Z]/.test(t));
  if (bad.length > 0) throw new Error(`Not a registration: ${bad.slice(0, 5).join(', ')}`);
  return [...new Set(tokens)];
}

function buildFleet(type, { airlineIata, fleetSize, regPrefix, country, registrations = [] }) {
  const prefix = regPrefix ?? REG_PREFIX_BY_COUNTRY[country] ?? `${airlineIata}-`;
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const usedSelcal = new Set();
  const aircraft = [];
  for (let i = 0; i < fleetSize; i += 1) {
    const l1 = letters[Math.floor(i / 26) % 26];
    const l2 = letters[i % 26];
    const l3 = letters[(i * 7 + 3) % 26];
    const reg = registrations[i] || (prefix === 'N' ? `N${210 + i * 3}${l2}${l3}` : `${prefix}${l1}${l2}${l3}`);
    let selcal;
    for (let tries = 0; ; tries += 1) {
      const h = hashString(`${airlineIata}|${reg}|${tries}`);
      const picks = [];
      let n = h;
      while (picks.length < 4) {
        const letter = SELCAL_LETTERS[n % SELCAL_LETTERS.length];
        if (!picks.includes(letter)) picks.push(letter);
        n = Math.floor(n / SELCAL_LETTERS.length) + picks.length * 7 + 1;
      }
      selcal = picks.sort().join('');
      if (!usedSelcal.has(selcal)) break;
    }
    usedSelcal.add(selcal);
    aircraft.push({
      reg,
      fin: reg.replace(/[^A-Z0-9]/g, '').slice(-3),
      selcal,
      variant: type.variant.code,
      homeBase: '',
      deliveredYear: 2012 + (i % 12),
      initialHours: 3000 + ((hashString(reg) % 9000))
    });
  }
  const { variant, iataCodes, aliases, ...fleetCore } = type;
  return {
    ...fleetCore,
    active: true,
    unlockRank: 'SO',
    unlockHours: 0,
    simbriefDefaultType: type.code,
    variants: { [variant.code]: { ...variant, seats: variant.businessSeats + variant.economySeats } },
    aircraft
  };
}

/**
 * Build a raw (JSON-serializable) airline profile from an airline's real route network.
 *
 * Options: airlineId (OpenFlights ID, required), hub (IATA, required), fleetTypeId (catalog id; defaults to the
 * most common type on the hub's routes), fleetSize, maxDestinations, maxBlockMin, regPrefix, currency, id, name,
 * ftl, includeUnknownEquipment.
 */
export function generateProfileFromOpenFlights(index, options = {}) {
  const airline = index.airlineById.get(String(options.airlineId));
  if (!airline) throw new Error('Unknown airline. Search for an airline and select one first.');
  const hubCode = String(options.hub || '').toUpperCase();
  const hubAp = index.airportByIata.get(hubCode);
  if (!hubAp || !hubAp.icao) throw new Error(`Hub ${hubCode || '(none)'} was not found in the airport database.`);

  const airlineRoutes = operatedRoutes(index, airline.id);
  const suggestions = suggestFleetTypes(index, airline.id, hubCode);
  const fleetTypeId = options.fleetTypeId || suggestions[0]?.typeId;
  const type = getAircraftType(fleetTypeId);
  if (!type) {
    throw new Error(`No supported aircraft type found on ${airline.name} routes from ${hubCode}. Pick a fleet type manually.`);
  }

  const includeUnknown = options.includeUnknownEquipment !== false;
  const maxBlockMin = options.maxBlockMin || 570;
  const maxDestinations = Math.max(1, Math.min(120, options.maxDestinations || 40));
  const registrations = parseRegistrations(options.registrations).slice(0, MAX_FLEET_SIZE);
  const fleetSize = registrations.length || Math.max(1, Math.min(MAX_FLEET_SIZE, Math.round(options.fleetSize) || 12));
  const speedKt = type.cruiseMach * 573 * 0.97;
  const airlineIata = airline.iata || (airline.icao || 'XX').slice(0, 2);
  const airlineIcao = airline.icao || `${airlineIata}X`.padEnd(3, 'X').slice(0, 3);

  // Destinations served nonstop to/from the hub that the chosen type can fly
  const matchedDest = new Map();
  for (const r of airlineRoutes) {
    if (r.src !== hubCode && r.dst !== hubCode) continue;
    const other = r.src === hubCode ? r.dst : r.src;
    const typeIds = r.equipment.map(catalogTypeForEquipment).filter(Boolean);
    const compatible = typeIds.includes(type.code) || (r.equipment.length === 0 && includeUnknown);
    if (!compatible) continue;
    matchedDest.set(other, (matchedDest.get(other) || 0) + 1);
  }

  // A type the data never shows at this hub (new since 2017) gets the airline's own destinations;
  // the range and runway checks below still apply.
  if (matchedDest.size === 0 && options.anyTypeRoutes) {
    for (const r of airlineRoutes) {
      if (r.src !== hubCode && r.dst !== hubCode) continue;
      const other = r.src === hubCode ? r.dst : r.src;
      matchedDest.set(other, (matchedDest.get(other) || 0) + 1);
    }
  }

  // Popularity proxy: total network routes touching each airport
  const popularity = new Map();
  for (const r of index.routes) {
    popularity.set(r.dst, (popularity.get(r.dst) || 0) + 1);
    popularity.set(r.src, (popularity.get(r.src) || 0) + 1);
  }

  const candidates = [];
  for (const code of matchedDest.keys()) {
    const ap = index.airportByIata.get(code);
    if (!ap || !ap.icao || ap.icao.length !== 4 || ap.iata === hubCode) continue;
    const { distanceNm } = calcDistanceAndBearing(hubAp, ap);
    if (distanceNm < 40 || distanceNm > type.rangeNm * 0.9) continue;
    const blockMin = roundTo(distanceNm / speedKt * 60 + 28, 5);
    if (blockMin > maxBlockMin) continue;
    candidates.push({ ap, distanceNm, blockMin, pop: popularity.get(code) || 0 });
  }
  if (candidates.length === 0) {
    throw new Error(`No ${type.name} routes from ${hubCode} within range. Try another fleet type or hub.`);
  }
  // Keep the most-connected destinations, then order by distance for stable numbering
  candidates.sort((a, b) => b.pop - a.pop);
  const chosen = candidates.slice(0, maxDestinations).sort((a, b) => a.distanceNm - b.distanceNm);
  const popThreshold = chosen[Math.floor(chosen.length * 0.25)]?.pop ?? Infinity;

  const hubRecord = buildAirportRecord(index, hubAp, { isHub: true, nearestAltn: nearestAlternate(index, hubAp) });
  const airports = { [hubCode]: hubRecord };
  const hubOffset = hubRecord.utcOffset;
  const numberOffset = (hashString(airlineIata) % 40) * 10;
  const currency = { code: 'USD', symbol: '$', perUsd: 1, ...(options.currency || {}) };
  const perUsd = Number(currency.perUsd) > 0 ? Number(currency.perUsd) : 1;

  const rotations = [];
  const countries = new Set();
  chosen.forEach((c, i) => {
    airports[c.ap.iata] = buildAirportRecord(index, c.ap, { isHub: false, nearestAltn: nearestAlternate(index, c.ap) });
    countries.add(c.ap.country);

    const seedHash = hashString(`${airlineIata}|${c.ap.iata}`);
    const tzDiffMin = Math.round(((Number.isFinite(c.ap.tz) ? c.ap.tz : 0) - hubOffset) * 60);
    const blockIn = roundTo(c.blockMin + (tzDiffMin > 0 ? 5 : 0), 5);
    const turnMin = c.blockMin > 240 ? 75 : 55;
    // 45 min sign-on + out + turn + in must fit the tightest (night) daily FDP limit with some margin
    const turnFeasible = 45 + c.blockMin + turnMin + blockIn <= 640;
    const longHaul = !turnFeasible;
    let depHubLocal = DEP_BANKS[seedHash % DEP_BANKS.length];
    let layoverDepLocal;

    let patternType = 'turn';
    if (longHaul) patternType = 'layover';
    else if (c.blockMin >= 120) patternType = 'either';

    if (patternType !== 'turn') {
      // Pick a destination-local departure that keeps the hub-referenced sign-on in daytime and the rest >= 10h
      const arrivalDestMin = (parseInt(depHubLocal.slice(0, 2), 10) * 60 + parseInt(depHubLocal.slice(3), 10)) + c.blockMin + tzDiffMin;
      const candidatesLocal = ['08:30', '09:45', '11:00', '13:30', '15:00'];
      let pickedLocal = null;
      for (let k = 0; k < candidatesLocal.length; k += 1) {
        const cand = candidatesLocal[(seedHash + k) % candidatesLocal.length];
        const candMin = parseInt(cand.slice(0, 2), 10) * 60 + parseInt(cand.slice(3), 10);
        const hubDepMin = ((candMin - tzDiffMin) % 1440 + 1440) % 1440;
        const signOn = hubDepMin - 45;
        const restMin = ((candMin - (arrivalDestMin % 1440)) % 1440 + 1440) % 1440;
        if (signOn >= 330 && signOn <= 1140 && restMin >= 600) {
          pickedLocal = cand;
          break;
        }
      }
      if (pickedLocal) layoverDepLocal = pickedLocal;
      else if (patternType === 'either') patternType = 'turn';
      else layoverDepLocal = hhmmFromMinutes(arrivalDestMin + 12 * 60);
    }

    const yFareUsd = c.distanceNm < 800 ? 40 + c.distanceNm * 0.1 : 90 + c.distanceNm * 0.075;
    const jMultiplier = c.distanceNm < 1200 ? 3.1 : 3.8;
    const isPopular = c.pop >= popThreshold;
    const yFare = Math.max(10, roundTo(yFareUsd * perUsd, perUsd >= 50 ? 50 : 5));
    const jFare = Math.max(yFare + 10, roundTo(yFareUsd * jMultiplier * perUsd, perUsd >= 50 ? 100 : 10));

    rotations.push({
      id: `${c.ap.iata}-M1`,
      fleet: type.code,
      dest: c.ap.iata,
      outFlt: String(101 + numberOffset + i * 2),
      inFlt: String(102 + numberOffset + i * 2),
      depHubLocal,
      outBlockMin: c.blockMin,
      inBlockMin: blockIn,
      turnMin,
      patternType,
      ...(layoverDepLocal ? { layoverDepLocal } : {}),
      daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      marketType: isPopular ? 'trunk_business' : 'regional_mixed',
      refEconomyFare: yFare,
      refBusinessFare: jFare,
      baseYieldIndex: Number((0.94 + (seedHash % 17) / 100).toFixed(2)),
      cargoProfile: isPopular ? 'high' : c.distanceNm > 900 ? 'medium' : 'low',
      cargoCommodity: 'General Cargo & Mail'
    });
  });

  const fleet = buildFleet(type, { airlineIata, fleetSize, regPrefix: options.regPrefix, country: airline.country, registrations });
  for (const ac of fleet.aircraft) ac.homeBase = hubRecord.icao;

  const regionLabels = { HUB: `${hubRecord.city} Hub` };
  for (const country of countries) regionLabels[country] = country;

  const profileId = options.id || slugify(`${airline.name}-${hubCode}-${type.code}`);
  const raw = {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    id: profileId,
    name: options.name || `${airline.name} · ${type.name} from ${hubRecord.city}`,
    airline: { iata: airlineIata, icao: airlineIcao, name: airline.name, callsign: airline.callsign, country: airline.country },
    brand: {
      title: `${airline.name} // Flight Dispatch`,
      subtitle: `${hubRecord.icao} Crew Base · ${type.name} Line Operations`
    },
    hub: hubCode,
    currency,
    ftl: options.ftl || pickFtl(airline.country),
    staffIdPrefix: airlineIata,
    defaultPilot: { name: 'A. PILOT', staffId: `${airlineIata}10001` },
    regionLabels,
    defaultBids: { regions: [...countries], pinnedDestinations: [] },
    simbrief: { airline: airlineIcao, operatorName: airline.name.toUpperCase() },
    activeFleet: type.code,
    fleets: { [type.code]: fleet },
    airports,
    rotations,
    source: {
      type: 'openflights',
      airlineId: airline.id,
      generatedAt: new Date().toISOString(),
      note: 'Route network and equipment from OpenFlights; schedules, fares and tail numbers are synthetic.'
    }
  };

  // Fail early (with a precise message) if the generator ever produces something the engine cannot run
  createProfile(raw);
  return raw;
}
