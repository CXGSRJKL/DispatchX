/**
 * Live Real-World Schedule Ingestion & Pairing Engine (profile driven)
 * - Zero-config: Airport Authority Hong Kong (HKIA Open Data REST API) for profiles whose hub is HKG
 *   (profile.liveSchedule.hkia === true)
 * - Optional (API key): AirLabs Schedules API v9 for any hub/airline (supports a live aircraft-type filter)
 * - Projection & offline fallback: HKIA 7-day rolling day-of-week projection, then the profile's static timetable
 *
 * Every function that needs airports, rotations, airline or fleet data takes the airline `profile`.
 */

import { calcDistanceAndBearing } from './loadsheet.js';

const DEFAULT_STATIC_SOURCE = 'PROFILE_STATIC';

/** The profile's static timetable source tag (e.g. VERIFIED_NW26 for the built-in Cathay profile). */
export function getStaticScheduleSource(profile) {
  return profile?.rotations?.[0]?.scheduleSource || DEFAULT_STATIC_SOURCE;
}

/** Whether the zero-config HKIA open-data feed applies to this profile. */
export function profileSupportsHkia(profile) {
  return Boolean(profile?.liveSchedule?.hkia) && profile.hub === 'HKG';
}

const lookupCache = new WeakMap();

/** Real flight numbers the profile operates and the verified rotation keyed by outbound flight. */
function getProfileLookups(profile) {
  let cached = lookupCache.get(profile.rotations);
  if (cached) return cached;
  const code = profile.airline.iata;
  const verifiedByOutFlt = new Map();
  const knownFlights = new Set();
  for (const r of profile.rotations) {
    verifiedByOutFlt.set(`${code}${r.outFlt}`, r);
    knownFlights.add(`${code}${r.outFlt}`);
    knownFlights.add(`${code}${r.inFlt}`);
  }
  const fleet = profile.fleets[profile.activeFleet];
  const aircraftCodes = new Set([
    fleet.code,
    ...Object.keys(fleet.variants || {}),
    ...(fleet.aircraftIcaoAliases || [])
  ].map((c) => String(c).toUpperCase()));
  cached = { verifiedByOutFlt, knownFlights, aircraftCodes };
  lookupCache.set(profile.rotations, cached);
  return cached;
}

export const HKIA_API_BASE = 'https://www.hongkongairport.com/flightinfo-rest/rest/flights/past';
export const AIRLABS_SCHEDULES_URL = 'https://airlabs.co/api/v9/schedules';

/** Extract a 1-3 digit operating flight number for the airline; 4-digit codeshare numbers are rejected. */
export function normalizeFlightNumber(raw, airlineIata = 'CX') {
  if (!raw) return null;
  const code = String(airlineIata).toUpperCase();
  const cleaned = String(raw).trim().toUpperCase().replace(/\s+/g, '');
  if (!cleaned.startsWith(code)) return null;
  const m = cleaned.slice(code.length).match(/^(\d{1,3})$/);
  if (!m) return null;
  const num = m[1];
  return {
    full: `${code}${num}`,
    num
  };
}

export function normalizeCxFlightNumber(raw) {
  return normalizeFlightNumber(raw, 'CX');
}

