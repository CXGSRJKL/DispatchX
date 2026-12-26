/**
 * Pilot Career Progression, Logbook (PIREPs) and Fleet State for one airline profile.
 * (Multi-profile persistence and the shared/per-profile career modes live in career-store.js.)
 */

import { getActiveFleet, buildDefaultRanks } from './profile.js';
import { rollPostFlightDefects, spawnDefect, withMaintenance, scheduleInspection, DEFAULT_DEFECT_FREQUENCY } from './maintenance.js';
import { fdmInspections } from './flight-data-events.js';
import { runMaintenanceControl } from './maintenance-control.js';
import { makeMessage, pushMessages } from './ioc.js';

const EMPTY_FDM_STATS = Object.freeze({ flights: 0, clean: 0, points: 0, warnings: 0, cautions: 0 });

/** Keep the logbook copy of an FDM report small: events with their traces, no provisional state. */
function fdmLogEntry(report) {
  if (!report || !Array.isArray(report.events)) return null;
  return {
    grade: report.grade,
    points: Number(report.points) || 0,
    counts: { ...report.counts },
    ...(report.noise?.length ? { noise: report.noise.map((c) => ({ ...c })) } : {}),
    events: report.events.slice(0, 20).map((e) => ({
      id: e.id,
      code: e.code,
      label: e.label,
      level: e.level,
      status: e.status,
      value: e.value,
      unit: e.unit,
      limit: e.limit,
      phase: e.phase,
      aglFt: e.aglFt,
      reasons: [...(e.reasons || [])],
      dataQuality: [...(e.dataQuality || [])],
      points: Number(e.points) || 0,
      trace: e.trace ? { param: e.trace.param, onsetIndex: e.trace.onsetIndex, values: (e.trace.values || []).slice(0, 40) } : null
    }))
  };
}

function fdmMessage(pirep, fdm, inspections, reportInMin = 0) {
  const lines = fdm.events
    .filter((e) => e.level !== 'INFO' || e.status !== 'VALID')
    .map((e) => `${e.label.toUpperCase()}: ${e.status === 'VALID' ? e.level : e.status}${Number.isFinite(Number(e.value)) ? ` (${Math.abs(Number(e.value))} ${e.unit.toUpperCase()})` : ''}${e.reasons?.length ? ` — ${e.reasons.join(', ')}` : ''}`);
  const goArounds = fdm.events.filter((e) => e.code === 'GO_AROUND').length;
  const body = [
    `FLIGHT DATA REVIEW ${pirep.flightNumber} ${pirep.orig}-${pirep.dest}: ${fdm.grade}, ${fdm.points} POINTS.`,
    ...lines,
    goArounds ? `GO-AROUND FLOWN ${goArounds}X — NOTED, NOT PENALISED.` : '',
    inspections.length ? `MAINTENANCE NOTIFIED: ${inspections.map((i) => i.code).join(', ')} BEFORE NEXT FLIGHT.` : '',
    reportInMin ? `INSPECTION REPORT EXPECTED IN ABOUT ${reportInMin} MIN.` : '',
    fdm.grade === 'REPORTABLE' ? 'PLEASE SUBMIT A SAFETY REPORT FOR THE WARNING EVENT(S).' : ''
  ].filter(Boolean).join(' ');
  return makeMessage({
    source: 'FDM',
    severity: fdm.grade === 'REPORTABLE' ? 'WARNING' : (fdm.grade === 'MINOR' ? 'ADVISORY' : 'INFO'),
    title: `FLIGHT DATA — ${pirep.flightNumber} ${fdm.grade}`,
    body,
    reg: pirep.aircraftReg || '',
    flight: pirep.flightNumber || '',
    dateStr: pirep.dateStr || '',
    kind: 'fdm-review',
    key: `fdm:${pirep.legId || pirep.flightNumber}:${pirep.oooi?.inIso || pirep.dateStr}`,
    meta: { fdm }
  });
}

export const DEFAULT_RANKS = buildDefaultRanks(['A21N']);

export function getRankForHours(totalHours, ranks = DEFAULT_RANKS) {
  let current = ranks[0];
  let next = ranks[1] || null;
  for (let i = 0; i < ranks.length; i += 1) {
    if (totalHours >= ranks[i].minHours) {
      current = ranks[i];
      next = ranks[i + 1] || null;
    }
  }
  const progressPct = next
    ? Math.min(100, Math.round(((totalHours - current.minHours) / (next.minHours - current.minHours)) * 100))
    : 100;
  return { current, next, progressPct };
}

export function createInitialFleetState(profile) {
  return getActiveFleet(profile).aircraft.map((ac) => ({
    ...ac,
    currentStation: ac.homeBase,
    hours: ac.initialHours,
    defects: [],
    watch: [],
    techLog: [],
    techDelayMin: 0,
    defectCounter: 0,
    mxRelease: null,
    aogUntilDate: null
  }));
}

