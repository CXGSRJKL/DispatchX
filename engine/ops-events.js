/**
 * Ops-scenario scheduling (phase 1, tier-1 scenarios).
 *
 * The research catalogue and budget maths live in data/ops-scenarios.js. This module turns the
 * budgeted Poisson rates into a reproducible list of events for one flight: it picks a hook,
 * rolls the severity and every effect value with the injected `rng`, applies exclusions and the
 * per-flight budget, and adds correlation consequences once (depth 1).
 *
 * Every scheduled event is reproducible from the same rng seed, so a bridge reconnect/restart can
 * re-arm the flight without rerolling the sequence.
 */

import {
  OPS_BUDGET,
  OPS_NON_EVENT_IDS,
  OPS_SCENARIOS,
  getOpsScenario,
  opsEventRates,
  scenarioApplies
} from '../data/ops-scenarios.js';
import { normalizeIocEventFrequency } from './ioc-events.js';

/** Probability used when the catalogue has a `causes` link but no recurrence/correlation probability. */
export const OPS_CAUSE_PROBABILITY = 0.25;

const PRE_DEPARTURE_HOOKS = new Set(['ROSTER', 'PREFLIGHT', 'GROUND_OUT', 'TURNAROUND', 'TAXI_OUT']);
const EARLY_HOOKS = new Set(['TAKEOFF', 'CLIMB']);
const LATE_HOOKS = new Set(['DESCENT', 'APPROACH', 'ARRIVAL']);

const PRE_DEPARTURE_PHASE = 'PREFLIGHT';

function poisson(lambda, rng, cap = 2) {
  if (!(lambda > 0)) return 0;
  const limit = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k += 1;
    p *= Math.max(1e-9, Number(rng()) || 0);
  } while (p > limit && k < 8);
  return Math.min(cap, k - 1);
}

function pickWeighted(table, rng) {
  const entries = Object.entries(table || {}).filter(([, weight]) => Number(weight) > 0);
  if (entries.length === 0) return null;
  const total = entries.reduce((sum, [, weight]) => sum + Number(weight), 0);
  let roll = Number(rng()) * total;
  for (const [key, weight] of entries) {
    roll -= Number(weight);
    if (roll < 0) return key;
  }
  return entries[entries.length - 1][0];
}

function pickHook(hooks, rng) {
  const list = Array.isArray(hooks) && hooks.length > 0 ? hooks : ['CRUISE'];
  const index = Math.max(0, Math.min(list.length - 1, Math.floor((Number(rng()) || 0) * list.length)));
  return list[index];
}

/** Map a scenario hook to a trigger point and ACARS phase. */
export function hookProgress(hook, rng = () => 0.5) {
  const roll = () => Math.max(0, Math.min(0.999999, Number(rng()) || 0));
  if (PRE_DEPARTURE_HOOKS.has(hook)) {
    return { triggerProgressPct: 0, phase: PRE_DEPARTURE_PHASE, preDeparture: true };
  }
  if (EARLY_HOOKS.has(hook)) {
    return { triggerProgressPct: 1 + Math.floor(roll() * 15), phase: 'CLIMB', preDeparture: false };
  }
  if (LATE_HOOKS.has(hook)) {
    return { triggerProgressPct: 80 + Math.floor(roll() * 16), phase: 'DESCENT', preDeparture: false };
  }
  return { triggerProgressPct: 20 + Math.floor(roll() * 56), phase: 'CRUISE', preDeparture: false };
}