export function addDaysToIsoDate(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function getIsoDow(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 ? 7 : dow; // 1=Mon..7=Sun
}

/** Today's calendar date at a fixed UTC offset (hours). */
export function getTodayDateStr(utcOffsetHours = 8, now = new Date()) {
  const dt = new Date(now.getTime() + utcOffsetHours * 3600 * 1000);
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function getTodayHkgDateStr(now = new Date()) {
  return getTodayDateStr(8, now);
}

/** Today's date at the profile's hub. */
export function getTodayHubDateStr(profile, now = new Date()) {
  return getTodayDateStr(profile?.airports?.[profile.hub]?.utcOffset ?? 0, now);
}

function hhmmToMin(hhmm) {
  const [hh, mm] = String(hhmm).split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  return hh * 60 + mm;
}

function minToHHMM(totalMin) {
  const wrapped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  const hh = Math.floor(wrapped / 60);
  const mm = wrapped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function estimateBlockMinFromAirports(profile, destIata) {
  const hub = profile.airports[profile.hub];
  const dest = profile.airports[destIata];
  if (!hub || !dest) return 150;
  const { distanceNm } = calcDistanceAndBearing(hub, dest);
  return Math.max(60, Math.min(360, Math.round(distanceNm / 7.1) + 32));
}

// Reference economy fare per region in HKD; converted into the profile's currency below.
const BASE_ECON_HKD_BY_REGION = { TW: 2050, JP_KR: 3650, SEA: 2650, CN: 1950 };
const HKD_PER_USD = 7.8;

function deriveDefaultEconomics(profile, destAirport, outBlockMin) {
  const region = destAirport?.region || 'CN';
  const hkd = (BASE_ECON_HKD_BY_REGION[region] || 2200) + Math.max(0, outBlockMin - 110) * 6;
  const perUsd = profile.currency?.perUsd || 1;
  const refEcon = Math.max(10, Math.round(((hkd / HKD_PER_USD) * perUsd) / 10) * 10);
  return {
    marketType: region === 'TW' ? 'trunk_business' : region === 'JP_KR' ? 'leisure_resort' : 'regional_mixed',
    refEconomyFare: refEcon,
    refBusinessFare: Math.round(refEcon * 3.1),
    baseYieldIndex: region === 'JP_KR' ? 1.06 : 1.0,
    cargoProfile: outBlockMin >= 150 ? 'high' : 'medium',
    cargoCommodity: `${destAirport?.city || 'Regional'} Belly Freight & Mail`
  };
}

/**
 * Parse Airport Authority Hong Kong (HKIA Open Data REST JSON) day payload.
 * Handles both top-level array `[ { date, arrival, cargo, list } ]` and single object.
 * Excludes cargo flights and 4-digit codeshares; extracts mainline operating 3-digit CX flights.
 */
export function parseHkiaDayPayload(payload, { arrival = false, dateStr = '', airlineIata = 'CX', airlineIcao = 'CPA', hub = 'HKG' } = {}) {
  const blocks = Array.isArray(payload) ? payload : (payload && typeof payload === 'object' ? [payload] : []);
  const records = [];
  const seen = new Set();

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.cargo === true) continue;
    if (block.arrival !== undefined && Boolean(block.arrival) !== Boolean(arrival)) continue;

    const blockDate = String(block.date || dateStr || '').slice(0, 10);
    const list = Array.isArray(block.list) ? block.list : [];

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const flights = Array.isArray(item.flight) ? item.flight : [];
      let matchedFlt = null;
      for (const fltObj of flights) {
        if (!fltObj) continue;
        const airline = fltObj.airline ? String(fltObj.airline).trim().toUpperCase() : '';
        if (airline && airline !== airlineIcao && airline !== airlineIata) continue;
        const norm = normalizeFlightNumber(fltObj.no, airlineIata);
        if (norm) {
          matchedFlt = norm;
          break;
        }
      }
      if (!matchedFlt) continue;

      const stationArr = arrival ? item.origin : item.destination;
      const stationRaw = Array.isArray(stationArr) ? stationArr[0] : stationArr;
      const station = String(stationRaw || '').trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(station) || station === hub) continue;

      const timeStr = String(item.time || '').trim();
      if (!/^\d{2}:\d{2}$/.test(timeStr)) continue;

      const status = String(item.status || '').trim();
      const dedupeKey = `${blockDate}|${matchedFlt.full}|${station}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      records.push({
        dateStr: blockDate,
        flightFull: matchedFlt.full,
        flightNum: matchedFlt.num,
        station,
        timeHkgLocal: timeStr,
        arrival: Boolean(arrival),
        status: status || 'Scheduled',
        isCancelled: /cancel/i.test(status),
        gate: String(item.gate || '').trim(),
        stand: String(item.stand || '').trim(),
        terminal: String(item.terminal || 'T1').trim(),
        aisle: String(item.aisle || '').trim(),
        aircraftIcao: '',
        durationMin: null,
        provider: 'HKIA_LIVE'
      });
    }
  }

  return records;
}

/**
 * Parse AirLabs `/api/v9/schedules` JSON response.
 * Filters out codeshares and non-CX operating carriers, preserving `aircraft_icao` when supplied.
 */
export function parseAirLabsSchedules(payload, { direction = 'dep', airlineIata = 'CX', hub = 'HKG' } = {}) {
  const rows = Array.isArray(payload?.response) ? payload.response : [];
  const isArr = direction === 'arr';
  const records = [];
  const seen = new Set();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.cs_airline_iata || row.cs_flight_iata) continue;
    const carrier = row.airline_iata ? String(row.airline_iata).trim().toUpperCase() : '';
    if (carrier && carrier !== airlineIata) continue;

    const norm = normalizeFlightNumber(row.flight_iata, airlineIata);
    if (!norm) continue;

    const station = String((isArr ? row.dep_iata : row.arr_iata) || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(station) || station === hub) continue;

    const rawTime = String((isArr ? row.arr_time : row.dep_time) || '').trim();
    const tm = rawTime.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/);
    if (!tm) continue;

    const dateStr = tm[1];
    const timeHkgLocal = tm[2];
    const status = String(row.status || 'scheduled').trim();
    const dedupeKey = `${dateStr}|${norm.full}|${station}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    records.push({
      dateStr,
      flightFull: norm.full,
      flightNum: norm.num,
      station,
      timeHkgLocal,
      arrival: isArr,
      status,
      isCancelled: /cancel/i.test(status),
      gate: String((isArr ? row.arr_gate : row.dep_gate) || row.gate || '').trim(),
      stand: String(row.stand || '').trim(),
      terminal: String((isArr ? row.arr_terminal : row.dep_terminal) || 'T1').trim(),
      aisle: '',
      aircraftIcao: String(row.aircraft_icao || '').trim().toUpperCase(),
      durationMin: Number(row.duration) > 0 ? Math.round(Number(row.duration)) : null,
      provider: 'AIRLABS_LIVE'
    });
  }

  return records;
}

