/**
 * Noise abatement: the briefing before a flight and the check of the flight itself, for the airports
 * in data/noise-rules.js. Every check ends as MET, MISSED, EXCUSED or NOT_CHECKED. When the data does
 * not settle a rule, or a permission DispatchX cannot see may apply, the answer is NOT_CHECKED.
 *
 * Pure: no SimConnect and no clock; times come from the samples.
 */
import { NOISE_AIRPORTS, NOISE_CHECKS, NOISE_LIMITS as L } from '../data/noise-rules.js';

const NEAR_AIRPORT_M = 10000;
const ROLL_START_KT = 20;
const AIRBORNE_AGL_FT = 35;
const MAX_STEP_M = 900; // Farther between two samples means a gap or a jump.
const TRACK_TOLERANCE_DEG = 30;
const MAX_OFF_LINE_M = 300;
const BOUNCE_MS = 30000;
const REVERSE_ABOVE_KT = 40;
const M_PER_NM = 1852;
const FT_PER_M = 3.28084;
const RAD = Math.PI / 180;
// Turboprops, all below 34,000 kg: the 4 % climb is for jets only, and the curfew admits light ones.
const PROPELLER = /^(?:AT[4-7]|DH8|SF34|JS|B190|C208|PC12|BE|SW4|E120|F50|L410|D328$)/;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Offset from a to b in metres, east (x) and north (y). */
function offset(a, b) {
  return { x: (b.lon - a.lon) * 111320 * Math.cos(a.lat * RAD), y: (b.lat - a.lat) * 111195 };
}
const metres = (a, b) => {
  const { x, y } = offset(a, b);
  return Math.hypot(x, y);
};
const angleBetween = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

export function noiseAirportNear(point) {
  if (!finite(point?.lat) || !finite(point?.lon)) return null;
  return Object.keys(NOISE_AIRPORTS).find((icao) => metres(NOISE_AIRPORTS[icao], point) <= NEAR_AIRPORT_M) || null;
}