/** Roll every [min,max] range in an effects object and arm probabilistic divert advice. */
export function rollOpsEffects(effects = {}, rng = () => 0.5) {
  const out = {};
  for (const [key, value] of Object.entries(effects || {})) {
    if (Array.isArray(value) && value.length >= 2) {
      const lo = Number(value[0]);
      const hi = Number(value[1]);
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        const roll = Math.max(0, Math.min(0.999999, Number(rng()) || 0));
        out[key] = Math.round(lo + roll * (hi - lo));
      } else {
        out[key] = value;
      }
    } else if (key === 'divertAdvice' && value && typeof value === 'object') {
      const probability = Math.max(0, Math.min(1, Number(value.probability) || 0));
      out[key] = {
        ...value,
        triggered: (Number(rng()) || 0) < probability
      };
    } else if (value && typeof value === 'object') {
      out[key] = { ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

function isEligibleScenario(scenario) {
  return Boolean(scenario)
    && scenario.implementationTier === 1
    && !OPS_NON_EVENT_IDS.includes(scenario.id)
    && Boolean(scenario.id);
}

function scenarioMap(scenarios) {
  return new Map((scenarios || []).filter(Boolean).map((s) => [s.id, s]));
}

function ratesForCatalogue(scenarios, ctx, freq) {
  const rates = [];
  for (const s of scenarios) {
    if (!isEligibleScenario(s) || !scenarioApplies(s, ctx)) continue;
    const base = Number(s.gameRate?.[freq]) || 0;
    if (base <= 0) continue;
    rates.push({ id: s.id, rate: base, multiplier: 1 });
  }
  const total = rates.reduce((sum, r) => sum + r.rate, 0);
  const cap = OPS_BUDGET.expectedEventsPerFlight[freq];
  const scale = total > cap && total > 0 ? cap / total : 1;
  return rates.map((r) => ({ ...r, rate: Number((r.rate * scale).toFixed(6)) }));
}

function makeOpsEvent(scenario, rate, rng, seq, causeOf = null) {
  const severity = pickWeighted(scenario.severity, rng) || 'moderate';
  const hook = pickHook(scenario.hooks, rng);
  const progress = hookProgress(hook, rng);
  return {
    id: `OPS-${scenario.id}-${seq}`,
    type: 'OPS_SCENARIO',
    scenarioId: scenario.id,
    title: scenario.title || scenario.id,
    severity,
    hook,
    triggerProgressPct: progress.triggerProgressPct,
    phase: progress.phase,
    preDeparture: progress.preDeparture,
    fired: false,
    rolledEffects: rollOpsEffects(scenario.effectsBySeverity?.[severity] || {}, rng),
    rate: Number(rate) || 0,
    rateBasis: scenario.rateBasis || 'UNKNOWN',
    causeOf,
    implementationTier: scenario.implementationTier,
    pilotDecisions: (scenario.pilotDecisions || []).map((d) => ({ ...d }))
  };
}

function conflict(a, b, byId) {
  const sa = byId.get(a.scenarioId);
  const sb = byId.get(b.scenarioId);
  return Boolean(sa?.correlations?.excludes?.includes(b.scenarioId))
    || Boolean(sb?.correlations?.excludes?.includes(a.scenarioId));
}

function applyExcludes(events, byId) {
  const ordered = [...events].sort((a, b) => (b.rate - a.rate) || a.id.localeCompare(b.id));
  const kept = [];
  for (const event of ordered) {
    if (kept.some((other) => conflict(event, other, byId))) continue;
    kept.push(event);
  }
  return kept;
}

function capSevere(events) {
  const severe = events.filter((e) => e.severity === 'severe');
  if (severe.length <= 1) return events;
  const keep = [...severe].sort((a, b) => (b.rate - a.rate) || a.id.localeCompare(b.id))[0];
  return events.filter((e) => e.severity !== 'severe' || e.id === keep.id);
}

function trimBudget(events, maxEvents) {
  if (events.length <= maxEvents) return events;
  const dropOrder = [...events].sort((a, b) => (a.rate - b.rate) || a.id.localeCompare(b.id));
  const drop = new Set(dropOrder.slice(0, events.length - maxEvents).map((e) => e.id));
  return events.filter((e) => !drop.has(e.id));
}

function finalize(events, freq, byId) {
  let out = applyExcludes(events, byId);
  out = capSevere(out);
  out = trimBudget(out, OPS_BUDGET.maxEventsPerFlight[freq] ?? 2);
  out.sort((a, b) => (a.triggerProgressPct - b.triggerProgressPct) || a.id.localeCompare(b.id));
  return out;
}

function consequenceProbability(scenario) {
  const repeat = Number(scenario?.recurrence?.repeatChance);
  return Number.isFinite(repeat) && repeat > 0 ? Math.min(1, repeat) : OPS_CAUSE_PROBABILITY;
}

/**
 * Schedule the tier-1 ops scenarios for one flight.
 * @returns {Array<object>} same shape as scheduleFlightEvents plus scenarioId, hook, rolledEffects.
 */
export function scheduleOpsEvents({
  rng = Math.random,
  frequency = 'normal',
  flightHours = 2,
  ctx = {},
  catalogue = null
} = {}) {
  const freq = normalizeIocEventFrequency(frequency);
  if (freq === 'off') return [];

  const scenarios = catalogue ? (Array.isArray(catalogue) ? catalogue : (catalogue.scenarios || [])) : OPS_SCENARIOS;
  const byId = scenarioMap(scenarios);
  const rateCtx = { ...ctx };
  if (rateCtx.sectorMin == null && Number(flightHours) > 0) rateCtx.sectorMin = Math.round(Number(flightHours) * 60);
  let rateRows;
  if (catalogue) {
    rateRows = ratesForCatalogue(scenarios, rateCtx, freq);
  } else {
    const source = opsEventRates(rateCtx, freq);
    rateRows = source.rates.map((r) => ({ ...r, scenario: getOpsScenario(r.id) }));
    // opsEventRates budgets ALL applicable scenarios, including tier-2/3 ones. Phase 1 executes
    // only tier-1 scenarios, so restore the tier-1 share of the budget to keep the documented mean.
    if (source.budgetScale < 1 && freq !== 'realistic') {
      const eligible = rateRows.filter((r) => isEligibleScenario(r.scenario));
      const eligibleTotal = eligible.reduce((sum, r) => sum + r.rate, 0);
      if (eligibleTotal > 0) {
        const target = OPS_BUDGET.expectedEventsPerFlight[freq];
        const scale = target / eligibleTotal;
        rateRows = rateRows.map((r) => (isEligibleScenario(r.scenario) ? { ...r, rate: r.rate * scale } : r));
      }
    }
  }

  let seq = 0;
  const candidates = [];
  for (const row of rateRows) {
    const scenario = row.scenario || byId.get(row.id);
    if (!isEligibleScenario(scenario) || !(row.rate > 0)) continue;
    const count = poisson(row.rate, rng, 2);
    for (let i = 0; i < count; i += 1) {
      seq += 1;
      candidates.push(makeOpsEvent(scenario, row.rate, rng, seq));
    }
  }

  let events = finalize(candidates, freq, byId);

  // Correlation consequences: for every scheduled event with `causes`, enqueue each consequence
  // once with the scenario's recurrence/correlation probability. Depth stays at 1.
  const consequences = [];
  for (const event of events) {
    const scenario = byId.get(event.scenarioId);
    if (!scenario) continue;
    const causes = Array.isArray(scenario.correlations?.causes) ? scenario.correlations.causes : [];
    if (causes.length === 0) continue;
    const probability = consequenceProbability(scenario);
    for (const causeId of causes) {
      const causeScenario = byId.get(causeId);
      if (!isEligibleScenario(causeScenario)) continue;
      if (!scenarioApplies(causeScenario, rateCtx)) continue;
      if (events.some((e) => e.scenarioId === causeId) || consequences.some((e) => e.scenarioId === causeId)) continue;
      if ((Number(rng()) || 0) >= probability) continue;
      const rate = rateRows.find((r) => r.id === causeId)?.rate || 0;
      seq += 1;
      consequences.push(makeOpsEvent(causeScenario, rate, rng, seq, scenario.id));
    }
  }

  if (consequences.length > 0) {
    events = finalize([...events, ...consequences], freq, byId);
  }
  return events;
}
