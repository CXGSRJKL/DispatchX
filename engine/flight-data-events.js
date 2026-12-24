/**
 * Flight-data monitoring (FDM) for one flight: a streaming detector fed the same telemetry the ACARS
 * tracker gets, producing airline-style flight-data events with CAUTION / WARNING levels.
 *
 * Ideas borrowed (as concepts only) from airline FDM event review:
 *  - every event keeps a short trace of its parameter around the onset, so the pilot can see it;
 *  - a data-quality check runs before an event counts: a paused sim, a time warp, a slew/teleport
 *    jump, a long telemetry gap or a one-sample spike make the event INDETERMINATE (shown, not scored);
 *  - the touchdown is the first air-to-ground contact, so a bounce never hides the first impact;
 *  - a score is never blank: VALID events score their points, INFO and RESOLVED events score 0.
 *
 * Pure: no SimConnect, no clock (timestamps come from the samples). Fields the aircraft or the demo
 * does not provide (g, pitch, flaps, gear, overspeed...) simply switch the matching check off.
 */

import { FDM_EVENT_TYPES, FDM_POINTS, fdmLimitsFor } from '../data/fdm-limits.js';

const BUFFER = 300; // ~60 s at the tracker's 5 Hz
const TRACE_PRE = 30;
const TRACE_POST = 10;
const DQ_WINDOW = 15;
const MAX_GAP_MS = 3000;
const SLEW_KT = 1000;
const BOUNCE_WINDOW_MS = 10000;
const LANDING_SETTLE_MS = 10000;
const ROTATION_WINDOW_MS = 3000;
const AIRBORNE_AGL_FT = 35;
const APPROACH_PHASES = new Set(['DESCENT', 'APPROACH', 'CRUISE']);

const UNITS = { vsFpm: 'fpm', gForce: 'g', pitchDeg: 'deg', bankDeg: 'deg', gsKt: 'kt', aglFt: 'ft', overspeed: 's', stallWarning: 's' };

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function optNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function optBool(v) {
  if (v === null || v === undefined) return null;
  return Boolean(v);
}

