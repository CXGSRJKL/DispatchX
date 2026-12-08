/**
 * Real-world operational disruption scenarios (technical, weather, ATC, airport, crew, commercial, medical,
 * security, IT, other). Source: docs/research/ops/*.json -> tools/build-ops-catalogue.mjs ->
 * data/generated/ops-scenarios.seed.js. The build tool repairs known research defects and lists them in
 * OPS_SCENARIOS_SEED.repairs.
 *
 * This module is data + pure selection helpers only. It does NOT execute scenarios; the IOC engine does.
 * Every helper is pure: pass the context in, get a result out.
 */
import { OPS_SCENARIOS_SEED } from './generated/ops-scenarios.seed.js';

export const OPS_FREQUENCIES = ['off', 'realistic', 'normal', 'frequent'];

/**
 * Research game rates are per scenario and sum to far more than one event per flight if every scenario
 * applied at once (about 2.9 at "normal"). The budget caps the TOTAL expected events per flight after
 * context filtering and correlation multipliers; rates are scaled down proportionally when they exceed it.
 */
export const OPS_BUDGET = Object.freeze({
  expectedEventsPerFlight: Object.freeze({ off: 0, realistic: 0.7, normal: 0.45, frequent: 0.9 }),
  maxEventsPerFlight: Object.freeze({ off: 0, realistic: 2, normal: 2, frequent: 3 }),
  maxSeverePerFlight: 1,
  /** Largest combined correlation multiplier applied to one scenario. */
  maxMultiplier: 6
});

export const OPS_SCENARIOS = Object.freeze(OPS_SCENARIOS_SEED.scenarios.map((s) => Object.freeze(s)));
export const OPS_CORRELATION_RULES = Object.freeze(OPS_SCENARIOS_SEED.correlationRules);
export const OPS_DELAY_BASELINES = OPS_SCENARIOS_SEED.delayBaselines;
export const OPS_AIRPORT_REGIONS = Object.freeze(
  Object.fromEntries(
    Object.entries(OPS_SCENARIOS_SEED.regionalSeasonal?.airports || {}).map(([icao, a]) => [icao, a.region])
  )
);
export const OPS_AS_OF = OPS_SCENARIOS_SEED.asOf;

const BY_ID = new Map(OPS_SCENARIOS.map((s) => [s.id, s]));

export function getOpsScenario(id) {
  return BY_ID.get(id) || null;
}

/** Region codes (plus 'ALL') covered by a route, from the research's airport -> region table. */
export function regionsForRoute(...icaos) {
  const out = new Set(['ALL']);
  for (const icao of icaos) {
    const r = OPS_AIRPORT_REGIONS[String(icao || '').toUpperCase()];
    if (r) out.add(r);
  }
  return [...out];
}

/**
 * Does the scenario apply to this flight context?
 * @param {object} ctx
 * @param {string[]} [ctx.regions]    from regionsForRoute(); omit to ignore region gating
 * @param {number}   [ctx.month]      1-12; omit to ignore month gating
 * @param {string}   [ctx.aircraftType] ICAO type, e.g. 'A21N'
 * @param {string}   [ctx.hook]       one of the scenario hooks (PREFLIGHT, CRUISE, ...)
 * @param {'DAY'|'NIGHT'} [ctx.dayNight]
 * @param {number}   [ctx.sectorMin]  planned sector time in minutes
 * @param {string[]} [ctx.weather]    active weather codes (e.g. 'TYPHOON', 'FG', 'SN'). When a scenario needs
 *                                    weather and ctx.weather is omitted, the seasonal/regional gate alone decides.
 */