/**
 * Pair real HKG departures with same-day or next-day HKG returns into Roster-ready rotations.
 * Never fabricates flight numbers: only emits real paired rotations or verified static partners.
 */
export function pairLiveFlightsToRotations({
  profile,
  dateStr,
  departures = [],
  arrivalsToday = [],
  arrivalsTomorrow = [],
  scope = 'a21n',
  sourceTag = 'HKIA_LIVE',
  observedDateStr = null
}) {
  const airports = profile.airports;
  const hub = profile.hub;
  const hubOffset = airports[hub]?.utcOffset ?? 0;
  const { verifiedByOutFlt, knownFlights, aircraftCodes } = getProfileLookups(profile);
  const fleetCode = profile.activeFleet;
  const nextDateStr = addDaysToIsoDate(dateStr, 1);
  const allArrivals = [
    ...arrivalsToday.map((arr, idx) => ({
      arr,
      dayOffset: 0,
      absMin: hhmmToMin(arr.timeHkgLocal),
      key: `0|${arr.dateStr || dateStr}|${arr.flightFull}|${arr.station}|${arr.timeHkgLocal}|${idx}`
    })),
    ...arrivalsTomorrow.map((arr, idx) => ({
      arr,
      dayOffset: 1,
      absMin: 1440 + hhmmToMin(arr.timeHkgLocal),
      key: `1|${arr.dateStr || nextDateStr}|${arr.flightFull}|${arr.station}|${arr.timeHkgLocal}|${idx}`
    }))
  ].filter((a) => a.absMin !== null && airports[a.arr.station]);

  const usedArrivalKeys = new Set();
  const rotations = [];
  const isoDow = getIsoDow(dateStr);

  const sortedDeps = [...departures]
    .filter((d) => d && airports[d.station] && d.station !== hub && hhmmToMin(d.timeHkgLocal) !== null)
    .sort((a, b) => hhmmToMin(a.timeHkgLocal) - hhmmToMin(b.timeHkgLocal));

  for (const dep of sortedDeps) {
    const verifiedRot = verifiedByOutFlt.get(dep.flightFull) || null;
    const isVerifiedDestMatch = verifiedRot && verifiedRot.dest === dep.station;

    if (scope === 'a21n') {
      if (dep.aircraftIcao) {
        if (!aircraftCodes.has(dep.aircraftIcao)) continue;
      } else if (!knownFlights.has(dep.flightFull)) {
        continue;
      }
    }

    const depHkgMin = hhmmToMin(dep.timeHkgLocal);
    const destAirport = airports[dep.station];
    const estBlock = estimateBlockMinFromAirports(profile, dep.station);
    const outBlockMin = dep.durationMin || (isVerifiedDestMatch ? verifiedRot.outBlockMin : estBlock);
    const baseInBlock = isVerifiedDestMatch ? verifiedRot.inBlockMin : Math.min(360, estBlock + 10);

    let matchedArr = null;

    // Priority 1: Exact verified return partner
    if (isVerifiedDestMatch) {
      const candidates = allArrivals
        .filter((a) => !usedArrivalKeys.has(a.key) && a.arr.station === dep.station && a.arr.flightNum === verifiedRot.inFlt)
        .filter((a) => a.absMin >= depHkgMin + Math.max(80, outBlockMin + baseInBlock - 40));

      if (verifiedRot.patternType === 'layover') {
        matchedArr = candidates.find((a) => a.dayOffset === 1 && (a.absMin - depHkgMin) >= outBlockMin + baseInBlock + 240)
          || candidates[0]
          || null;
      } else {
        candidates.sort((a, b) => a.absMin - b.absMin);
        matchedArr = candidates[0] || null;
      }
    }

    // Priority 2: Best unmatched real arrival from same station in turn or overnight window
    if (!matchedArr) {
      const minTurnAbs = depHkgMin + Math.max(80, outBlockMin + baseInBlock - 15);
      const maxTurnAbs = depHkgMin + outBlockMin + baseInBlock + 240;
      const minLayoverAbs = depHkgMin + outBlockMin + baseInBlock + 420;
      const maxLayoverAbs = depHkgMin + outBlockMin + baseInBlock + 1200;

      const turnCands = allArrivals
        .filter((a) => !usedArrivalKeys.has(a.key) && a.arr.station === dep.station)
        .filter((a) => a.absMin >= minTurnAbs && a.absMin <= maxTurnAbs)
        .sort((a, b) => a.absMin - b.absMin);

      if (turnCands.length > 0) {
        matchedArr = turnCands[0];
      } else {
        const layoverCands = allArrivals
          .filter((a) => !usedArrivalKeys.has(a.key) && a.arr.station === dep.station && a.dayOffset === 1)
          .filter((a) => a.absMin >= minLayoverAbs && a.absMin <= maxLayoverAbs)
          .sort((a, b) => a.absMin - b.absMin);
        matchedArr = layoverCands[0] || null;
      }
    }

    // Do not emit unverified synthetic return flight numbers when no live return OR verified partner exists
    if (!matchedArr && !isVerifiedDestMatch) {
      continue;
    }

    let inFlt;
    let inBlockMin = baseInBlock;
    let patternType = isVerifiedDestMatch ? verifiedRot.patternType : 'turn';
    let turnMin = isVerifiedDestMatch ? verifiedRot.turnMin : 65;
    let layoverDepLocal = isVerifiedDestMatch ? verifiedRot.layoverDepLocal : undefined;
    let inLiveStatus = '';
    let inStand = '';

    if (matchedArr) {
      usedArrivalKeys.add(matchedArr.key);
      inFlt = matchedArr.arr.flightNum;
      inBlockMin = matchedArr.arr.durationMin || baseInBlock;
      inLiveStatus = matchedArr.arr.status || '';
      inStand = matchedArr.arr.stand || '';

      const delta = matchedArr.absMin - depHkgMin;
      if (delta <= outBlockMin + inBlockMin + 260) {
        patternType = isVerifiedDestMatch && verifiedRot.patternType === 'either' ? 'either' : 'turn';
        const rawTurn = delta - outBlockMin - inBlockMin;
        if (rawTurn >= 30 && rawTurn <= 200) {
          turnMin = Math.max(50, Math.min(180, Math.round(rawTurn)));
        } else {
          turnMin = isVerifiedDestMatch ? verifiedRot.turnMin : 65;
        }
        if (patternType === 'either' && !layoverDepLocal) {
          layoverDepLocal = '09:30';
        }
      } else {
        patternType = 'layover';
        turnMin = isVerifiedDestMatch ? verifiedRot.turnMin : 70;
        const arrMin = hhmmToMin(matchedArr.arr.timeHkgLocal);
        const tzShift = (destAirport.utcOffset - hubOffset) * 60;
        layoverDepLocal = minToHHMM(arrMin - inBlockMin + tzShift);
      }
    } else {
      // Priority 3: verified static partner while preserving live departure time, gate, and status
      inFlt = verifiedRot.inFlt;
    }

    const econ = isVerifiedDestMatch ? verifiedRot : deriveDefaultEconomics(profile, destAirport, outBlockMin);
    const id = isVerifiedDestMatch
      ? verifiedRot.id
      : `LIVE-${dep.flightFull}-${dep.station}`;

    const rotObj = {
      id,
      fleet: fleetCode,
      dest: dep.station,
      outFlt: dep.flightNum,
      inFlt,
      depHubLocal: dep.timeHkgLocal,
      outBlockMin,
      inBlockMin,
      turnMin,
      patternType,
      ...(layoverDepLocal ? { layoverDepLocal } : {}),
      daysOfWeek: isVerifiedDestMatch ? verifiedRot.daysOfWeek : [isoDow],
      ...(isVerifiedDestMatch && verifiedRot.preferVariant ? { preferVariant: verifiedRot.preferVariant } : {}),
      marketType: econ.marketType,
      refEconomyFare: econ.refEconomyFare,
      refBusinessFare: econ.refBusinessFare,
      baseYieldIndex: econ.baseYieldIndex,
      cargoProfile: econ.cargoProfile,
      cargoCommodity: econ.cargoCommodity,
      liveDateStr: dateStr,
      observedDateStr: observedDateStr || (sourceTag === 'HKIA_ROLLING_DOW' ? dep.dateStr : null),
      scheduleSource: sourceTag,
      outGate: dep.gate || '',
      inStand,
      liveStatus: dep.status || 'Scheduled',
      inLiveStatus,
      isCancelled: Boolean(dep.isCancelled || matchedArr?.arr?.isCancelled),
      aircraftIcao: dep.aircraftIcao || (isVerifiedDestMatch ? fleetCode : '')
    };

    rotations.push(rotObj);
  }

  return rotations;
}