function distanceNm(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function headingDelta(a, b) {
  let d = b - a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/** Normalise one telemetry sample. */
function normalise(sample = {}, phase = null) {
  return {
    ts: Number(sample.timestampMs) || 0,
    phase: phase || sample.phase || null,
    lat: optNumber(sample.lat),
    lon: optNumber(sample.lon),
    aglFt: optNumber(sample.aglFt) ?? 0,
    vsFpm: optNumber(sample.vsFpm) ?? 0,
    gsKt: optNumber(sample.gsKt) ?? 0,
    hdgDeg: optNumber(sample.hdgDeg),
    onGround: Boolean(sample.onGround),
    paused: Boolean(sample.paused),
    simRate: optNumber(sample.simRate) ?? 1,
    gForce: optNumber(sample.gForce),
    pitchDeg: optNumber(sample.pitchDeg),
    bankDeg: optNumber(sample.bankDeg),
    flapsIndex: optNumber(sample.flapsIndex),
    flapsPositions: optNumber(sample.flapsPositions),
    gearDown: optBool(sample.gearDown),
    overspeed: optBool(sample.overspeed),
    stallWarning: optBool(sample.stallWarning),
    dq: []
  };
}

export class FdmMonitor {
  constructor({ aircraftType = '', limits = null } = {}) {
    this.aircraftType = aircraftType;
    this.limits = limits || fdmLimitsFor(aircraftType);
    this.buf = [];
    this.events = [];
    this.pending = [];
    this.seq = 0;
    this.pausedPending = false;
    this.airborneSeen = false;
    this.liftoff = null; // { ts, pitchMax }
    this.landing = null; // { firstTs, lastTouchTs, vsFpm, gMax, pitchMax, bounced, airborneAgain }
    this.lastTouchdownTs = null;
    this.approach = this._newApproach();
    this.sustain = {};
    this.episodes = {};
  }

  _newApproach() {
    // `descending` re-arms go-around detection only once a new descent has started, so the climb
    // after a go-around is not itself read as further go-arounds.
    return { gate1000: false, gate500: false, minAgl: Infinity, descending: false, eventIds: [] };
  }

  /** Feed one telemetry sample with the tracker's phase. Returns the events created by it. */
  ingest(sample, phase = null) {
    if (sample?.paused) {
      this.pausedPending = true;
      return [];
    }
    const s = normalise(sample, phase);
    const prev = this.buf.at(-1) || null;
    this._qualify(s, prev);
    this.buf.push(s);
    if (this.buf.length > BUFFER) this.buf.shift();
    this._feedTraces(s);

    const before = this.events.length;
    this._detectTakeoff(s, prev);
    this._detectLanding(s, prev);
    this._detectApproachGates(s, prev);
    this._detectGoAround(s);
    this._detectSustained(s);
    this._detectTaxi(s);
    if (!s.onGround && s.aglFt > AIRBORNE_AGL_FT) this.airborneSeen = true;
    return this.events.slice(before);
  }

  /** Close open checks and return the flight's FDM report. */
  finish() {
    if (this.landing) this._finaliseLanding();
    if (this.liftoff) this._finaliseRotation();
    for (const p of this.pending) this._closeTrace(p);
    this.pending = [];
    return buildFdmReport(this.events, { aircraftType: this.aircraftType });
  }

  snapshot() {
    return buildFdmReport(this.events, { aircraftType: this.aircraftType, provisional: true });
  }

  // ---------- data quality ----------

  _qualify(s, prev) {
    if (this.pausedPending) {
      s.dq.push('PAUSED');
      this.pausedPending = false;
    }
    if (s.simRate > 1.01 || s.simRate < 0.99) s.dq.push('SIM_RATE');
    if (prev) {
      const dt = s.ts - prev.ts;
      if (dt > MAX_GAP_MS) s.dq.push('DATA_GAP');
      if (dt > 0 && finite(s.lat) && finite(prev.lat) && finite(s.lon) && finite(prev.lon)) {
        const kt = distanceNm(prev, s) / (dt / 3600000);
        if (kt > SLEW_KT) s.dq.push('POSITION_JUMP');
      }
    }
  }

  _windowFlags() {
    const flags = new Set();
    for (const s of this.buf.slice(-DQ_WINDOW)) for (const f of s.dq) flags.add(f);
    return [...flags];
  }

  // ---------- events ----------

  _emit(code, { level, param, value, limit, s, reasons = [], spikeDelta = null }) {
    const type = FDM_EVENT_TYPES[code] || { label: code };
    const values = this.buf.slice(-TRACE_PRE).map((x) => (finite(x[param]) ? x[param] : null));
    const event = {
      id: `FDM-${code}-${(this.seq += 1)}`,
      code,
      label: type.label,
      level,
      status: 'VALID',
      param,
      unit: UNITS[param] || '',
      value: finite(value) ? Number(value.toFixed(2)) : value,
      limit,
      atMs: s.ts,
      phase: s.phase,
      aglFt: Math.round(s.aglFt),
      reasons,
      dataQuality: this._windowFlags(),
      trace: { param, values, onsetIndex: values.length - 1 }
    };
    if (event.dataQuality.length > 0) event.status = 'INDETERMINATE';
    this.events.push(event);
    this.pending.push({ event, left: TRACE_POST, spikeDelta });
    return event;
  }

  _upgrade(event, { level, value, limit }) {
    const rank = { INFO: 0, CAUTION: 1, WARNING: 2 };
    if (rank[level] > rank[event.level]) {
      event.level = level;
      event.limit = limit;
    }
    if (finite(value) && Math.abs(value) > Math.abs(Number(event.value) || 0)) event.value = Number(value.toFixed(2));
  }

  _feedTraces(s) {
    for (const p of this.pending) {
      if (p.left <= 0) continue;
      const v = s[p.event.param];
      p.event.trace.values.push(finite(v) ? v : null);
      p.left -= 1;
      if (p.left === 0) this._closeTrace(p);
    }
    this.pending = this.pending.filter((p) => p.left > 0);
  }

  /** One-sample spike check (only for parameters where a lone peak means bad data, e.g. pitch). */
  _closeTrace(p) {
    const { event, spikeDelta } = p;
    if (!spikeDelta || event.status !== 'VALID') return;
    const v = event.trace.values;
    const i = event.trace.onsetIndex;
    const [a, b, c] = [v[i - 1], v[i], v[i + 1]];
    if ([a, b, c].every(finite) && Math.abs(b - a) > spikeDelta && Math.abs(b - c) > spikeDelta && Math.abs(a - c) < spikeDelta / 2) {
      event.dataQuality = [...event.dataQuality, 'SPIKE'];
      event.status = 'INDETERMINATE';
    }
  }

  // ---------- takeoff rotation ----------

  _detectTakeoff(s, prev) {
    const inBounce = this.lastTouchdownTs !== null && s.ts - this.lastTouchdownTs < BOUNCE_WINDOW_MS;
    if (prev && prev.onGround && !s.onGround && !inBounce && !this.airborneSeen) {
      // Rotation: the tail can only strike while the main wheels are on the ground, so pitch after
      // lift-off (normally well above the strike angle) never counts.
      const rotation = this.buf.slice(-6).filter((x) => finite(x.pitchDeg) && x.onGround);
      const peak = rotation.reduce((best, x) => (!best || x.pitchDeg > best.pitchDeg ? x : best), null);
      this.liftoff = { ts: s.ts, peak };
    } else if (this.liftoff) {
      if (finite(s.pitchDeg) && s.onGround && (!this.liftoff.peak || s.pitchDeg > this.liftoff.peak.pitchDeg)) {
        this.liftoff.peak = s;
      }
      if (s.ts - this.liftoff.ts >= ROTATION_WINDOW_MS) this._finaliseRotation();
    }
  }

  _finaliseRotation() {
    const peak = this.liftoff?.peak;
    this.liftoff = null;
    this._pitchEvent(peak, 'ON TAKEOFF');
  }

  /** Tail-strike check at the sample with the highest pitch (trace and spike check centred on it). */
  _pitchEvent(peak, when) {
    if (!peak || !finite(peak.pitchDeg)) return;
    const pitch = peak.pitchDeg;
    const lim = this.limits.tailStrike;
    const level = pitch >= lim.warningDeg ? 'WARNING' : (pitch >= lim.cautionDeg ? 'CAUTION' : null);
    if (!level) return;
    this._emitAt(peak, 'TAIL_STRIKE_RISK', {
      level,
      param: 'pitchDeg',
      value: pitch,
      limit: level === 'WARNING' ? lim.warningDeg : lim.cautionDeg,
      spikeDelta: 4,
      reasons: [when]
    });
  }

  // ---------- landing ----------

  _detectLanding(s, prev) {
    const touch = prev && !prev.onGround && s.onGround && this.airborneSeen;
    if (touch) {
      const air = this.buf.slice(-4, -1).filter((x) => !x.onGround).map((x) => x.vsFpm);
      const vs = Math.min(s.vsFpm, ...air);
      const pitchPeak = this.buf.slice(-3).filter((x) => finite(x.pitchDeg)).reduce((best, x) => (!best || x.pitchDeg > best.pitchDeg ? x : best), null);
      if (this.landing && s.ts - this.landing.lastTouchTs < BOUNCE_WINDOW_MS) {
        this.landing.bounced = this.landing.airborneAgain || this.landing.bounced;
        this.landing.vsFpm = Math.min(this.landing.vsFpm, vs);
        this.landing.lastTouchTs = s.ts;
      } else {
        if (this.landing) this._finaliseLanding();
        this.landing = {
          firstTs: s.ts,
          lastTouchTs: s.ts,
          vsFpm: vs,
          gMax: finite(s.gForce) ? s.gForce : null,
          pitchPeak,
          bounced: false,
          airborneAgain: false,
          sample: s
        };
      }
      this.lastTouchdownTs = s.ts;
      this.approach = this._newApproach();
      return;
    }
    if (!this.landing) return;
    if (!s.onGround && s.aglFt > 5 && s.ts - this.landing.lastTouchTs < BOUNCE_WINDOW_MS) this.landing.airborneAgain = true;
    if (s.ts - this.landing.lastTouchTs <= 1500 && finite(s.gForce)) {
      this.landing.gMax = Math.max(this.landing.gMax ?? s.gForce, s.gForce);
    }
    if (s.onGround && s.ts - this.landing.lastTouchTs >= LANDING_SETTLE_MS) this._finaliseLanding();
  }

  _finaliseLanding() {
    const l = this.landing;
    this.landing = null;
    if (!l) return;
    const lim = this.limits.hardLanding;
    const sink = -l.vsFpm;
    const g = l.gMax;
    const warn = sink >= lim.warningFpm || (finite(g) && g >= lim.warningG);
    const caution = sink >= lim.cautionFpm || (finite(g) && g >= lim.cautionG);
    if (warn || caution) {
      const byG = finite(g) && g >= (warn ? lim.warningG : lim.cautionG) && sink < (warn ? lim.warningFpm : lim.cautionFpm);
      const event = this._emitAt(l.sample, 'HARD_LANDING', {
        level: warn ? 'WARNING' : 'CAUTION',
        param: byG ? 'gForce' : 'vsFpm',
        value: byG ? g : l.vsFpm,
        limit: byG ? (warn ? lim.warningG : lim.cautionG) : -(warn ? lim.warningFpm : lim.cautionFpm)
      });
      event.reasons = [`${Math.round(sink)} FPM`, ...(finite(g) ? [`${g.toFixed(2)} G`] : [])];
    }
    if (l.bounced) {
      this._emitAt(l.sample, 'BOUNCED_LANDING', { level: 'CAUTION', param: 'aglFt', value: 0, limit: null });
    }
    this._pitchEvent(l.pitchPeak, 'ON LANDING');
  }

  /** Emit using the buffer as it was at an earlier sample (the touchdown), for the trace. */
  _emitAt(sample, code, opts) {
    const idx = this.buf.lastIndexOf(sample);
    const saved = this.buf;
    if (idx >= 0) this.buf = saved.slice(0, idx + 1);
    const event = this._emit(code, { ...opts, s: sample });
    this.buf = saved;
    if (idx >= 0) {
      // Fill the post-onset trace straight from the samples already received.
      const pending = this.pending.at(-1);
      for (const x of saved.slice(idx + 1, idx + 1 + TRACE_POST)) {
        const v = x[event.param];
        event.trace.values.push(finite(v) ? v : null);
        pending.left -= 1;
      }
      if (pending.left <= 0) {
        this._closeTrace(pending);
        this.pending = this.pending.filter((p) => p !== pending);
      }
    }
    return event;
  }

  // ---------- stabilised approach ----------

  _detectApproachGates(s, prev) {
    if (!prev || s.onGround || !this.airborneSeen || !APPROACH_PHASES.has(s.phase) || s.vsFpm >= 0) return;
    for (const [gateFt, key, code, level] of [[1000, 'gate1000', 'UNSTABLE_APPROACH_1000', 'CAUTION'], [500, 'gate500', 'UNSTABLE_APPROACH_500', 'WARNING']]) {
      if (this.approach[key] || !(prev.aglFt > gateFt && s.aglFt <= gateFt)) continue;
      this.approach[key] = true;
      const reasons = [];
      if (s.gearDown === false) reasons.push('GEAR NOT DOWN');
      if (finite(s.flapsIndex) && finite(s.flapsPositions) && s.flapsPositions > 1 && s.flapsIndex < s.flapsPositions - 2) {
        reasons.push('FLAPS NOT IN LANDING CONFIGURATION');
      }
      const recent = this.buf.filter((x) => s.ts - x.ts <= 3000 && !x.onGround).map((x) => x.vsFpm);
      const avgVs = recent.reduce((sum, v) => sum + v, 0) / Math.max(1, recent.length);
      if (-avgVs > this.limits.stableApproach.maxSinkFpm) reasons.push(`SINK RATE ${Math.round(-avgVs)} FPM`);
      if (reasons.length > 0) {
        const event = this._emit(code, { level, param: 'vsFpm', value: avgVs, limit: -this.limits.stableApproach.maxSinkFpm, s, reasons });
        this.approach.eventIds.push(event.id);
      }
    }
  }

  _detectGoAround(s) {
    const lim = this.limits.goAround;
    if (s.onGround || !this.airborneSeen) return;
    if (APPROACH_PHASES.has(s.phase) && s.vsFpm < -300) this.approach.descending = true;
    if (this.approach.descending && APPROACH_PHASES.has(s.phase) && s.aglFt < lim.belowAglFt) {
      this.approach.minAgl = Math.min(this.approach.minAgl, s.aglFt);
    }
    if (finite(this.approach.minAgl) && s.aglFt > this.approach.minAgl + lim.climbFt && s.vsFpm > 300) {
      // A go-around from an unstable approach is the right call: those gate events stop counting.
      for (const event of this.events) {
        if (this.approach.eventIds.includes(event.id) && event.status === 'VALID') {
          event.status = 'RESOLVED';
          event.reasons = [...event.reasons, 'GO-AROUND FLOWN'];
        }
      }
      this._emit('GO_AROUND', { level: 'INFO', param: 'aglFt', value: this.approach.minAgl, limit: null, s });
      this.approach = this._newApproach();
    }
  }

  // ---------- sustained exceedances ----------

  /** True once `cond` has held for `seconds` (by sample time). */
  _held(key, cond, s, seconds) {
    if (!cond) {
      delete this.sustain[key];
      return false;
    }
    if (this.sustain[key] === undefined) this.sustain[key] = s.ts;
    return s.ts - this.sustain[key] >= seconds * 1000;
  }

  /** One event per episode; it upgrades to WARNING if the episode worsens. */
  _episode(code, active, s, { level, param, value, limit, spikeDelta = null }) {
    if (!active) {
      if (this.episodes[code]) delete this.episodes[code];
      return;
    }
    const open = this.episodes[code];
    if (open) this._upgrade(open, { level, value, limit });
    else this.episodes[code] = this._emit(code, { level, param, value, limit, s, spikeDelta });
  }

  _detectSustained(s) {
    const L = this.limits;
    const airborne = !s.onGround && this.airborneSeen;

    const lowAlt = airborne && s.aglFt < L.highSinkRate.belowAglFt && s.aglFt > 50;
    const sinkWarn = this._held('sinkWarn', lowAlt && -s.vsFpm >= L.highSinkRate.warningFpm, s, L.highSinkRate.sustainS);
    const sinkCaution = this._held('sinkCaution', lowAlt && -s.vsFpm >= L.highSinkRate.cautionFpm, s, L.highSinkRate.sustainS);
    if (sinkCaution || sinkWarn || this.episodes.HIGH_SINK_RATE) {
      this._episode('HIGH_SINK_RATE', sinkCaution || sinkWarn, s, {
        level: sinkWarn ? 'WARNING' : 'CAUTION',
        param: 'vsFpm',
        value: s.vsFpm,
        limit: -(sinkWarn ? L.highSinkRate.warningFpm : L.highSinkRate.cautionFpm)
      });
    }

    if (finite(s.bankDeg)) {
      const bank = Math.abs(s.bankDeg);
      const bankWarn = this._held('bankWarn', airborne && bank >= L.bank.warningDeg, s, L.bank.sustainS);
      const bankCaution = this._held('bankCaution', airborne && bank >= L.bank.cautionDeg, s, L.bank.sustainS);
      if (bankCaution || bankWarn || this.episodes.EXCESSIVE_BANK) {
        this._episode('EXCESSIVE_BANK', bankCaution || bankWarn, s, {
          level: bankWarn ? 'WARNING' : 'CAUTION',
          param: 'bankDeg',
          value: s.bankDeg,
          limit: bankWarn ? L.bank.warningDeg : L.bank.cautionDeg,
          spikeDelta: 15
        });
      }
    }

    if (s.overspeed !== null) {
      const on = Boolean(s.overspeed) && airborne;
      const long = this._held('overspeed', on, s, L.overspeed.warningAfterS);
      const started = this.sustain.overspeed;
      this._episode('OVERSPEED', on, s, {
        level: long ? 'WARNING' : 'CAUTION',
        param: 'overspeed',
        value: on && started !== undefined ? Number(((s.ts - started) / 1000).toFixed(1)) : 0,
        limit: L.overspeed.warningAfterS
      });
    }

    if (s.stallWarning !== null) {
      const stall = this._held('stall', Boolean(s.stallWarning) && airborne, s, L.stallWarning.minS);
      if (stall || this.episodes.STALL_WARNING) {
        this._episode('STALL_WARNING', stall, s, { level: 'WARNING', param: 'stallWarning', value: L.stallWarning.minS, limit: L.stallWarning.minS });
      }
    }
  }

  // ---------- taxi ----------

  _detectTaxi(s) {
    const L = this.limits.taxi;
    const prev = this.buf.at(-2);
    if (!s.onGround || !prev || !prev.onGround) {
      delete this.sustain.taxiTurn;
      delete this.sustain.taxiFast;
      return;
    }
    const rollout = this.lastTouchdownTs !== null && s.ts - this.lastTouchdownTs < L.afterTouchdownS * 1000;
    const dt = (s.ts - prev.ts) / 1000;
    const turnRate = dt > 0 && finite(s.hdgDeg) && finite(prev.hdgDeg) ? Math.abs(headingDelta(prev.hdgDeg, s.hdgDeg)) / dt : 0;
    const fastTurn = this._held('taxiTurn', !rollout && s.gsKt > L.turnSpeedKt && turnRate > L.turnRateDegS, s, 2);
    const fastStraight = this._held('taxiFast', s.phase === 'TAXI_IN' && !rollout && s.gsKt > L.straightSpeedKt, s, L.straightSustainS);
    const active = fastTurn || fastStraight;
    if (active || this.episodes.TAXI_SPEED) {
      this._episode('TAXI_SPEED', active, s, {
        level: 'CAUTION',
        param: 'gsKt',
        value: s.gsKt,
        limit: fastTurn ? L.turnSpeedKt : L.straightSpeedKt
      });
      if (active && this.episodes.TAXI_SPEED && fastTurn && !this.episodes.TAXI_SPEED.reasons.includes('FAST TURN')) {
        this.episodes.TAXI_SPEED.reasons.push('FAST TURN');
      }
    }
  }
}

export function createFdmMonitor(options = {}) {
  return new FdmMonitor(options);
}

/** Score and grade a list of FDM events. VALID events score; INFO, RESOLVED and INDETERMINATE score 0. */
export function buildFdmReport(events = [], { aircraftType = '', provisional = false } = {}) {
  const scored = (Array.isArray(events) ? events : []).map((e) => ({
    ...e,
    trace: e.trace ? { ...e.trace, values: [...(e.trace.values || [])] } : null,
    reasons: [...(e.reasons || [])],
    dataQuality: [...(e.dataQuality || [])],
    points: e.status === 'VALID' ? FDM_POINTS[e.level] ?? 0 : 0
  }));
  const valid = scored.filter((e) => e.status === 'VALID');
  const points = valid.reduce((sum, e) => sum + e.points, 0);
  const grade = valid.some((e) => e.level === 'WARNING')
    ? 'REPORTABLE'
    : (valid.some((e) => e.level === 'CAUTION') ? 'MINOR' : 'CLEAN');
  return {
    version: 1,
    aircraftType,
    provisional,
    grade,
    points,
    counts: {
      warning: valid.filter((e) => e.level === 'WARNING').length,
      caution: valid.filter((e) => e.level === 'CAUTION').length,
      indeterminate: scored.filter((e) => e.status === 'INDETERMINATE').length,
      resolved: scored.filter((e) => e.status === 'RESOLVED').length
    },
    events: scored
  };
}

/** Inspection defects a report requires (VALID WARNING events with an inspection code). */
export function fdmInspections(report) {
  const out = [];
  for (const e of report?.events || []) {
    if (e.status !== 'VALID' || e.level !== 'WARNING') continue;
    const code = FDM_EVENT_TYPES[e.code]?.inspectionCode;
    if (code && !out.some((x) => x.code === code)) out.push({ code, eventCode: e.code, eventId: e.id });
  }
  return out;
}

/** One-line PIREP remark, e.g. "FDM REPORTABLE (4 PTS): HARD LANDING W 712 FPM; UNSTABLE 1000 C". */
export function fdmSummaryText(report) {
  if (!report) return '';
  const parts = (report.events || [])
    .filter((e) => e.level !== 'INFO' || e.code === 'GO_AROUND')
    .map((e) => {
      const tag = e.status === 'VALID' ? e.level[0] : e.status.slice(0, 5);
      const value = finite(e.value) ? ` ${Math.round(Math.abs(e.value) * (e.unit === 'g' ? 100 : 1)) / (e.unit === 'g' ? 100 : 1)} ${e.unit.toUpperCase()}` : '';
      return `${e.label.toUpperCase()} ${tag}${value}`.trim();
    });
  return `FDM ${report.grade} (${report.points} PTS)${parts.length ? `: ${parts.join('; ')}` : ''}`;
}
