/**
 * Weather-aware ops events (pure helpers, no SimConnect here).
 *
 * The bridge reads the simulator's own ambient weather at the aircraft (wind, visibility, precipitation,
 * temperature, pressure) and hands the observation to these helpers. They grade it per weather scenario
 * and give bounded rate multipliers for the four tier-1 weather scenarios. The engine keeps every other
 * rule: the per-flight budget, caps, exclusions and the seeded rolls.
 *
 * Same Poisson-thinning scheme as the traffic feature: weather scenarios are armed at WEATHER_BOOST x
 * their budgeted rate and every event is thinned with probability multiplier / WEATHER_BOOST, so the
 * expected rate is exactly base x multiplier and an unknown picture gives the base rate.
 *   - departure-side events (any hook except ARRIVAL) are thinned at arm time from the origin picture;
 *   - arrival-hook events are thinned by the monitor when they come due, from the live conditions at
 *     the aircraft (near the destination by then).
 *
 * The simulator exposes mean wind, not gusts or lightning, so the "storm" and "cyclone" grades are
 * heuristics from rain, wind and cloud; they are labelled as the simulator's conditions, not a METAR.
 */

/** scenario id -> which condition grades it */
export const WEATHER_SCENARIOS = Object.freeze({
  WX_LOW_VIS_CAT23: 'visibility',
  WX_CROSSWIND_WINDSHEAR: 'wind',
  WX_THUNDERSTORM_CONVECTION: 'storm',
  WX_TYPHOON_CLOSURE: 'cyclone'
});

export const WEATHER_LEVELS = Object.freeze(['FAIR', 'MARGINAL', 'POOR', 'SEVERE']);

export const WEATHER_LEVEL_MULTIPLIER = Object.freeze({ FAIR: 0.4, MARGINAL: 1, POOR: 1.8, SEVERE: 3 });

/** Must be >= the largest level multiplier so the keep probability never exceeds 1. */
export const WEATHER_BOOST = 3;

/** Conditions older than this are not trusted for the late arrival decision. */
export const WEATHER_FRESH_MS = 60000;

const num = (v) => (typeof v === 'number' ? v : Number(v));
// null and '' coerce to 0 under Number(), which would read a missing SimVar as a real zero.
const finite = (v) => v != null && v !== '' && Number.isFinite(num(v));

// SimConnect AMBIENT PRECIP STATE is a mask: 2 none, 4 rain, 8 snow.
function precipFromMask(mask) {
  const m = Math.round(num(mask)) || 0;
  if (m & 8) return 'SNOW';
  if (m & 4) return 'RAIN';
  return 'NONE';
}

/**
 * Normalise a raw simulator reading. Returns null when it carries no usable wind or visibility.
 * @param {{windKt?:number, windDirDeg?:number, visM?:number, tempC?:number, precipMask?:number,
 *          precip?:string, pressureHpa?:number, inCloud?:boolean}} raw
 */
export function normalizeObservation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!finite(raw.windKt) && !finite(raw.visM)) return null;
  const precip = typeof raw.precip === 'string' ? raw.precip.toUpperCase() : precipFromMask(raw.precipMask);
  return {
    windKt: finite(raw.windKt) ? Math.max(0, num(raw.windKt)) : 0,
    windDirDeg: finite(raw.windDirDeg) ? ((Math.round(num(raw.windDirDeg)) % 360) + 360) % 360 : null,
    // MSFS reports very large visibility in clear air; treat anything unknown as unrestricted.
    visM: finite(raw.visM) ? Math.max(0, num(raw.visM)) : 99999,
    tempC: finite(raw.tempC) ? num(raw.tempC) : null,
    precip: ['RAIN', 'SNOW'].includes(precip) ? precip : 'NONE',
    pressureHpa: finite(raw.pressureHpa) && num(raw.pressureHpa) > 800 ? num(raw.pressureHpa) : null,
    inCloud: Boolean(raw.inCloud)
  };
}

const ordered = (value, bounds) => {
  // bounds: thresholds for SEVERE, POOR, MARGINAL, in the "worse" direction already resolved by caller
  if (value >= bounds[0]) return 'SEVERE';
  if (value >= bounds[1]) return 'POOR';
  if (value >= bounds[2]) return 'MARGINAL';
  return 'FAIR';
};

/** Grade one condition kind ('visibility' | 'wind' | 'storm' | 'cyclone'); null without a picture. */
export function weatherLevel(kind, obs) {
  if (!obs) return null;
  switch (kind) {
    case 'visibility':
      // Lower is worse: map to a "badness" score so the same ladder applies.
      if (obs.visM < 800) return 'SEVERE';
      if (obs.visM < 3000) return 'POOR';
      if (obs.visM < 8000) return 'MARGINAL';
      return 'FAIR';
    case 'wind':
      return ordered(obs.windKt, [30, 20, 10]);
    case 'storm': {
      if (obs.precip !== 'RAIN') return 'FAIR';
      if (obs.windKt >= 25) return 'SEVERE';
      if (obs.windKt >= 15 || obs.inCloud) return 'POOR';
      return 'MARGINAL';
    }
    case 'cyclone': {
      if (obs.precip === 'NONE') return obs.windKt >= 40 ? 'POOR' : 'FAIR';
      if (obs.windKt >= 40) return 'SEVERE';
      if (obs.windKt >= 30) return 'POOR';
      if (obs.windKt >= 20) return 'MARGINAL';
      return 'FAIR';
    }
    default:
      return null;
  }
}

export function levelMultiplier(level) {
  return level ? WEATHER_LEVEL_MULTIPLIER[level] ?? 1 : 1;
}

/** Rate multiplier for one weather scenario from an observation; 1 when unknown. */
export function weatherMultiplier(scenarioId, obs) {
  const kind = WEATHER_SCENARIOS[scenarioId];
  const level = kind ? weatherLevel(kind, obs) : null;
  return levelMultiplier(level);
}

/** Multipliers for every weather scenario, only when there is a usable picture. */
export function weatherMultipliers(obs) {
  const out = {};
  if (!obs) return out;
  for (const [scenarioId, kind] of Object.entries(WEATHER_SCENARIOS)) {
    out[scenarioId] = levelMultiplier(weatherLevel(kind, obs));
  }
  return out;
}

/** Keep probability for a boosted event; an unknown picture keeps the base rate (1 / boost). */
export function weatherKeepProbability(scenarioId, obs, boost = WEATHER_BOOST) {
  const b = boost > 1 ? boost : 1;
  if (!obs) return 1 / b;
  return Math.min(1, weatherMultiplier(scenarioId, obs) / b);
}

/** One-line IOC context, e.g. "SIM WX VHHH: WIND 270/18KT, VIS 3500M, RAIN, 24C, QNH 1009". */
export function weatherText(icao, obs) {
  if (!obs) return '';
  const where = icao ? ` ${String(icao).toUpperCase()}` : '';
  const wind = `${obs.windDirDeg != null ? String(obs.windDirDeg).padStart(3, '0') : 'VRB'}/${Math.round(obs.windKt)}KT`;
  const visRounded = Math.round(obs.visM / 50) * 50;
  const vis = visRounded >= 10000 ? 'VIS 10KM+' : `VIS ${visRounded}M`;
  const parts = [`WIND ${wind}`, vis];
  if (obs.precip !== 'NONE') parts.push(obs.precip);
  if (obs.tempC != null) parts.push(`${Math.round(obs.tempC)}C`);
  if (obs.pressureHpa != null) parts.push(`QNH ${Math.round(obs.pressureHpa)}`);
  return `SIM WX${where}: ${parts.join(', ')}`;
}
