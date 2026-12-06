/**
 * Cathay Pacific Pilot Career Progression, Logbook (PIREPs), Fleet State & Persistence
 */

import { FLEET_REGISTRY } from '../data/fleets.js';

export const STORAGE_KEY = 'cathay_crewlink_dispatch_v1';

export const RANKS = [
  { code: 'SO', title: 'Second Officer', minHours: 0, badge: '1 Stripe · Cruise / Regional', unlocks: ['A21N'] },
  { code: 'JFO', title: 'Junior First Officer', minHours: 15, badge: '2 Stripes · Line Regional', unlocks: ['A21N'] },
  { code: 'FO', title: 'First Officer', minHours: 40, badge: '2.5 Stripes · Senior Narrowbody', unlocks: ['A21N'] },
  { code: 'SFO', title: 'Senior First Officer', minHours: 85, badge: '3 Stripes · Widebody Ready', unlocks: ['A21N', 'A333'] },
  { code: 'CAPT', title: 'Captain', minHours: 150, badge: '4 Stripes · Fleet Command', unlocks: ['A21N', 'A333', 'A359', 'A35K'] },
  { code: 'STC', title: 'Senior Training Captain', minHours: 250, badge: '4 Stripes Gold · Fleet Examiner', unlocks: ['A21N', 'A333', 'A359', 'A35K', 'B77W'] }
];

export function getRankForHours(totalHours) {
  let current = RANKS[0];
  let next = RANKS[1] || null;
  for (let i = 0; i < RANKS.length; i += 1) {
    if (totalHours >= RANKS[i].minHours) {
      current = RANKS[i];
      next = RANKS[i + 1] || null;
    }
  }
  const progressPct = next
    ? Math.min(100, Math.round(((totalHours - current.minHours) / (next.minHours - current.minHours)) * 100))
    : 100;
  return { current, next, progressPct };
}

export function createInitialFleetState() {
  return FLEET_REGISTRY.A21N.aircraft.map((ac) => ({
    ...ac,
    currentStation: ac.homeBase,
    hours: ac.initialHours
  }));
}

export function createDefaultCareerState(defaultDateStr = '2026-12-06') {
  return {
    version: 1,
    pilot: {
      name: 'A. WONG',
      staffId: 'CX84210',
      simbriefUsername: '',
      simbriefPilotId: '',
      customSimbriefAirframeId: '',
      acarsBridgeUrl: '',
      airlabsApiKey: '',
      liveScheduleScope: 'a21n',
      autoFileAcarsPirep: true,
      useLegacyKti: false,
      homeBase: 'HKG'
    },
    simDateStr: defaultDateStr,
    careerStats: {
      totalBlockMin: 0,
      totalHours: 0,
      sectorsFlown: 0,
      paxCarried: 0,
      cargoKgCarried: 0,
      totalLoadFactorSum: 0,
      landingRateSum: 0,
      onTimeCount: 0
    },
    visitedAirports: [],
    completedLegIds: [],
    logbook: [],
    fleetState: createInitialFleetState(),
    rosterSeed: 1,
    rosterLengthDays: 7,
    bids: {
      regions: ['TW', 'JP_KR', 'SEA', 'CN'],
      pinnedDestinations: ['TPE', 'KIX'],
      dutyStyle: 'balanced',
      lengthPref: 'any',
      timeOfDay: 'any'
    }
  };
}

/**
 * Record a completed flight PIREP and update pilot rank, hours, visited stations, and tail state.
 */
export function recordCompletedFlight(state, pirep) {
  const actualBlockMin = Math.max(20, Number(pirep.actualBlockMin) || 90);
  const landingRateFpm = Number(pirep.landingRateFpm) || -145;
  const paxCount = Number(pirep.paxCount) || 0;
  const freightKg = Number(pirep.freightKg) || 0;
  const loadFactorPct = Number(pirep.loadFactorPct) || 0;

  const newTotalBlockMin = state.careerStats.totalBlockMin + actualBlockMin;
  const newTotalHours = Number((newTotalBlockMin / 60).toFixed(2));
  const newSectors = state.careerStats.sectorsFlown + 1;

  const visitedSet = new Set(state.visitedAirports);
  if (pirep.orig && pirep.orig !== 'HKG') visitedSet.add(pirep.orig);
  if (pirep.dest && pirep.dest !== 'HKG') visitedSet.add(pirep.dest);

  const completedSet = new Set(state.completedLegIds);
  if (pirep.legId) completedSet.add(pirep.legId);

  const updatedFleet = state.fleetState.map((ac) => {
    if (ac.reg !== pirep.aircraftReg) return ac;
    return {
      ...ac,
      currentStation: pirep.destIcao || ac.currentStation,
      hours: Number((ac.hours + actualBlockMin / 60).toFixed(1))
    };
  });

  const entry = {
    pirepId: `PIR-${Date.now()}-${newSectors}`,
    loggedAtIso: new Date().toISOString(),
    legId: pirep.legId || '',
    dateStr: pirep.dateStr,
    flightNumber: pirep.flightNumber,
    orig: pirep.orig,
    dest: pirep.dest,
    aircraftReg: pirep.aircraftReg,
    variantCode: pirep.variantCode,
    scheduledBlockMin: pirep.scheduledBlockMin || actualBlockMin,
    actualBlockMin,
    landingRateFpm,
    fuelRemainingKg: Number(pirep.fuelRemainingKg) || 2400,
    paxCount,
    freightKg,
    loadFactorPct,
    onTime: Boolean(pirep.onTime),
    remarks: (pirep.remarks || '').trim()
  };

  return {
    ...state,
    careerStats: {
      totalBlockMin: newTotalBlockMin,
      totalHours: newTotalHours,
      sectorsFlown: newSectors,
      paxCarried: state.careerStats.paxCarried + paxCount,
      cargoKgCarried: state.careerStats.cargoKgCarried + freightKg,
      totalLoadFactorSum: state.careerStats.totalLoadFactorSum + loadFactorPct,
      landingRateSum: state.careerStats.landingRateSum + landingRateFpm,
      onTimeCount: state.careerStats.onTimeCount + (entry.onTime ? 1 : 0)
    },
    visitedAirports: Array.from(visitedSet),
    completedLegIds: Array.from(completedSet),
    logbook: [entry, ...state.logbook],
    fleetState: updatedFleet
  };
}

export function exportCareerJson(state) {
  return JSON.stringify(state, null, 2);
}

export function importCareerJson(jsonStr) {
  const parsed = JSON.parse(jsonStr);
  if (!parsed || typeof parsed !== 'object' || !parsed.pilot || !parsed.careerStats || !Array.isArray(parsed.logbook)) {
    throw new Error('Invalid Cathay CrewLink backup JSON structure.');
  }
  const base = createDefaultCareerState(parsed.simDateStr || '2026-12-06');
  return {
    ...base,
    ...parsed,
    pilot: { ...base.pilot, ...parsed.pilot },
    careerStats: { ...base.careerStats, ...parsed.careerStats },
    bids: { ...base.bids, ...(parsed.bids || {}) },
    fleetState: Array.isArray(parsed.fleetState) && parsed.fleetState.length > 0
      ? parsed.fleetState
      : base.fleetState
  };
}

export function loadCareerState(defaultDateStr = '2026-12-06') {
  try {
    if (typeof localStorage === 'undefined') {
      return createDefaultCareerState(defaultDateStr);
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultCareerState(defaultDateStr);
    return importCareerJson(raw);
  } catch {
    return createDefaultCareerState(defaultDateStr);
  }
}

export function saveCareerState(state) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage quota errors in private browsing
  }
}