export function createDefaultCareerState(defaultDateStr, profile) {
  return {
    version: 2,
    profileId: profile.id,
    pilot: {
      name: profile.defaultPilot.name,
      staffId: profile.defaultPilot.staffId,
      simbriefUsername: '',
      simbriefPilotId: '',
      customSimbriefAirframeId: '',
      acarsBridgeUrl: '',
      airlabsApiKey: '',
      followToday: true,
      aerodataboxKey: '',
      aerodataboxMarket: 'apimarket',
      aerodataboxDays: 2,
      aiDecisions: false,
      trafficAwareOps: true,
      weatherAwareOps: true,
      groundEvents: false,
      jevApiKey: '',
      liveScheduleScope: 'a21n',
      autoFileAcarsPirep: true,
      gsxAutoRefuel: false,
      defectFrequency: DEFAULT_DEFECT_FREQUENCY,
      iocEvents: 'normal',
      tankerMode: 'auto',
      applyFuelLeak: false,
      allowUnknownOps: false,
      useLegacyKti: false,
      homeBase: profile.hub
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
      onTimeCount: 0,
      tankerSavingsUsd: 0,
      fdm: { ...EMPTY_FDM_STATS }
    },
    opsMessages: [],
    appliedOpsEventIds: [],
    aiDecisionLog: [],
    visitedAirports: [],
    completedLegIds: [],
    logbook: [],
    fleetState: createInitialFleetState(profile),
    rosterSeed: 1,
    rosterLengthDays: 7,
    bids: {
      regions: [...profile.defaultBids.regions],
      pinnedDestinations: [...profile.defaultBids.pinnedDestinations],
      dutyStyle: 'balanced',
      lengthPref: 'any',
      timeOfDay: 'any'
    }
  };
}

/**
 * Record a completed flight PIREP and update pilot rank, hours, visited stations, and tail state.
 * `profile` is optional; when given, the hub is not counted as a visited stamp.
 */