/**
 * Fetch and orchestrate real upcoming schedules over [startDateStr .. startDateStr + days - 1].
 * Supports AirLabs (when API key supplied), HKIA Open Data REST API (zero-config),
 * HKIA 7-day rolling Day-of-Week projection for future dates beyond HKIA's horizon,
 * and automatic offline fallback to verified static CX A321neo NW26 schedules.
 */
export async function fetchUpcomingSchedules({
  profile,
  startDateStr,
  days = 7,
  scope = 'a21n',
  airlabsApiKey = '',
  todayDateStr = null,
  fetcher = globalThis.fetch
} = {}) {
  if (!profile) throw new Error('fetchUpcomingSchedules requires an airline profile.');
  const safeDays = Math.max(1, Math.min(14, Number(days) || 7));
  const anchorToday = todayDateStr || getTodayHubDateStr(profile);
  const airlineIata = profile.airline.iata;
  const airlineIcao = profile.airline.icao;
  const hub = profile.hub;
  const staticSource = getStaticScheduleSource(profile);
  const useHkia = profileSupportsHkia(profile);
  const baseStart = /^\d{4}-\d{2}-\d{2}$/.test(startDateStr || '') ? startDateStr : anchorToday;
  const normalizedScope = scope === 'all_cx' ? 'all_cx' : 'a21n';

  const targetDates = [];
  for (let i = 0; i < safeDays; i += 1) {
    targetDates.push(addDaysToIsoDate(baseStart, i));
  }

  const byDate = {};
  const warnings = [];
  const sourceByDate = {};
  const hkiaCache = new Map();
  let consecutiveNetworkErrors = 0;

  async function fetchJsonSafe(url, label) {
    if (typeof fetcher !== 'function') {
      throw new Error('Fetch implementation unavailable');
    }
    const resp = await fetcher(url, {
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(9000) : undefined
    });
    if (!resp || !resp.ok) {
      throw new Error(`${label} HTTP ${resp?.status ?? 'error'}`);
    }
    return resp.json();
  }

  async function getHkiaDay(date, arrival) {
    const cacheKey = `${date}|${arrival ? '1' : '0'}`;
    if (hkiaCache.has(cacheKey)) {
      return hkiaCache.get(cacheKey);
    }
    if (consecutiveNetworkErrors >= 3) {
      return { ok: false, records: [] };
    }
    const url = `${HKIA_API_BASE}?date=${date}&arrival=${arrival ? 'true' : 'false'}&cargo=false&lang=en`;
    try {
      const json = await fetchJsonSafe(url, `HKIA ${date}`);
      consecutiveNetworkErrors = 0;
      const records = parseHkiaDayPayload(json, { arrival, dateStr: date, airlineIata, airlineIcao, hub });
      const res = { ok: true, records };
      hkiaCache.set(cacheKey, res);
      return res;
    } catch (err) {
      consecutiveNetworkErrors += 1;
      warnings.push(`HKIA ${date} (${arrival ? 'arr' : 'dep'}): ${err.message}`);
      const res = { ok: false, records: [] };
      hkiaCache.set(cacheKey, res);
      return res;
    }
  }

  // Step A: Optional AirLabs Schedules API v9
  const trimmedKey = String(airlabsApiKey || '').trim();
  if (trimmedKey) {
    try {
      const depUrl = `${AIRLABS_SCHEDULES_URL}?dep_iata=${hub}&airline_iata=${airlineIata}&api_key=${encodeURIComponent(trimmedKey)}`;
      const arrUrl = `${AIRLABS_SCHEDULES_URL}?arr_iata=${hub}&airline_iata=${airlineIata}&api_key=${encodeURIComponent(trimmedKey)}`;
      const [depPayload, arrPayload] = await Promise.all([
        fetchJsonSafe(depUrl, 'AirLabs dep'),
        fetchJsonSafe(arrUrl, 'AirLabs arr')
      ]);

      if (depPayload?.error) {
        throw new Error(depPayload.error.message || 'AirLabs API error');
      }

      const deps = parseAirLabsSchedules(depPayload, { direction: 'dep', airlineIata, hub });
      const arrs = parseAirLabsSchedules(arrPayload, { direction: 'arr', airlineIata, hub });

      const depsByDate = new Map();
      const arrsByDate = new Map();
      for (const d of deps) {
        if (!depsByDate.has(d.dateStr)) depsByDate.set(d.dateStr, []);
        depsByDate.get(d.dateStr).push(d);
      }
      for (const a of arrs) {
        if (!arrsByDate.has(a.dateStr)) arrsByDate.set(a.dateStr, []);
        arrsByDate.get(a.dateStr).push(a);
      }

      for (const dStr of targetDates) {
        const dayDeps = depsByDate.get(dStr) || [];
        if (dayDeps.length === 0) continue;
        const nextStr = addDaysToIsoDate(dStr, 1);
        const paired = pairLiveFlightsToRotations({
          profile,
          dateStr: dStr,
          departures: dayDeps,
          arrivalsToday: arrsByDate.get(dStr) || [],
          arrivalsTomorrow: arrsByDate.get(nextStr) || [],
          scope: normalizedScope,
          sourceTag: 'AIRLABS_LIVE'
        });
        if (paired.length > 0) {
          byDate[dStr] = paired;
          sourceByDate[dStr] = 'AIRLABS_LIVE';
        }
      }
    } catch (err) {
      warnings.push(`AirLabs unavailable (${err.message}); falling back to HKIA Open Data.`);
    }
  }

  // Step B: Official HKIA Open Data API for remaining dates
  const uncoveredAfterAirLabs = targetDates.filter((d) => !byDate[d]);
  if (useHkia && uncoveredAfterAirLabs.length > 0 && typeof fetcher === 'function') {
    for (const dStr of uncoveredAfterAirLabs) {
      const nextStr = addDaysToIsoDate(dStr, 1);
      const depRes = await getHkiaDay(dStr, false);
      if (depRes.records.length === 0) continue;

      const arrTodayRes = await getHkiaDay(dStr, true);
      const arrTmrRes = await getHkiaDay(nextStr, true);

      const paired = pairLiveFlightsToRotations({
        profile,
        dateStr: dStr,
        departures: depRes.records,
        arrivalsToday: arrTodayRes.records,
        arrivalsTomorrow: arrTmrRes.records,
        scope: normalizedScope,
        sourceTag: 'HKIA_LIVE'
      });

      if (paired.length > 0) {
        byDate[dStr] = paired;
        sourceByDate[dStr] = 'HKIA_LIVE';
      }
    }

    // Project any remaining future dates using recent 7-day real HKIA Day-of-Week pattern
    const stillUncovered = targetDates.filter((d) => !byDate[d]);
    if (stillUncovered.length > 0 && consecutiveNetworkErrors < 3) {
      const dowMap = new Map();
      for (let back = 0; back <= 7 && dowMap.size < 7; back += 1) {
        const obsDate = addDaysToIsoDate(anchorToday, -back);
        const obsDow = getIsoDow(obsDate);
        if (dowMap.has(obsDow)) continue;

        const depRes = await getHkiaDay(obsDate, false);
        if (depRes.records.length === 0) {
          if (consecutiveNetworkErrors >= 3) break;
          continue;
        }
        const obsNext = addDaysToIsoDate(obsDate, 1);
        const arrTodayRes = await getHkiaDay(obsDate, true);
        const arrTmrRes = await getHkiaDay(obsNext, true);
        dowMap.set(obsDow, {
          observedDateStr: obsDate,
          departures: depRes.records,
          arrivalsToday: arrTodayRes.records,
          arrivalsTomorrow: arrTmrRes.records
        });
      }

      for (const dStr of stillUncovered) {
        const targetDow = getIsoDow(dStr);
        const obs = dowMap.get(targetDow);
        if (!obs) continue;
        const paired = pairLiveFlightsToRotations({
          profile,
          dateStr: dStr,
          departures: obs.departures,
          arrivalsToday: obs.arrivalsToday,
          arrivalsTomorrow: obs.arrivalsTomorrow,
          scope: normalizedScope,
          sourceTag: 'HKIA_ROLLING_DOW',
          observedDateStr: obs.observedDateStr
        });
        if (paired.length > 0) {
          byDate[dStr] = paired;
          sourceByDate[dStr] = 'HKIA_ROLLING_DOW';
        }
      }
    }
  }

  // Step C: the profile's static timetable for any uncovered dates
  for (const dStr of targetDates) {
    if (byDate[dStr] && byDate[dStr].length > 0) continue;
    const dow = getIsoDow(dStr);
    byDate[dStr] = profile.rotations
      .filter((r) => r.daysOfWeek.includes(dow))
      .map((r) => ({
        ...r,
        liveDateStr: dStr,
        scheduleSource: r.scheduleSource || staticSource
      }));
    sourceByDate[dStr] = staticSource;
  }

  let liveDateCount = 0;
  let rollingDateCount = 0;
  let staticDateCount = 0;
  let hasAirlabs = false;
  let totalRotations = 0;

  for (const dStr of targetDates) {
    const src = sourceByDate[dStr];
    totalRotations += (byDate[dStr] || []).length;
    if (src === 'AIRLABS_LIVE') {
      liveDateCount += 1;
      hasAirlabs = true;
    } else if (src === 'HKIA_LIVE') {
      liveDateCount += 1;
    } else if (src === 'HKIA_ROLLING_DOW') {
      rollingDateCount += 1;
    } else {
      staticDateCount += 1;
    }
  }

  let provider = staticSource;
  if (hasAirlabs) provider = 'AIRLABS_LIVE';
  else if (liveDateCount > 0) provider = 'HKIA_LIVE';
  else if (rollingDateCount > 0) provider = 'HKIA_ROLLING_DOW';

  return {
    ok: true,
    profileId: profile.id,
    provider,
    scope: normalizedScope,
    startDateStr: baseStart,
    days: safeDays,
    fetchedAtIso: new Date().toISOString(),
    liveDateCount,
    rollingDateCount,
    staticDateCount,
    totalRotations,
    warnings: [...new Set(warnings)],
    byDate
  };
}
