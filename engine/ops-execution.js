/**
 * Ops-scenario execution helpers: turn a scheduled, already-rolled event into IOC traffic, and
 * record pilot decisions without pretending to simulate consequences that do not exist yet.
 *
 * Pure: no Date.now(), no DOM, no network.
 */

import { getOpsScenario } from '../data/ops-scenarios.js';
import { getDecisionOutcomes, hasDecisionOutcomes } from '../data/ops-decision-outcomes.js';
import { makeMessage } from './ioc.js';
import { getMaxFdpMinutes } from './ftl.js';
import { rankDiversionAirports } from './diversion.js';

/** Decisions that the phase-1 build can actually honour (the rest are advice only). */
export const IMPLEMENTED_OPS_DECISIONS = Object.freeze({
  MED_INFLIGHT_EMERGENCY: ['DIVERT_MED', 'CONTINUE_EMS']
});

const DELAY_KEYS = ['departureDelayMin', 'taxiDelayMin', 'enrouteDelayMin', 'holdMin', 'slotDelayMin'];

function number(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function pointOf(airport) {
  return airport && Number.isFinite(airport.lat) && Number.isFinite(airport.lon)
    ? { lat: airport.lat, lon: airport.lon }
    : null;
}

function destinationOf(flight, airports) {
  const ap = airports?.[flight?.dest] || null;
  if (pointOf(ap)) return { ...ap, icao: ap.icao || flight?.destIcao };
  if (Number.isFinite(flight?.destLat) && Number.isFinite(flight?.destLon)) {
    return { lat: flight.destLat, lon: flight.destLon, icao: flight.destIcao || flight.dest };
  }
  return null;
}

/** Flight-scoped key for persisted "already applied" event ids (event ids restart each flight). */
export function opsEventApplyKey(event, flight = {}) {
  return [
    flight?.dateStr || '',
    flight?.flightNumber || '',
    flight?.aircraftReg || '',
    event?.id || ''
  ].join('|');
}

/** Total delay minutes carried into the flight record. */
export function sumOpsDelayMin(effects = {}) {
  return DELAY_KEYS.reduce((sum, key) => sum + number(effects?.[key]), 0);
}

/** Human-readable consequence lines for the inbox and decision follow-ups. */
export function opsEffectsSummary(effects = {}, ctx = {}) {
  const out = [];
  const add = (text) => { if (text) out.push(text); };

  if (effects.departureDelayMin != null) add(`DEPARTURE DELAY ${effects.departureDelayMin} MIN`);
  if (effects.taxiDelayMin != null) add(`TAXI DELAY ${effects.taxiDelayMin} MIN`);
  if (effects.slotDelayMin != null) add(`SLOT DELAY ${effects.slotDelayMin} MIN`);
  if (effects.enrouteDelayMin != null) add(`ENROUTE DELAY ${effects.enrouteDelayMin} MIN`);
  if (effects.holdMin != null) add(`HOLD ${effects.holdMin} MIN`);

  if (effects.defectSpawn) {
    const d = effects.defectSpawn;
    add(`DEFECT SPAWN: ATA ${d.ataChapter || '?'} ${d.kind || 'MEL'}${d.kind === 'MEL' && d.melCategory ? ` CAT ${d.melCategory}` : ''}`);
  }
  if (effects.tailSwap) add('TAIL SWAP ADVISED');
  if (effects.flightLevelCap != null) add(`MAX FL${effects.flightLevelCap}`);
  if (effects.fuelPenaltyPct != null) add(`FUEL PENALTY +${number(effects.fuelPenaltyPct)} PCT`);
  if (effects.fuelPenaltyKg != null) add(`FUEL PENALTY ${effects.fuelPenaltyKg} KG`);
  if (effects.requiredExtraFuelKg != null) add(`EXTRA FUEL ${effects.requiredExtraFuelKg} KG`);

  if (effects.divertAdvice) {
    add(effects.divertAdvice.triggered
      ? `DIVERSION ADVICE ARMED (${effects.divertAdvice.candidateCriteria || 'NEAREST SUITABLE'})`
      : `DIVERSION ADVICE NOT TRIGGERED (${effects.divertAdvice.candidateCriteria || 'NEAREST SUITABLE'})`);
  }

  if (effects.altnChange) add('ALTERNATE CHANGE ADVISED');
  if (effects.groundStop) add('GROUND STOP ADVISED');
  if (effects.routeChange) add('ROUTE CHANGE ADVISED');
  if (effects.runwayChange) add('RUNWAY CHANGE ADVISED');

  if (effects.crewState) {
    const c = effects.crewState;
    const parts = [];
    if (c.sickCrew) parts.push(`${c.sickCrew} SICK CREW`);
    if (c.replacementDelayMin) parts.push(`REPLACEMENT ${c.replacementDelayMin} MIN`);
    if (c.fdpExceeded) parts.push('FDP LIMIT REACHED');
    if (ctx.ftl) {
      const maxFdp = getMaxFdpMinutes(number(ctx.ftl.signOnMin), number(ctx.ftl.sectorCount, 1), ctx.ftl.ruleId || 'CAD371');
      parts.push(`FDP LIMIT ${maxFdp} MIN`);
    }
    if (parts.length > 0) add(`CREW: ${parts.join(' / ')}`);
  }

  if (effects.cargoDeltaKg != null) add(`LOAD ADJUSTMENT: CARGO ${effects.cargoDeltaKg} KG (ADVICE)`);
  if (effects.paxLoadDeltaPct != null) add(`LOAD ADJUSTMENT: PAX ${effects.paxLoadDeltaPct} PCT (ADVICE)`);
  if (effects.costUsd != null) add(`COST ${number(effects.costUsd).toFixed(0)} USD`);
  if (effects.revenueUsd != null) add(`REVENUE ${number(effects.revenueUsd).toFixed(0)} USD`);

  if (effects.flags?.policeOnArrival) add('FLAG: POLICE ON ARRIVAL');
  if (effects.flags?.noAutoland) add('FLAG: NO AUTOLAND');

  // Known tier-1 keys that are displayed but not operationally applied in phase 1.
  if (effects.maxCrosswindKt != null) add(`CROSSWIND LIMIT ${effects.maxCrosswindKt} KT (ADVISORY)`);
  if (effects.landingDistFactor != null) add(`LANDING DISTANCE FACTOR ${effects.landingDistFactor} (ADVISORY)`);

  return out;
}

export function opsEffectsText(effects = {}, ctx = {}) {
  return opsEffectsSummary(effects, ctx).join(' · ');
}

/** Fill {PLACEHOLDER} fields; unknown placeholders become empty rather than throwing. */
export function applyTemplate(template, vars = {}) {
  return String(template || '').replace(/\{([A-Z0-9_]+)\}/g, (_match, key) => (
    vars[key] == null ? '' : String(vars[key])
  ));
}

export function buildOpsVars({ flight = {}, effects = {} } = {}) {
  const delay = sumOpsDelayMin(effects);
  return {
    TAIL: flight.aircraftReg || 'AIRCRAFT',
    FLIGHT: flight.flightNumber || flight.callsign || 'FLIGHT',
    AIRPORT: flight.dest || flight.destIcao || 'DESTINATION',
    DEST: flight.dest || flight.destIcao || 'DESTINATION',
    ALTN: flight.altnIcao || 'ALTERNATE',
    RWY: 'ACTIVE',
    GATE: flight.depGate || 'STAND',
    STAND: flight.depGate || 'STAND',
    NEW_STAND: 'REMOTE STAND',
    DELAY: delay,
    HOLD: effects.holdMin ?? delay,
    CORRIDOR: 'FLOW CORRIDOR',
    ALT_RTE: 'ALTERNATE ROUTE',
    CURFEW_TIME: '2300',
    PAX: 'DELAYED',
    INBOUND: 'INBOUND',
    PREV_ORG: 'PREVIOUS STATION',
    CREW: 'CREW',
    BASE: flight.orig || flight.origIcao || 'BASE',
    FUEL: effects.requiredExtraFuelKg ?? effects.fuelPenaltyKg ?? 0,
    SAVING: 'SAVING',
    SEAT: 'CABIN'
  };
}

export function decorateOpsDecisions(scenarioId, decisions = []) {
  const honoured = IMPLEMENTED_OPS_DECISIONS[scenarioId] || [];
  return (Array.isArray(decisions) ? decisions : []).map((d) => {
    // A decision is simulated when either a legacy implementation exists or an outcome table was added.
    const implemented = d.id === 'ACKNOWLEDGE' || honoured.includes(d.id) || hasDecisionOutcomes(scenarioId, d.id);
    return {
      id: d.id,
      label: implemented ? d.label : `${d.label} (advice only)`,
      consequences: d.consequences || '',
      implemented
    };
  });
}

function diversionText(advice, ctx) {
  if (!advice) return '';
  const criteria = advice.candidateCriteria || 'nearestSuitable';
  if (!advice.triggered) return `DIVERSION ADVICE NOT TRIGGERED (${criteria}).`;
  const position = pointOf({ lat: ctx.sample?.lat, lon: ctx.sample?.lon });
  const destination = destinationOf(ctx.flight, ctx.airports);
  if (!position || !destination) return `DIVERSION ADVICE (${criteria}); POSITION UNAVAILABLE.`;
  const ranking = rankDiversionAirports({
    position,
    destination,
    fuelOnBoardKg: number(ctx.sample?.fuelWeightKg),
    burnKgPerHr: number(ctx.flight?.burnKgPerHr, 2400),
    airports: ctx.airports || {},
    airportOps: ctx.airportOps || {},
    minRunwayM: number(ctx.settings?.minRunwayM, 1800),
    allowUnknownOps: Boolean(ctx.settings?.allowUnknownOps),
    severity: ctx.severity || 'moderate',
    diversionShare: 0.5,
    criteria,
    maxCandidates: 3
  });
  const list = (ranking.candidates || [])
    .slice(0, 3)
    .map((c) => `${c.icao} ${c.distNm} NM ETA ${Math.round(c.etaMin)} MIN`)
    .join('; ');
  if (!list) return `DIVERSION ADVICE (${criteria}): NO SUITABLE AIRPORT AHEAD.`;
  return `DIVERSION ADVICE (${criteria}): ${ranking.recommendation}${ranking.divertTo ? ` TO ${ranking.divertTo.icao}` : ''}. CANDIDATES: ${list}.`;
}

function messageSeverity(severity) {
  if (severity === 'severe') return 'CRITICAL';
  if (severity === 'minor') return 'ADVISORY';
  return 'WARNING';
}

/**
 * Build the initial inbox message for an ops event.
 * @param {object} event scheduled event with scenarioId/severity/rolledEffects
 * @param {object} ctx { flight, sample, airports, airportOps, settings, ftl, severity }
 */
export function buildOpsEventMessage(event, ctx = {}) {
  const scenario = getOpsScenario(event.scenarioId);
  if (!scenario) return null; // unknown/tier-2/3 ids are ignored safely
  const severity = event.severity || 'moderate';
  const effects = event.rolledEffects || {};
  const vars = buildOpsVars({ flight: ctx.flight, effects });
  const initial = applyTemplate(scenario.messageTemplates?.ioc_initial || scenario.title, vars);
  const effectsText = opsEffectsText(effects, ctx);
  const divert = diversionText(effects.divertAdvice, { ...ctx, severity });
  const trafficLine = event.traffic?.text ? `${event.traffic.text}.` : '';
  const weatherLine = event.weather?.text ? `${event.weather.text}.` : '';
  const body = [initial, effectsText, divert, trafficLine, weatherLine].filter(Boolean).join(' ');
  const decisions = decorateOpsDecisions(scenario.id, event.pilotDecisions || scenario.pilotDecisions || []);

  return makeMessage({
    source: 'IOC',
    severity: messageSeverity(severity),
    title: scenario.title || scenario.id,
    body,
    reg: ctx.flight?.aircraftReg || '',
    flight: ctx.flight?.flightNumber || '',
    dateStr: ctx.flight?.dateStr || '',
    kind: `ops:${scenario.id}:${event.id}`,
    key: `ioc:${ctx.flight?.flightNumber || 'FLIGHT'}:ops:${scenario.id}:${event.id}`,
    meta: {
      scenarioId: scenario.id,
      hook: event.hook || null,
      rateBasis: scenario.rateBasis || 'UNKNOWN',
      severity,
      effects,
      effectsText,
      vars,
      decisions,
      delayMin: sumOpsDelayMin(effects),
      causeOf: event.causeOf || null,
      aiAssisted: Boolean(event.aiAssisted),
      ai: event.ai || null
    }
  });
}

/** Meta for the legacy-shaped medical message, so it gets provenance and decision buttons too. */
export function opsMetaForEvent(event, ctx = {}) {
  const scenario = getOpsScenario(event.scenarioId);
  if (!scenario) return null;
  const effects = event.rolledEffects || {};
  return {
    scenarioId: scenario.id,
    hook: event.hook || null,
    rateBasis: scenario.rateBasis || 'UNKNOWN',
    severity: event.severity || 'moderate',
    effects,
    effectsText: opsEffectsText(effects, ctx),
    vars: buildOpsVars({ flight: ctx.flight, effects }),
    decisions: decorateOpsDecisions(scenario.id, event.pilotDecisions || scenario.pilotDecisions || []),
    delayMin: sumOpsDelayMin(effects),
    causeOf: event.causeOf || null,
    aiAssisted: Boolean(event.aiAssisted),
    ai: event.ai || null
  };
}

/**
 * Record a pilot decision on an ops message and produce the follow-up IOC message.
 * Unimplemented consequences are labelled, never faked. Table-backed decisions also carry the sampled
 * outcome (saved on the message so a reload cannot reroll it) and its display effects.
 */
export function resolveOpsDecision(message, decisionId, { dateStr = null, flight = null, outcome = null } = {}) {
  const meta = message?.meta;
  if (!meta || !Array.isArray(meta.decisions)) return null;
  const decision = meta.decisions.find((d) => d.id === decisionId);
  if (!decision) return null;
  const scenario = getOpsScenario(meta.scenarioId);
  const tableEntry = getDecisionOutcomes(meta.scenarioId, decisionId);
  const outcomeDef = outcome?.key ? tableEntry?.outcomes?.[outcome.key] || null : null;
  const savedOutcome = outcomeDef
    ? {
        key: outcome.key,
        label: outcomeDef.label || outcome.key,
        effects: { ...outcomeDef.effects },
        ioc: outcomeDef.ioc || '',
        aiAssisted: Boolean(outcome.aiAssisted),
        model: outcome.model || null,
        probabilities: outcome.probabilities ? { ...outcome.probabilities } : null
      }
    : null;
  const updated = {
    ...message,
    meta: {
      ...meta,
      decision: { id: decision.id, label: decision.label, implemented: decision.implemented },
      ...(savedOutcome ? { outcome: savedOutcome } : {})
    }
  };
  let body;
  if (savedOutcome) {
    const effectsText = opsEffectsText(savedOutcome.effects);
    body = `${applyTemplate(savedOutcome.ioc, meta.vars || {})} OUTCOME: ${savedOutcome.label}.${effectsText ? ` ${effectsText}.` : ''} DECISION: ${decision.label}.`;
  } else if (decision.implemented) {
    const template = scenario?.messageTemplates?.ioc_advice || scenario?.messageTemplates?.ioc_resolution || decision.consequences;
    body = `${applyTemplate(template, meta.vars || {})} DECISION: ${decision.label}.`;
  } else {
    body = `DECISION RECORDED: ${decision.label}. NO SIMULATED CONSEQUENCE — ADVICE ONLY.`;
  }
  const followUp = makeMessage({
    source: 'IOC',
    severity: decision.implemented ? 'INFO' : 'ADVISORY',
    title: `OPS DECISION — ${meta.scenarioId || 'EVENT'}`,
    body,
    reg: message.reg || flight?.aircraftReg || '',
    flight: message.flight || flight?.flightNumber || '',
    dateStr: dateStr || message.dateStr || '',
    kind: `ops-decision:${meta.scenarioId}:${decision.id}:${savedOutcome?.key || 'none'}`,
    key: `ioc:${message.id}:decision:${decision.id}`,
    meta: {
      scenarioId: meta.scenarioId,
      decision: decision.id,
      implemented: decision.implemented,
      ...(savedOutcome ? {
        outcome: savedOutcome,
        outcomeDelayMin: sumOpsDelayMin(savedOutcome.effects),
        aiAssisted: savedOutcome.aiAssisted
      } : {})
    }
  });
  return { updated, followUp };
}
