/**
 * IOC event catalogue used by the scheduler and monitor.
 *
 * Research seed (docs/research/ioc-events.catalog.json -> data/generated/ioc-events.seed.js) supplies the
 * labels, per-flight game rates, severity mix, phases and typical delays. The simulator-specific tuning the
 * research does not cover (trigger window, how early in the remaining flight a moderate case diverts, leak
 * rates in kg/min, which types this build can execute) stays in ENGINE_TUNING below.
 *
 * Note the research's diversionShareBySeverity is a probability that an event of that severity ends in a
 * diversion; it is kept as `diversionProbability` for reference, while the engine's `diversionShare` is the
 * fraction of the remaining flight time at which a diversion is advised.
 */
import { IOC_EVENTS_SEED } from './generated/ioc-events.seed.js';

export const IOC_EVENT_FREQUENCIES = ['off', 'realistic', 'normal', 'frequent'];
export const DEFAULT_IOC_EVENT_FREQUENCY = 'normal';

/** Average sector length used to convert research per-flight rates into the engine's per-flight-hour rates. */
export const AVG_SECTOR_HOURS = 2.5;

const ENGINE_TUNING = {
  MEDICAL: {
    implemented: true,
    triggerPct: [25, 78],
    diversionShare: { minor: 0, moderate: 0.5, severe: 1 }
  },
  FUEL_LEAK_INFLIGHT: {
    implemented: true,
    triggerPct: [15, 65],
    leakRateKgPerMin: { minor: 2, moderate: 6, severe: 14 }
  }
};

function perHour(rates) {
  const out = {};
  for (const key of ['realistic', 'normal', 'frequent']) {
    out[key] = Number((Number(rates?.[key] || 0) / AVG_SECTOR_HOURS).toFixed(6));
  }
  return out;
}

function buildEvents(seed) {
  return (seed?.events || []).map((e) => {
    const tuning = ENGINE_TUNING[e.id] || {};
    return {
      type: e.id,
      label: e.title,
      description: e.description,
      implemented: Boolean(tuning.implemented),
      phases: e.phases,
      triggerPct: tuning.triggerPct || [0, 0],
      frequencyPerFlightHour: perHour(e.suggestedGameRatePerFlight),
      severityWeights: { minor: 0, moderate: 0, severe: 0, ...e.severity },
      diversionShare: tuning.diversionShare,
      diversionProbability: e.diversionShareBySeverity,
      leakRateKgPerMin: tuning.leakRateKgPerMin,
      typicalDelayMin: e.typicalDelayMin,
      messageTemplates: e.messageTemplates,
      realWorldRatePerFlight: e.realWorldRatePerFlight,
      sources: e.sources
    };
  });
}

export const IOC_EVENTS = {
  version: 2,
  stub: false,
  source: 'docs/research/ioc-events.catalog.json',
  events: buildEvents(IOC_EVENTS_SEED)
};
/** Event types this build knows how to execute. Extend with the catalogue. */
export const IMPLEMENTED_IOC_EVENT_TYPES = IOC_EVENTS.events
  .filter((e) => e && e.implemented)
  .map((e) => e.type);

export function getIocEventDefinition(type, { catalogue = IOC_EVENTS } = {}) {
  const wanted = String(type || '').toUpperCase();
  return (catalogue?.events || []).find((e) => e && String(e.type).toUpperCase() === wanted) || null;
}

export function isKnownIocEventType(type) {
  return Boolean(getIocEventDefinition(type));
}
