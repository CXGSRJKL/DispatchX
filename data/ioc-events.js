/**
 * IOC event catalogue (stub until `docs/research/ioc-events.catalog.json` exists).
 *
 * Schema per event type:
 *   type                 stable identifier; unknown types are ignored by the scheduler/monitor
 *   label                human label
 *   implemented          false means the scheduler will never choose it
 *   phases               airborne phases in which it can trigger
 *   triggerPct           [min, max] progress range, percent of the route
 *   frequencyPerFlightHour  { realistic, normal, frequent } expected events per flight hour
 *   severityWeights      relative weights for minor/moderate/severe
 *   diversionShare       for MEDICAL: share of remaining time at which a moderate case diverts
 *   leakRateKgPerMin     for FUEL_LEAK_INFLIGHT, simulator leak rate by severity
 *
 * Generate the real module with:
 *   node tools/seed-to-module.mjs docs/research/ioc-events.catalog.json data/ioc-events.js IOC_EVENTS
 */

export const IOC_EVENT_FREQUENCIES = ['off', 'realistic', 'normal', 'frequent'];
export const DEFAULT_IOC_EVENT_FREQUENCY = 'normal';

export const IOC_EVENTS = {
  version: 1,
  stub: true,
  source: 'STUB (docs/research/ioc-events.catalog.json not present)',
  events: [
    {
      type: 'MEDICAL',
      label: 'Passenger medical emergency',
      implemented: true,
      phases: ['CLIMB', 'CRUISE', 'DESCENT'],
      triggerPct: [25, 78],
      frequencyPerFlightHour: { realistic: 0.03, normal: 0.06, frequent: 0.14 },
      severityWeights: { minor: 45, moderate: 40, severe: 15 },
      diversionShare: { minor: 0, moderate: 0.5, severe: 1 }
    },
    {
      type: 'FUEL_LEAK_INFLIGHT',
      label: 'Suspected in-flight fuel leak',
      implemented: true,
      phases: ['CLIMB', 'CRUISE', 'DESCENT'],
      triggerPct: [15, 65],
      frequencyPerFlightHour: { realistic: 0.01, normal: 0.02, frequent: 0.05 },
      severityWeights: { minor: 60, moderate: 30, severe: 10 },
      leakRateKgPerMin: { minor: 2, moderate: 6, severe: 14 }
    },
    {
      type: 'FUEL_LEAK_GROUND',
      label: 'Fuel leak found on the ground',
      implemented: false,
      phases: ['PREFLIGHT'],
      triggerPct: [0, 0],
      frequencyPerFlightHour: { realistic: 0, normal: 0, frequent: 0 },
      severityWeights: { minor: 0, moderate: 0, severe: 0 }
    }
  ]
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
