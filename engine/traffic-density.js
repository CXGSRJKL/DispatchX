/**
 * Traffic-aware congestion (pure helpers, no SimConnect here).
 *
 * The bridge reads the aircraft MSFS knows about (default AI, FSLTL, BeyondATC, SayIntentions.AI or any
 * other injector) through SimConnect and hands the list to these helpers. They turn it into airport
 * busyness levels and bounded rate multipliers for the three congestion scenarios. The engine keeps
 * every other rule: the per-flight budget, caps, exclusions and the seeded rolls.
 *
 * Departure side (gate conflict, ATFM slot) is decided at arm time from the origin airport, through
 * the same rate-multiplier path the Jev layer uses, so the budget renormalises it and the expected
 * number of events per flight does not change. Arrival holding is decided late: the scheduler arms it
 * at ARRIVAL_BOOST x its budgeted rate and the monitor keeps it with probability
 * multiplier / ARRIVAL_BOOST once the destination is in SimConnect range (Poisson thinning), so its
 * expected rate is exactly base x multiplier and an unknown destination gives the base rate.
 */

export const TRAFFIC_SCENARIOS = Object.freeze({
  APT_GATE_CONFLICT: 'gate',
  ATC_ATFM_SLOT_DELAY: 'movement',
  ATC_HOLDING_CONGESTION: 'arrival'
});

export const TRAFFIC_LEVELS = Object.freeze(['QUIET', 'NORMAL', 'BUSY', 'VERY_BUSY']);

export const TRAFFIC_LEVEL_MULTIPLIER = Object.freeze({ QUIET: 0.4, NORMAL: 1, BUSY: 1.6, VERY_BUSY: 2.2 });

/** Must be >= the largest level multiplier so the keep probability never exceeds 1. */
export const ARRIVAL_BOOST = 2.2;

/** SimConnect's by-type request radius is capped at 200 km. */
export const TRAFFIC_RADIUS_M = 200000;

// Upper bounds (exclusive) of QUIET, NORMAL and BUSY; at or above the last bound is VERY_BUSY.
// Tuned for a busy injected hub (FSLTL at VHHH shows dozens parked) versus a regional field.
const THRESHOLDS = Object.freeze({
  gate: [5, 20, 45],
  movement: [2, 6, 12],
  arrival: [2, 5, 9]
});

const GROUND_PARKED_RADIUS_KM = 4;
const GROUND_MOVING_RADIUS_KM = 6;
const INBOUND_RADIUS_KM = 60;
const INBOUND_MAX_ALT_FT = 12000;
const MOVING_MIN_GS_KT = 3;

const num = (v) => (typeof v === 'number' ? v : Number(v));

export function haversineKm(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// null and '' coerce to 0 under Number(), which would put a missing coordinate at 0,0.
const present = (v) => v != null && v !== '' && Number.isFinite(num(v));

function validPoint(p) {
  return Boolean(p) && present(p.lat) && present(p.lon);
}

/**
 * Count the traffic at one airport.
 * @param {Array<{lat:number, lon:number, altFt?:number, onGround?:boolean, gsKt?:number}>} aircraft
 * @param {{lat:number, lon:number}} point airport reference point
 * @returns {{parked:number, moving:number, inbound:number, seen:number}|null} null when unusable
 */
export function summarizeAirportTraffic(aircraft, point) {
  if (!Array.isArray(aircraft) || !validPoint(point)) return null;
  const out = { parked: 0, moving: 0, inbound: 0, seen: 0 };
  for (const ac of aircraft) {
    if (!validPoint(ac)) continue;
    out.seen += 1;
    const km = haversineKm(point, ac);
    if (ac.onGround) {
      const gs = Number(ac.gsKt) || 0;
      if (gs < MOVING_MIN_GS_KT && km <= GROUND_PARKED_RADIUS_KM) out.parked += 1;
      else if (gs >= MOVING_MIN_GS_KT && km <= GROUND_MOVING_RADIUS_KM) out.moving += 1;
    } else if (km <= INBOUND_RADIUS_KM && (Number(ac.altFt) || 0) <= INBOUND_MAX_ALT_FT) {
      out.inbound += 1;
    }
  }
  return out;
}

function pressure(kind, summary) {
  if (kind === 'gate') return summary.parked;
  if (kind === 'movement') return summary.moving + summary.inbound;
  return summary.inbound;
}

/**
 * Busyness level for one kind of congestion, or null when there is no traffic picture at all.
 * Zero aircraft anywhere in range is treated as "no traffic data" (traffic off), not as QUIET, so a
 * pilot flying without AI traffic keeps today's behaviour.
 */
export function trafficLevel(kind, summary) {
  if (!summary || !(summary.seen > 0) || !THRESHOLDS[kind]) return null;
  const value = pressure(kind, summary);
  if (!Number.isFinite(value)) return null;
  const [quiet, normal, busy] = THRESHOLDS[kind];
  if (value < quiet) return 'QUIET';
  if (value < normal) return 'NORMAL';
  if (value < busy) return 'BUSY';
  return 'VERY_BUSY';
}

export function levelMultiplier(level) {
  return level ? TRAFFIC_LEVEL_MULTIPLIER[level] ?? 1 : 1;
}

/** Arm-time multipliers for the departure-side scenarios, from the origin airport's traffic. */
export function departureTrafficMultipliers(originSummary) {
  const out = {};
  for (const [scenarioId, kind] of Object.entries(TRAFFIC_SCENARIOS)) {
    if (kind === 'arrival') continue;
    const level = trafficLevel(kind, originSummary);
    if (level) out[scenarioId] = levelMultiplier(level);
  }
  return out;
}

/** Keep probability for a boosted arrival event; an unknown destination keeps the base rate. */
export function arrivalKeepProbability(destSummary, boost = ARRIVAL_BOOST) {
  const level = trafficLevel('arrival', destSummary);
  return Math.min(1, levelMultiplier(level) / boost);
}

/** Multiply two multiplier tables (e.g. Jev x traffic), clamped to the Jev bounds 0.25-3. */
export function combineMultipliers(a, b) {
  const clamp = (v) => Number(Math.min(3, Math.max(0.25, v)).toFixed(6));
  const out = {};
  for (const [id, value] of Object.entries(a || {})) {
    if (Number.isFinite(Number(value))) out[id] = clamp(Number(value));
  }
  for (const [id, value] of Object.entries(b || {})) {
    const factor = Number(value);
    if (value == null || !Number.isFinite(factor)) continue;
    out[id] = clamp((id in out ? out[id] : 1) * factor);
  }
  return out;
}

/** One-line IOC context, e.g. "TRAFFIC VHHH BUSY: 31 PARKED, 7 TAXIING, 6 INBOUND". */
export function trafficText(icao, kind, summary) {
  const level = trafficLevel(kind, summary);
  if (!level) return '';
  const where = icao ? ` ${String(icao).toUpperCase()}` : '';
  return `TRAFFIC${where} ${level.replace('_', ' ')}: ${summary.parked} PARKED, ${summary.moving} TAXIING, ${summary.inbound} INBOUND`;
}