export function scenarioApplies(s, ctx = {}) {
  const a = s.applicability || {};
  if (ctx.month != null && Array.isArray(a.months) && !a.months.includes(ctx.month)) return false;
  if (ctx.regions && Array.isArray(a.regions) && !a.regions.includes('ALL') && !a.regions.some((r) => ctx.regions.includes(r))) return false;
  if (ctx.aircraftType && Array.isArray(a.aircraftTypes) && !a.aircraftTypes.includes('ALL') && !a.aircraftTypes.includes(ctx.aircraftType)) return false;
  if (ctx.hook && Array.isArray(s.hooks) && !s.hooks.includes(ctx.hook)) return false;
  if (ctx.dayNight && a.dayNight && a.dayNight !== 'ANY' && a.dayNight !== ctx.dayNight) return false;
  if (ctx.sectorMin != null && a.minSectorMin != null && ctx.sectorMin < a.minSectorMin) return false;
  if (ctx.weather && a.weatherRequired && !ctx.weather.includes(a.weatherRequired)) return false;
  return true;
}

export function applicableOpsScenarios(ctx = {}) {
  return OPS_SCENARIOS.filter((s) => scenarioApplies(s, ctx));
}

/** Correlation rules in force: seasonal hazards by month+region, and knock-on rules by events already fired. */
export function activeCorrelationRules(ctx = {}) {
  return OPS_CORRELATION_RULES.filter((rule) => {
    const t = rule.trigger || {};
    if (t.event) return Array.isArray(ctx.firedEvents) && ctx.firedEvents.includes(t.event);
    if (t.hazard) {
      const monthOk = ctx.month == null || !Array.isArray(t.months) || t.months.includes(ctx.month);
      const regionOk = !ctx.regions || !Array.isArray(t.regions) || t.regions.some((r) => ctx.regions.includes(r));
      return monthOk && regionOk;
    }
    return false;
  });
}

/** Dispatch advisories, not disruptions: handled by the tankering feature, never scheduled as events. */
export const OPS_NON_EVENT_IDS = Object.freeze(['COMM_TANKERING_OPPORTUNITY']);

/**
 * Expected events per flight for every applicable scenario, with correlation multipliers and the global
 * budget applied. Rates are per flight (a Poisson mean), not probabilities.
 *
 * The research's "normal"/"frequent" game rates are tuned per scenario in isolation; together they would
 * give ~2-3 events per flight. When the combined total exceeds the budget for the chosen frequency, ALL
 * rates are scaled down by the same factor, preserving their relative weights (rare things stay rare,
 * common things stay common). Typical result: normal is about 2x the real-world rate, frequent about 4x.
 * @returns {{rates:Array<{id:string, rate:number, multiplier:number}>, budgetScale:number, totalBeforeBudget:number}}
 */
export function opsEventRates(ctx = {}, frequency = 'normal') {
  const freq = OPS_FREQUENCIES.includes(frequency) ? frequency : 'normal';
  if (freq === 'off') return { rates: [], budgetScale: 1, totalBeforeBudget: 0 };

  const rules = activeCorrelationRules(ctx);
  const rates = [];
  for (const s of applicableOpsScenarios({ ...ctx, hook: undefined })) {
    if (OPS_NON_EVENT_IDS.includes(s.id)) continue;
    const base = Number(s.gameRate?.[freq]) || 0;
    if (base <= 0) continue;
    let multiplier = 1;
    for (const rule of rules) multiplier *= Number(rule.multipliers?.[s.id]) || 1;
    multiplier = Math.min(OPS_BUDGET.maxMultiplier, multiplier);
    rates.push({ id: s.id, rate: base * multiplier, multiplier });
  }
  const total = rates.reduce((sum, r) => sum + r.rate, 0);
  const cap = OPS_BUDGET.expectedEventsPerFlight[freq];
  const budgetScale = total > cap && total > 0 ? cap / total : 1;
  return {
    rates: rates.map((r) => ({ ...r, rate: Number((r.rate * budgetScale).toFixed(6)) })),
    budgetScale: Number(budgetScale.toFixed(4)),
    totalBeforeBudget: Number(total.toFixed(4))
  };
}
