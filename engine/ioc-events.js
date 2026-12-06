/**
 * IOC event scheduling. Events are decided once when a flight is armed so the sequence is
 * reproducible and survives SSE reconnects. Unknown/unimplemented catalogue types are ignored.
 */

import {
  IOC_EVENTS,
  IOC_EVENT_FREQUENCIES,
  DEFAULT_IOC_EVENT_FREQUENCY,
  getIocEventDefinition
} from '../data/ioc-events.js';

export { IOC_EVENT_FREQUENCIES, DEFAULT_IOC_EVENT_FREQUENCY };
export { IMPLEMENTED_IOC_EVENT_TYPES } from '../data/ioc-events.js';

/** Event types this engine build executes. Anything else is ignored, even if present in the seed. */
export const SUPPORTED_IOC_EVENT_TYPES = ['MEDICAL', 'FUEL_LEAK_INFLIGHT'];

export function normalizeIocEventFrequency(value) {
  return IOC_EVENT_FREQUENCIES.includes(value) ? value : DEFAULT_IOC_EVENT_FREQUENCY;
}

function samplePoisson(lambda, rng) {
  if (!(lambda > 0)) return 0;
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k += 1;
    p *= Math.max(1e-9, Number(rng()) || 0);
  } while (p > L && k < 6);
  return Math.min(2, k - 1);
}

function pickWeighted(table, rng) {
  const entries = Object.entries(table || {}).filter(([, w]) => Number(w) > 0);
  const total = entries.reduce((sum, [, w]) => sum + Number(w), 0);
  if (total <= 0) return entries[0]?.[0] || null;
  let roll = Number(rng()) * total;
  for (const [key, weight] of entries) {
    roll -= Number(weight);
    if (roll < 0) return key;
  }
  return entries[entries.length - 1][0];
}

function pickPhase(def, pct, rng) {
  const phases = Array.isArray(def.phases) && def.phases.length > 0 ? def.phases : ['CLIMB', 'CRUISE', 'DESCENT'];
  if (pct < 45) return phases.includes('CLIMB') ? 'CLIMB' : phases[0];
  if (pct < 80) return phases.includes('CRUISE') ? 'CRUISE' : phases[Math.min(1, phases.length - 1)];
  return phases.includes('DESCENT') ? 'DESCENT' : phases[phases.length - 1];
}

/**
 * @returns {Array<{id:string,type:string,severity:string,triggerProgressPct:number,phase:string,fired:boolean}>}
 */
export function scheduleFlightEvents({
  rng = Math.random,
  frequency = DEFAULT_IOC_EVENT_FREQUENCY,
  flightHours = 2,
  aircraftFleet = '',
  catalogue = IOC_EVENTS
} = {}) {
  const freq = normalizeIocEventFrequency(frequency);
  if (freq === 'off') return [];

  const hours = Math.max(0.25, Number(flightHours) || 0);
  const out = [];
  let seq = 0;

  for (const def of catalogue?.events || []) {
    if (!def || !def.implemented) continue; // unknown/unimplemented types are ignored safely
    if (!SUPPORTED_IOC_EVENT_TYPES.includes(def.type)) continue;
    const rate = Number(def.frequencyPerFlightHour?.[freq]) || 0;
    if (rate <= 0) continue;
    const count = samplePoisson(rate * hours, rng);
    for (let i = 0; i < count; i += 1) {
      const [minPct, maxPct] = Array.isArray(def.triggerPct) ? def.triggerPct : [20, 75];
      const lo = Math.max(1, Math.min(99, Number(minPct) || 1));
      const hi = Math.max(lo, Math.min(99, Number(maxPct) || lo));
      const triggerProgressPct = Math.round(lo + (Number(rng()) || 0) * (hi - lo));
      const severity = pickWeighted(def.severityWeights, rng) || 'moderate';
      seq += 1;
      out.push({
        id: `EV-${def.type}-${seq}`,
        type: def.type,
        severity,
        triggerProgressPct: Math.max(1, Math.min(99, triggerProgressPct)),
        phase: pickPhase(def, triggerProgressPct, rng),
        fired: false,
        // Retained for diagnostics; not used for decisions.
        aircraftFleet: aircraftFleet || ''
      });
    }
  }

  out.sort((a, b) => a.triggerProgressPct - b.triggerProgressPct || a.type.localeCompare(b.type));
  return out;
}

export { getIocEventDefinition };