/** The runway used between two points of the ground run, or null when it is not clear. */
export function runwayUsed(icao, from, to) {
  const { x, y } = offset(from, to);
  if (Math.hypot(x, y) < 100) return null;
  const track = (Math.atan2(x, y) / RAD + 360) % 360;
  const aligned = (NOISE_AIRPORTS[icao]?.runways || []).filter((r) => angleBetween(r.track, track) <= TRACK_TOLERANCE_DEG);
  if (aligned.length === 1 && !aligned[0].line) return aligned[0].id;
  const offLine = (r) => {
    const p = offset(r.line, to);
    return Math.abs(p.x * Math.cos(r.track * RAD) - p.y * Math.sin(r.track * RAD));
  };
  const best = aligned.filter((r) => r.line).map((r) => ({ id: r.id, d: offLine(r) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= MAX_OFF_LINE_M ? best.id : null;
}

/** Local minutes after midnight, and whether it is Saturday or Sunday there. */
export function localTime(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const min = Number(get('hour')) * 60 + Number(get('minute'));
  return { min, weekend: ['Sat', 'Sun'].includes(get('weekday')), text: `${get('hour')}${get('minute')} local` };
}

const between = (min, from, to) => (from <= to ? min >= from && min < to : min >= from || min < to);
const H = (hhmm) => Math.floor(hhmm / 100) * 60 + (hhmm % 100);
const isCurfew = (min) => between(min, H(2300), H(600));

/**
 * Sydney's times and runways for one take-off or landing. Null when no restriction applies then.
 * `taxiMs` is when the aircraft first moved, which stands in for its taxi clearance.
 */
export function sydneyRule({ stage, ms, runway = null, otherIcao = '', aircraftType = '', taxiMs = null }) {
  const t = localTime(ms, NOISE_AIRPORTS.YSSY.timeZone);
  const takeoff = stage === 'departure';
  const what = `${takeoff ? 'Take-off' : 'Landing'} ${t.text}${runway ? `, runway ${runway}` : ''}`;
  const answer = (result, why) => ({ result, detail: `${what}: ${why}` });
  const allowed = takeoff ? ['16R', '16L'] : ['34L'];

  if (isCurfew(t.min)) {
    const only = takeoff ? '16R' : '34L';
    if (runway && runway !== only) return answer('MISSED', `only runway ${only} may be used during the curfew`);
    const intoCurfewMs = ((t.min - H(2300) + 1440) % 1440) * 60000;
    const taxiedBefore = takeoff && finite(taxiMs) && taxiMs < ms - intoCurfewMs;
    const international = Boolean(otherIcao) && !otherIcao.startsWith('Y');
    const lightProp = PROPELLER.test(aircraftType);
    const window = takeoff ? between(t.min, H(2300), H(2400)) : between(t.min, H(500), H(600));
    if (taxiedBefore || lightProp) {
      return runway ? answer('MET', taxiedBefore ? 'taxi began before the curfew' : 'light propeller aircraft are allowed') : answer('NOT_CHECKED', 'the runway used is not clear');
    }
    if (international && window) return answer('NOT_CHECKED', 'allowed only with an approved international slot');
    return answer('MISSED', 'this flight may not operate during the curfew');
  }
  const late = takeoff && between(t.min, H(2245), H(2300));
  const shoulder = t.weekend && (between(t.min, H(600), H(700)) || between(t.min, H(2200), H(2300)));
  if (!late && !shoulder) return null;
  if (!runway) return answer('NOT_CHECKED', 'the runway used is not clear');
  if (allowed.includes(runway)) return answer('MET', 'allowed runway');
  return late
    ? answer('MISSED', 'only runway 16L or 16R may be used')
    : answer('NOT_CHECKED', `runway ${allowed.join(' or ')} unless ATC named this one`);
}

const makeCheck = (code, stage, icao, result, detail, extra = {}) => ({
  code, stage, icao, label: NOISE_CHECKS[code].label, scored: NOISE_CHECKS[code].scored, result, detail, ...extra
});

const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

function normalise(sample) {
  const n1 = [num(sample.n1Pct1), num(sample.n1Pct2)].filter((v) => v !== null && v > 0);
  const trueAlt = num(sample.trueAltFt);
  return {
    ts: Number(sample.timestampMs) || 0,
    utcMs: num(sample.simUtcMs) ?? (Number(sample.timestampMs) || 0),
    lat: num(sample.lat),
    lon: num(sample.lon),
    aglFt: num(sample.aglFt) ?? 0,
    altFt: trueAlt ?? num(sample.altFt),
    altSource: trueAlt === null ? 'INDICATED' : 'TRUE',
    gsKt: num(sample.gsKt) ?? 0,
    onGround: Boolean(sample.onGround),
    flaps: num(sample.flapsIndex),
    n1: mean(n1),
    reverse: num(sample.reversePct),
    engines: typeof sample.eng1 === 'boolean' && typeof sample.eng2 === 'boolean' ? [sample.eng1, sample.eng2] : null,
    // Some versions of the sim give the code as read, others in its packed form.
    emergency: [7700, 0x7700].includes(num(sample.squawk))
  };
}

export class NoiseMonitor {
  constructor({ origIcao = '', destIcao = '', aircraftType = '' } = {}) {
    this.origIcao = String(origIcao).toUpperCase();
    this.destIcao = String(destIcao).toUpperCase();
    this.aircraftType = String(aircraftType).toUpperCase();
    this.prev = null;
    this.roll = null; // Last point before the aircraft accelerated for take-off.
    this.taxiMs = null;
    this.dep = null;
    this.descent = null;
    this.landing = null;
    this.bothRunning = false;
    this.auto = { departure: '', arrival: '' }; // Reasons found in the data.
    this.marked = { departure: false, arrival: false }; // Set by the pilot.
  }

  setExcused({ departure, arrival } = {}) {
    if (typeof departure === 'boolean') this.marked.departure = departure;
    if (typeof arrival === 'boolean') this.marked.arrival = arrival;
  }

  ingest(sample) {
    if (!sample || sample.paused || sample.demoMode) return;
    const s = normalise(sample);
    if (s.lat === null || s.lon === null || s.altFt === null) return;
    const step = this.prev ? metres(this.prev, s) : 0;
    const broken = Boolean(this.prev) && (step > MAX_STEP_M || s.altSource !== this.prev.altSource);

    if (!this.dep) this._beforeTakeoff(s, broken);
    else {
      this._emergencies(s);
      this._climb(s, step, broken);
      this._descend(s, step, broken);
      this._land(s, broken);
    }
    this.prev = s;
  }

  _beforeTakeoff(s, broken) {
    if (s.onGround) {
      if (this.taxiMs === null && s.gsKt > 3) this.taxiMs = s.utcMs;
      // Every slow sample starts the roll afresh, which also clears an earlier jump or gap.
      if (s.gsKt <= ROLL_START_KT || !this.roll) this.roll = { at: s, distM: 0, broken: false, last: s };
      else {
        this.roll.distM += metres(this.roll.last, s);
        this.roll.broken ||= broken;
        this.roll.last = s;
      }
      return;
    }
    if (this.roll) {
      this.roll.distM += metres(this.roll.last, s);
      this.roll.broken ||= broken;
      this.roll.last = s;
    }
    if (s.aglFt <= AIRBORNE_AGL_FT) return;
    // Armed in the air, there is no take-off to check; the arrival still counts.
    const icao = this.roll ? noiseAirportNear(this.roll.at) : null;
    this.dep = {
      icao,
      runway: icao ? runwayUsed(icao, this.roll.at, s) : null,
      utcMs: s.utcMs,
      baseFt: this.roll?.at.altFt ?? s.altFt,
      distM: this.roll?.distM ?? 0,
      broken: Boolean(this.roll?.broken),
      flaps: s.flaps,
      n1: s.n1,
      lastHeightFt: 0,
      lastDistM: 0,
      gate: null,
      climb: null,
      low: icao === 'VHHH' ? { open: true, thrustSince: null, thrustFt: null, flapFt: null, noN1: false, noFlaps: false } : null
    };
    this._emergencies(s);
    this._climb(s, 0, false);
  }

  _emergencies(s) {
    const stage = this._departureOpen() ? 'departure' : 'arrival';
    if (s.emergency) this.auto[stage] ||= 'emergency code 7700';
    if (s.engines) {
      if (s.engines[0] && s.engines[1]) this.bothRunning = true;
      else if (this.bothRunning && !s.onGround) this.auto[stage] ||= 'engine failure';
    }
    // A problem that starts on departure still counts on arrival.
    if (this.auto.departure) this.auto.arrival ||= this.auto.departure;
  }

  _departureOpen() {
    const d = this.dep;
    if (!d) return true;
    if (d.icao === 'EGLL') return !d.climb?.done;
    return Boolean(d.low?.open);
  }

  _climb(s, stepM, broken) {
    const d = this.dep;
    if (!d.icao || !this._departureOpen()) return;
    if (broken) d.broken = true;
    d.distM += stepM;
    const heightFt = s.altFt - d.baseFt;
    if (d.icao === 'EGLL') this._heathrowClimb(s, heightFt);
    if (d.low) this._lowClimb(s, heightFt);
    d.lastHeightFt = heightFt;
    d.lastDistM = d.distM;
  }

  _heathrowClimb(s, heightFt) {
    const d = this.dep;
    if (!d.gate) {
      if (d.distM < L.gateM) return;
      const span = d.distM - d.lastDistM;
      const f = span > 0 ? (L.gateM - d.lastDistM) / span : 1;
      d.gate = { heightFt: d.lastHeightFt + f * (heightFt - d.lastHeightFt) };
      d.climb = { done: false, missed: false, worstPct: null };
    }
    const c = d.climb;
    if (c.done) return;
    // Judged as the average since the 6.5 km point.
    const beyondFt = (d.distM - L.gateM) * FT_PER_M;
    const gainedFt = heightFt - d.gate.heightFt;
    if (gainedFt < beyondFt * L.gradient - L.gradientToleranceFt) {
      c.missed = true;
      const pct = (gainedFt / beyondFt) * 100;
      if (c.worstPct === null || pct < c.worstPct) c.worstPct = pct;
    }
    if (s.altFt >= L.gradientToFt) c.done = true;
  }

  _lowClimb(s, heightFt) {
    const d = this.dep;
    const low = d.low;
    if (!low.open) return;
    if (heightFt >= L.nadpFt - L.nadpToleranceFt) {
      low.open = false;
      return;
    }
    if (s.flaps === null || d.flaps === null) low.noFlaps = true;
    else if (s.flaps < d.flaps && low.flapFt === null) low.flapFt = heightFt;
    if (s.n1 === null || d.n1 === null || d.n1 < 50) low.noN1 = true;
    else if (s.n1 <= d.n1 - L.n1DropPct) {
      low.thrustSince ??= { ts: s.ts, heightFt };
      if (s.ts - low.thrustSince.ts >= L.n1DropMs) low.thrustFt ??= low.thrustSince.heightFt;
    } else low.thrustSince = null;
  }

  /** Level flight below 6,800 ft on the way in. */
  _descend(s, stepM, broken) {
    if (s.onGround) return;
    if (!this.descent) {
      if (this.prev && !this.prev.onGround && this.prev.altFt >= L.cdaBelowFt && s.altFt < L.cdaBelowFt) {
        this.descent = { distM: 0, points: [], longestM: 0, broken: false };
      } else return;
    }
    const d = this.descent;
    if (s.altFt > L.cdaBelowFt + 500) {
      this.descent = null; // Climbed away again.
      return;
    }
    if (broken) d.broken = true;
    d.distM += stepM;
    const last = d.points.at(-1);
    if (last && s.ts - last.ts < 1000) return;
    d.points.push({ ts: s.ts, distM: d.distM, altFt: s.altFt });
    // Keep the part that ends here and stays inside the band.
    let hi = -Infinity;
    let lo = Infinity;
    let from = d.points.length;
    while (from > 0) {
      const { altFt } = d.points[from - 1];
      hi = Math.max(hi, altFt);
      lo = Math.min(lo, altFt);
      if (hi - lo > L.cdaLevelBandFt) break;
      from -= 1;
    }
    d.points = d.points.slice(from);
    d.longestM = Math.max(d.longestM, d.distM - d.points[0].distM);
  }

  _land(s, broken) {
    const was = this.prev;
    if (was && !was.onGround && s.onGround) {
      // A bounce keeps the first contact.
      if (!this.landing || s.ts - this.landing.ts > BOUNCE_MS) {
        const icao = noiseAirportNear(s);
        this.landing = { ts: s.ts, utcMs: s.utcMs, icao, at: s, runway: null, broken, reverseSince: null, reverse: false, noReverse: false };
      }
      return;
    }
    const l = this.landing;
    if (!l?.icao || !s.onGround) return;
    if (!l.runway && s.gsKt > REVERSE_ABOVE_KT) l.runway = runwayUsed(l.icao, l.at, s);
    if (s.gsKt <= REVERSE_ABOVE_KT) return;
    if (s.reverse === null || s.n1 === null) l.noReverse = true;
    else if (s.reverse >= L.reverseOpenPct && s.n1 >= L.reverseN1Pct) {
      l.reverseSince ??= s.ts;
      if (s.ts - l.reverseSince >= L.reverseMs) l.reverse = true;
    } else l.reverseSince = null;
  }

  // ---------- report ----------

  _departureChecks() {
    const d = this.dep;
    if (!d?.icao) return [];
    const check = (code, ...rest) => makeCheck(code, 'departure', d.icao, ...rest);
    if (d.icao === 'YSSY') {
      const r = sydneyRule({ stage: 'departure', ms: d.utcMs, runway: d.runway, otherIcao: this.destIcao, aircraftType: this.aircraftType, taxiMs: this.taxiMs });
      return r ? [check('NOISE_CURFEW_DEP', r.result, r.detail)] : [];
    }
    const gap = 'the flight data has a gap';
    if (d.icao === 'EGLL') {
      const jet = !PROPELLER.test(this.aircraftType);
      if (d.broken || !d.gate) {
        const why = d.broken ? gap : 'the 6.5 km point was not reached';
        return [check('NOISE_1000FT', 'NOT_CHECKED', why), ...(jet ? [check('NOISE_CLIMB', 'NOT_CHECKED', why)] : [])];
      }
      const ft = Math.round(d.gate.heightFt);
      const out = [check('NOISE_1000FT', ft >= L.gateFt ? 'MET' : 'MISSED', `${ft} ft above the airport at 6.5 km`, { value: ft, limit: L.gateFt, unit: 'ft' })];
      if (!jet) return out;
      if (d.climb.missed) {
        const pct = Number(d.climb.worstPct.toFixed(1));
        out.push(check('NOISE_CLIMB', 'MISSED', `average climb fell to ${pct} %`));
      } else {
        out.push(d.climb.done ? check('NOISE_CLIMB', 'MET', 'at least 4 % on average') : check('NOISE_CLIMB', 'NOT_CHECKED', '4,000 ft was not reached'));
      }
      return out;
    }
    // Hong Kong: runway 07 only.
    if (d.runway === '25') return [];
    const judge = (code, atFt, missing, good, bad) => {
      if (!d.runway) return check(code, 'NOT_CHECKED', 'the runway used is not clear');
      if (d.broken) return check(code, 'NOT_CHECKED', gap);
      if (atFt !== null) return check(code, 'MISSED', `${bad} at about ${Math.round(atFt)} ft`, { value: Math.round(atFt), limit: L.nadpFt, unit: 'ft' });
      if (missing) return check(code, 'NOT_CHECKED', 'the aircraft does not give this data');
      if (d.low.open) return check(code, 'NOT_CHECKED', '800 ft was not reached');
      return check(code, 'MET', good);
    };
    return [
      judge('NOISE_THRUST', d.low.thrustFt, d.low.noN1, 'no early power reduction', 'power reduced'),
      judge('NOISE_FLAPS', d.low.flapFt, d.low.noFlaps, 'no early flap retraction', 'flaps moved')
    ];
  }

  _arrivalChecks() {
    const l = this.landing;
    if (!l?.icao) return [];
    const check = (code, ...rest) => makeCheck(code, 'arrival', l.icao, ...rest);
    const out = [];
    const { min, text } = localTime(l.utcMs, NOISE_AIRPORTS[l.icao].timeZone);
    if (l.icao === 'YSSY') {
      const r = sydneyRule({ stage: 'arrival', ms: l.utcMs, runway: l.runway, otherIcao: this.origIcao, aircraftType: this.aircraftType });
      if (r) out.push(check('NOISE_CURFEW_ARR', r.result, r.detail));
    }
    if (l.icao === 'EGLL') {
      const d = this.descent;
      if (!d || d.broken) out.push(check('NOISE_CDA', 'NOT_CHECKED', d ? 'the flight data has a gap' : 'no descent through 6,800 ft was seen'));
      else {
        const nm = d.longestM / M_PER_NM;
        out.push(check('NOISE_CDA', nm > L.cdaLevelNm ? 'MISSED' : 'MET', `longest level part below 6,800 ft: ${nm.toFixed(1)} NM`));
      }
    }
    const quiet = (l.icao === 'EGLL' && between(min, H(2330), H(600))) || (l.icao === 'YSSY' && isCurfew(min));
    if (quiet) {
      if (l.reverse) out.push(check('NOISE_REVERSE', 'MISSED', `reverse thrust above idle, ${text}`));
      else out.push(l.noReverse ? check('NOISE_REVERSE', 'NOT_CHECKED', 'the aircraft does not give this data') : check('NOISE_REVERSE', 'MET', `idle reverse or none, ${text}`));
    }
    return out;
  }

  /** `goAround`, `medical` and `diverted` come from the rest of the flight's record. */
  report({ goAround = false, medical = false, diverted = false } = {}) {
    const reason = {
      departure: this.auto.departure || (this.marked.departure ? 'marked by the pilot: ATC instruction or safety' : ''),
      arrival: this.auto.arrival || (medical ? 'medical emergency' : '') || (diverted ? 'diversion' : '')
        || (this.marked.arrival ? 'marked by the pilot: ATC instruction or safety' : '')
    };
    const checks = [...this._departureChecks(), ...this._arrivalChecks()].map((c) => {
      const why = reason[c.stage] || (c.code === 'NOISE_CDA' && goAround ? 'go-around' : '');
      return c.result === 'MISSED' && why ? { ...c, result: 'EXCUSED', detail: `${c.detail} (${why})` } : c;
    });
    return { version: 1, excused: { ...this.marked }, checks };
  }
}

export const createNoiseMonitor = (options) => new NoiseMonitor(options);

/** Missed rules as flight-data events: one CAUTION each, which is one point. Never reportable. */
export function noiseFdmEvents(report) {
  return (report?.checks || []).filter((c) => c.scored && c.result === 'MISSED').map((c) => ({
    id: `FDM-${c.code}-${c.stage}`,
    code: c.code,
    label: c.label,
    level: 'CAUTION',
    status: 'VALID',
    value: c.value,
    limit: c.limit,
    unit: c.unit || '',
    phase: c.stage === 'departure' ? 'CLIMB' : 'APPROACH',
    reasons: [`${c.icao}: ${c.detail}`],
    dataQuality: [],
    trace: null
  }));
}

/**
 * The rules to read before departure, with warnings for the planned times and runways.
 * `runways` maps an ICAO code to the runway the OFP plans.
 */
export function noiseBriefing({ origIcao = '', destIcao = '', depMs = null, arrMs = null, aircraftType = '', runways = {} } = {}) {
  const entry = (stage, icao, ms, otherIcao) => {
    const airport = NOISE_AIRPORTS[icao];
    if (!airport) return [];
    const runway = String(runways[icao] || '').toUpperCase() || null;
    const warnings = [];
    if (icao === 'YSSY' && finite(ms)) {
      const r = sydneyRule({ stage, ms, runway, otherIcao, aircraftType });
      if (r && r.result !== 'MET') warnings.push(`Planned ${r.detail[0].toLowerCase()}${r.detail.slice(1)}.`);
      // A flight planned shortly before the curfew has no room for a delay.
      else if (!r || !isCurfew(localTime(ms, airport.timeZone).min)) {
        if (isCurfew(localTime(ms + 30 * 60000, airport.timeZone).min)) warnings.push('Less than 30 minutes before the 2300 curfew: a delay may stop this flight.');
      }
    }
    return [{ stage, icao, name: airport.name, local: finite(ms) ? localTime(ms, airport.timeZone).text : '', runway, rules: airport[stage], warnings, source: airport.source }];
  };
  return [...entry('departure', origIcao, depMs, destIcao), ...entry('arrival', destIcao, arrMs, origIcao)];
}