export function recordCompletedFlight(state, pirep, profile = null, { rng = Math.random, nowMs = Date.now() } = {}) {
  const actualBlockMin = Math.max(20, Number(pirep.actualBlockMin) || 90);
  const landingRateFpm = Number(pirep.landingRateFpm) || -145;
  const paxCount = Number(pirep.paxCount) || 0;
  const freightKg = Number(pirep.freightKg) || 0;
  const loadFactorPct = Number(pirep.loadFactorPct) || 0;
  const hub = profile?.hub || null;

  const newTotalBlockMin = state.careerStats.totalBlockMin + actualBlockMin;
  const newTotalHours = Number((newTotalBlockMin / 60).toFixed(2));
  const newSectors = state.careerStats.sectorsFlown + 1;

  const visitedSet = new Set(state.visitedAirports);
  if (pirep.orig && pirep.orig !== hub) visitedSet.add(pirep.orig);
  if (pirep.dest && pirep.dest !== hub) visitedSet.add(pirep.dest);

  const completedSet = new Set(state.completedLegIds);
  if (pirep.legId) completedSet.add(pirep.legId);

  // Re-logging an already completed leg must not roll the tech log a second time
  const firstTimeLogged = !pirep.legId || !state.completedLegIds.includes(pirep.legId);
  let defectsRaised = [];
  const maintenanceMessages = [];
  let reportInMin = 0;
  // Flight-data review: demo flights are graded for practice but never raise inspections or count.
  const fdm = firstTimeLogged && pirep.source !== 'MSFS_ACARS_DEMO' ? fdmLogEntry(pirep.fdm) : null;
  const inspections = fdm ? fdmInspections(fdm) : [];
  const autoEngineering = state.pilot?.engineeringMode === 'automatic';
  const updatedFleet = state.fleetState.map((ac) => {
    if (ac.reg !== pirep.aircraftReg) return ac;
    let flown = {
      ...ac,
      currentStation: pirep.destIcao || ac.currentStation,
      hours: Number((ac.hours + actualBlockMin / 60).toFixed(1))
    };
    if (firstTimeLogged) {
      for (const inspection of inspections) {
        const spawned = spawnDefect(flown, { code: inspection.code, dateStr: pirep.dateStr, legId: pirep.legId });
        if (spawned.defect) {
          flown = spawned.aircraft;
          defectsRaised.push(spawned.defect);
          if (autoEngineering) {
            const scheduled = scheduleInspection(flown, spawned.defect.id, { rng, nowMs });
            flown = scheduled.aircraft;
            reportInMin = Math.max(reportInMin, scheduled.minutes);
          }
        }
      }
      const result = rollPostFlightDefects(flown, {
        rng,
        dateStr: pirep.dateStr,
        legId: pirep.legId,
        frequency: state.pilot?.defectFrequency,
        fleetCode: ac.fleet
      });
      flown = result.aircraft;
      defectsRaised = [...defectsRaised, ...result.raised];
      if (autoEngineering) {
        const controlled = runMaintenanceControl(flown, { rng, dateStr: pirep.dateStr, nowMs });
        flown = controlled.aircraft;
        maintenanceMessages.push(...controlled.messages);
      }
    } else {
      flown = withMaintenance(flown);
    }
    return flown;
  });

  const entry = {
    pirepId: `PIR-${Date.now()}-${newSectors}`,
    loggedAtIso: new Date().toISOString(),
    profileId: profile?.id || state.profileId || '',
    airlineCode: profile?.airline?.iata || '',
    legId: pirep.legId || '',
    dateStr: pirep.dateStr,
    flightNumber: pirep.flightNumber,
    orig: pirep.orig,
    dest: pirep.dest,
    destIcao: pirep.destIcao || pirep.dest,
    aircraftReg: pirep.aircraftReg,
    variantCode: pirep.variantCode,
    scheduledBlockMin: pirep.scheduledBlockMin || actualBlockMin,
    actualBlockMin,
    landingRateFpm,
    fuelRemainingKg: Number(pirep.fuelRemainingKg) || 2400,
    paxCount,
    freightKg,
    loadFactorPct,
    onTime: (pirep.divertReason === 'MEDICAL' || pirep.divertReason === 'MED_INFLIGHT_EMERGENCY') ? false : Boolean(pirep.onTime),
    diverted: Boolean(pirep.diverted),
    divertReason: pirep.divertReason || null,
    opsDelayMin: Math.max(0, Math.round(Number(pirep.opsDelayMin) || 0)),
    tankerFuelKg: Math.max(0, Number(pirep.tankerFuelKg) || 0),
    tankerSavingUsd: Math.max(0, Number(pirep.tankerSavingUsd) || 0),
    iocEvents: Array.isArray(pirep.iocEvents)
      ? pirep.iocEvents.map((e) => ({
          type: e?.type || '',
          severity: e?.severity || '',
          outcome: e?.outcome || 'NONE'
        }))
      : [],
    remarks: (pirep.remarks || '').trim(),
    fdm: fdmLogEntry(pirep.fdm),
    defectsRaised: defectsRaised.map((d) => ({ id: d.id, title: d.title, repeat: d.repeat }))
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
      onTimeCount: state.careerStats.onTimeCount + (entry.onTime ? 1 : 0),
      tankerSavingsUsd: Number(((state.careerStats.tankerSavingsUsd || 0) + entry.tankerSavingUsd).toFixed(2)),
      fdm: fdm
        ? {
            flights: (state.careerStats.fdm?.flights || 0) + 1,
            clean: (state.careerStats.fdm?.clean || 0) + (fdm.grade === 'CLEAN' ? 1 : 0),
            points: (state.careerStats.fdm?.points || 0) + fdm.points,
            warnings: (state.careerStats.fdm?.warnings || 0) + (fdm.counts?.warning || 0),
            cautions: (state.careerStats.fdm?.cautions || 0) + (fdm.counts?.caution || 0)
          }
        : { ...EMPTY_FDM_STATS, ...(state.careerStats.fdm || {}) }
    },
    visitedAirports: Array.from(visitedSet),
    completedLegIds: Array.from(completedSet),
    logbook: [entry, ...state.logbook],
    opsMessages: maintenanceMessages.length > 0 || fdm
      ? pushMessages(state.opsMessages, [...(fdm ? [fdmMessage(pirep, fdm, inspections, reportInMin)] : []), ...maintenanceMessages])
      : (Array.isArray(state.opsMessages) ? state.opsMessages : []),
    fleetState: updatedFleet
  };
}

export function exportCareerJson(state) {
  return JSON.stringify(state, null, 2);
}

/**
 * Parse a single flat career document (current or legacy v1 format) and fill any missing fields
 * from the profile's defaults.
 */
export function importCareerJson(jsonStr, profile) {
  const parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
  if (!parsed || typeof parsed !== 'object' || !parsed.pilot || !parsed.careerStats || !Array.isArray(parsed.logbook)) {
    throw new Error('Invalid DispatchX career backup JSON structure.');
  }
  const base = createDefaultCareerState(parsed.simDateStr || '2026-12-06', profile);
  return {
    ...base,
    ...parsed,
    profileId: profile.id,
    pilot: { ...base.pilot, ...parsed.pilot },
    careerStats: { ...base.careerStats, ...parsed.careerStats },
    opsMessages: Array.isArray(parsed.opsMessages) ? parsed.opsMessages.slice(0, 100) : base.opsMessages,
    appliedOpsEventIds: Array.isArray(parsed.appliedOpsEventIds)
      ? parsed.appliedOpsEventIds.slice(-200)
      : base.appliedOpsEventIds,
    aiDecisionLog: Array.isArray(parsed.aiDecisionLog)
      ? parsed.aiDecisionLog.slice(-300)
      : base.aiDecisionLog,
    bids: { ...base.bids, ...(parsed.bids || {}) },
    fleetState: Array.isArray(parsed.fleetState) && parsed.fleetState.length > 0
      ? parsed.fleetState.map(withMaintenance)
      : base.fleetState
  };
}
