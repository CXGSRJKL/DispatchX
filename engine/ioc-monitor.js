/**
 * In-flight IOC monitor: consumes ACARS telemetry, fires scheduled events once, produces messages
 * and (optionally) the experimental fuel-leak tick. Pure apart from an injectable clock.
 */

import { makeMessage, markRead } from './ioc.js';
import { rankDiversionAirports, detectFuelDeviation, FuelLeakSimulator } from './diversion.js';
import { getIocEventDefinition } from '../data/ioc-events.js';
import { getOpsScenario } from '../data/ops-scenarios.js';
import { scheduleFlightEvents, normalizeIocEventFrequency } from './ioc-events.js';
import { rollOpsEffects } from './ops-events.js';
import { buildOpsEventMessage, opsMetaForEvent, sumOpsDelayMin } from './ops-execution.js';

const AIRBORNE_PHASES = new Set(['CLIMB', 'CRUISE', 'DESCENT', 'APPROACH']);
const DEFAULT_BURN_KG_PER_HR = 2400;

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function pointOf(ap) {
  return ap && Number.isFinite(ap.lat) && Number.isFinite(ap.lon) ? { lat: ap.lat, lon: ap.lon } : null;
}

export class IocFlightMonitor {
  constructor({ now = Date.now, maxSamples = 12 } = {}) {
    this._now = now;
    this.maxSamples = maxSamples;
    this._reset();
  }

  _reset() {
    this.armed = false;
    this.flight = null;
    this.airports = {};
    this.airportOps = {};
    this.settings = {};
    this.jev = null;
    this.traffic = null;
    this.trafficGate = null;
    this.weather = null;
    this.weatherGate = null;
    this.events = [];
    this.fired = [];
    this.messages = [];
    this.samples = [];
    this.leak = {
      stage: 0,
      simulator: new FuelLeakSimulator({ now: this._now }),
      thresholdKgPerHr: 400,
      expectedBurnKgPerHr: DEFAULT_BURN_KG_PER_HR
    };
    this._lastApplyKg = 0;
    this.opsDelayMin = 0;
  }

  arm({
    events = null,
    frequency = 'normal',
    flightHours = 2,
    flight = {},
    airports = {},
    airportOps = {},
    settings = {},
    rng = Math.random,
    jev = null,
    traffic = null,
    trafficGate = null,
    weather = null,
    weatherGate = null
  } = {}) {
    this._reset();
    this.armed = true;
    this.jev = jev && typeof jev === 'object' ? { ...jev } : null;
    this.traffic = traffic && typeof traffic === 'object' ? { ...traffic } : null;
    this.trafficGate = typeof trafficGate === 'function' ? trafficGate : null;
    this.weather = weather && typeof weather === 'object' ? { ...weather } : null;
    this.weatherGate = typeof weatherGate === 'function' ? weatherGate : null;
    this.flight = {
      profileId: flight.profileId || '',
      legId: flight.legId || '',
      flightNumber: flight.flightNumber || '',
      aircraftReg: flight.aircraftReg || '',
      orig: flight.orig || '',
      dest: flight.dest || '',
      origIcao: flight.origIcao || '',
      destIcao: flight.destIcao || '',
      dateStr: flight.dateStr || '',
      blockMin: num(flight.blockMin, 0),
      burnKgPerHr: num(flight.burnKgPerHr, DEFAULT_BURN_KG_PER_HR),
      flightHours: num(flightHours ?? (flight.blockMin ? flight.blockMin / 60 : 0), 2),
      altnIcao: flight.altnIcao || '',
      depGate: flight.depGate || '',
      aircraftType: flight.aircraftType || '',
      ftl: flight.ftl || null
    };
    this.airports = airports && typeof airports === 'object' ? airports : {};
    this.airportOps = airportOps && typeof airportOps === 'object' ? airportOps : {};
    this.settings = {
      iocEvents: normalizeIocEventFrequency(settings.iocEvents || frequency),
      applyFuelLeak: Boolean(settings.applyFuelLeak),
      allowUnknownOps: Boolean(settings.allowUnknownOps),
      minRunwayM: num(settings.minRunwayM, 1800),
      fuelBurnThresholdKgPerHr: num(settings.fuelBurnThresholdKgPerHr, 400)
    };
    this.events = Array.isArray(events)
      ? events.map((e) => ({ ...e, fired: Boolean(e.fired) }))
      : scheduleFlightEvents({
          rng,
          frequency: this.settings.iocEvents,
          flightHours: this.flight.flightHours,
          aircraftFleet: flight.aircraftFleet || ''
        });
    this.leak.expectedBurnKgPerHr = this.flight.burnKgPerHr || DEFAULT_BURN_KG_PER_HR;
    this.leak.thresholdKgPerHr = this.settings.fuelBurnThresholdKgPerHr;

    // Pre-departure ops scenarios are decided at arming and surfaced immediately; in-flight
    // scenarios stay queued for the IocFlightMonitor.ingest() path.
    for (const event of this.events) {
      if (!event.preDeparture || event.fired) continue;
      this._fire(event, { timestampMs: this._now(), progressPct: 0, phase: 'PREFLIGHT', onGround: true });
    }
    return this.getSnapshot();
  }

  disarm() {
    this._reset();
    return this.getSnapshot();
  }

  _destPoint() {
    const ap = this.airports?.[this.flight?.dest] || null;
    return pointOf(ap) || (Number.isFinite(this.flight?.destLat) && Number.isFinite(this.flight?.destLon)
      ? { lat: this.flight.destLat, lon: this.flight.destLon }
      : null);
  }

  _candidatesFor(sample, severity) {
    const def = getIocEventDefinition('MEDICAL');
    const share = Number(def?.diversionShare?.[severity]) || 0.5;
    return rankDiversionAirports({
      position: pointOf(sample),
      destination: this._destPoint(),
      fuelOnBoardKg: num(sample.fuelWeightKg),
      burnKgPerHr: this.flight?.burnKgPerHr || DEFAULT_BURN_KG_PER_HR,
      airports: this.airports,
      airportOps: this.airportOps,
      minRunwayM: this.settings.minRunwayM,
      allowUnknownOps: this.settings.allowUnknownOps,
      severity,
      diversionShare: share,
      maxCandidates: 3
    });
  }

  /** Nearest suitable airports ahead as message text, empty when there is none. */
  alternatesText(sample) {
    if (!this.armed) return '';
    return (this._candidatesFor(sample || {}, 'moderate').candidates || [])
      .slice(0, 3)
      .map((c) => `${c.icao} ${c.distNm} NM ETA ${Math.round(c.etaMin)} MIN`)
      .join('; ');
  }

  /** Add a message made elsewhere, such as a ground event, to this flight's inbox. */
  postMessage(message) {
    this.messages.push(message);
  }

  _medicalMessage(event, sample) {
    const ranking = this._candidatesFor(sample || {}, event.severity);
    const sev = String(event.severity || 'moderate').toLowerCase();
    const messageSeverity = sev === 'severe' ? 'CRITICAL' : sev === 'minor' ? 'ADVISORY' : 'WARNING';
    const best = ranking.divertTo;
    const destination = this.flight?.destIcao || this.flight?.dest || 'DESTINATION';
    const list = (ranking.candidates || [])
      .slice(0, 3)
      .map((c) => `${c.icao} ${c.distNm} NM ETA ${Math.round(c.etaMin)} MIN`)
      .join('; ');

    let title;
    let body;
    if (ranking.recommendation === 'DIVERT' && best) {
      title = `MEDICAL EMERGENCY — DIVERT ${best.icao}`;
      body = `MEDICAL EMERGENCY (${sev.toUpperCase()}). DIVERT TO ${best.icao} ${best.distNm} NM AHEAD, ETA ${Math.round(best.etaMin)} MIN. CANDIDATES: ${list || best.icao}. THE PILOT DECIDES.`;
    } else {
      title = 'MEDICAL EMERGENCY — CONTINUE';
      body = `MEDICAL EMERGENCY (${sev.toUpperCase()}). CONTINUE TO ${destination}, ETA ${Math.round(ranking.continueEtaMin ?? num(this.flight?.blockMin, 0))} MIN. ${list ? `SUITABLE ALTERNATES: ${list}.` : 'NO SUITABLE AIRPORT AHEAD.'} THE PILOT DECIDES.`;
    }

    return makeMessage({
      source: 'IOC',
      severity: messageSeverity,
      title,
      body,
      reg: this.flight?.aircraftReg || '',
      flight: this.flight?.flightNumber || '',
      dateStr: this.flight?.dateStr || '',
      kind: `MEDICAL:${event.id}`,
      key: `ioc:${this.flight?.flightNumber || 'FLIGHT'}:MEDICAL:${event.id}`,
      actions: messageSeverity === 'CRITICAL' ? [{ id: 'ack', label: 'Acknowledge', type: 'ACK' }] : []
    });
  }

  _fuelLeakStage1(event) {
    const fuel = this.samples.at(-1)?.fuelWeightKg;
    return makeMessage({
      source: 'IOC',
      severity: 'WARNING',
      title: `FUEL CHECK — ${this.flight?.aircraftReg || 'AIRCRAFT'}`,
      body: `FUEL CHECK: COMPARE FUEL ON BOARD${Number.isFinite(fuel) ? ` (${Math.round(fuel)} KG)` : ''} WITH THE FLIGHT PLAN. ADVISE IOC IF THE BURN IS HIGHER THAN PLANNED.`,
      reg: this.flight?.aircraftReg || '',
      flight: this.flight?.flightNumber || '',
      dateStr: this.flight?.dateStr || '',
      kind: `FUEL_LEAK_INFLIGHT:${event.id}:CHECK`,
      key: `ioc:${this.flight?.flightNumber || 'FLIGHT'}:FUEL_LEAK_INFLIGHT:${event.id}:CHECK`
    });
  }

  _fuelLeakStage2(event, sample) {
    const ranking = this._candidatesFor(sample || {}, 'severe');
    const list = (ranking.candidates || [])
      .slice(0, 3)
      .map((c) => `${c.icao} ${c.distNm} NM ETA ${Math.round(c.etaMin)} MIN`)
      .join('; ');
    return makeMessage({
      source: 'IOC',
      severity: 'CRITICAL',
      title: 'SUSPECTED FUEL LEAK — CONSIDER DIVERSION',
      body: `SUSPECTED FUEL LEAK: FUEL ON BOARD IS FALLING FASTER THAN PLANNED. CONSIDER DIVERSION. ${list ? `NEAREST SUITABLE: ${list}.` : 'NO SUITABLE AIRPORT AHEAD.'} THE PILOT DECIDES.`,
      reg: this.flight?.aircraftReg || '',
      flight: this.flight?.flightNumber || '',
      dateStr: this.flight?.dateStr || '',
      kind: `FUEL_LEAK_INFLIGHT:${event.id}:LEAK`,
      key: `ioc:${this.flight?.flightNumber || 'FLIGHT'}:FUEL_LEAK_INFLIGHT:${event.id}:LEAK`,
      actions: [{ id: 'ack', label: 'Acknowledge', type: 'ACK' }]
    });
  }

  /**
   * Thinning for late-decided traffic events: keep with the probability the bridge computes from the
   * destination's live traffic, compared against the event's pre-rolled `keepRoll`. Without a gate
   * function (or traffic) the keep probability is 1 / boost, which restores the base rate.
   */
  _passTrafficGate(event) {
    const gate = event.trafficGate;
    let verdict = null;
    try {
      verdict = this.trafficGate ? this.trafficGate(event) : null;
    } catch {
      verdict = null;
    }
    const boost = num(gate.boost, 1) > 1 ? num(gate.boost, 1) : 1;
    const keep = Number.isFinite(Number(verdict?.keepProbability))
      ? Math.max(0, Math.min(1, Number(verdict.keepProbability)))
      : 1 / boost;
    if (verdict?.traffic) event.traffic = { ...verdict.traffic };
    if (num(gate.keepRoll, 0) < keep) return true;
    event.suppressed = true;
    return false;
  }

  /** Same thinning for weather-boosted arrival events, from the live conditions at the aircraft. */
  _passWeatherGate(event) {
    const gate = event.weatherGate;
    let verdict = null;
    try {
      verdict = this.weatherGate ? this.weatherGate(event) : null;
    } catch {
      verdict = null;
    }
    const boost = num(gate.boost, 1) > 1 ? num(gate.boost, 1) : 1;
    const keep = Number.isFinite(Number(verdict?.keepProbability))
      ? Math.max(0, Math.min(1, Number(verdict.keepProbability)))
      : 1 / boost;
    if (verdict?.weather) event.weather = { ...verdict.weather };
    if (num(gate.keepRoll, 0) < keep) return true;
    event.suppressed = true;
    return false;
  }

  _fire(event, sample) {
    if (event.fired) return null;
    event.fired = true;
    const firedAtMs = num(sample?.timestampMs, this._now());
    const record = {
      ...event,
      fired: true,
      firedAtMs,
      firedProgressPct: num(sample?.progressPct, event.triggerProgressPct),
      firedPhase: sample?.phase || event.phase || null
    };
    this.fired.push(record);

    if (event.scenarioId) {
      const scenario = getOpsScenario(event.scenarioId);
      if (!scenario) return { event: record, messages: [] }; // unknown/tier-2/3 ids are ignored safely
      const ctx = {
        flight: this.flight,
        sample: sample || {},
        airports: this.airports,
        airportOps: this.airportOps,
        settings: this.settings,
        ftl: this.flight?.ftl,
        severity: event.severity
      };
      let message;
      if (event.scenarioId === 'MED_INFLIGHT_EMERGENCY') {
        message = this._medicalMessage(event, sample || {});
        const meta = opsMetaForEvent(event, ctx);
        if (meta) message.meta = meta;
      } else {
        message = buildOpsEventMessage(event, ctx);
      }
      this.opsDelayMin += sumOpsDelayMin(event.rolledEffects);
      if (!message) return { event: record, messages: [] };
      this.messages.push(message);
      return { event: record, messages: [message] };
    }

    if (event.type === 'MEDICAL') {
      const message = this._medicalMessage(event, sample);
      this.messages.push(message);
      return { event: record, messages: [message] };
    }

    if (event.type === 'FUEL_LEAK_INFLIGHT') {
      const def = getIocEventDefinition(event.type);
      const rate = num(def?.leakRateKgPerMin?.[event.severity], 6);
      this.leak.stage = Math.max(1, this.leak.stage);
      this.leak.simulator.start({ rateKgPerMin: rate, severity: event.severity, atMs: firedAtMs });
      const message = this._fuelLeakStage1(event);
      this.messages.push(message);
      return { event: record, messages: [message] };
    }

    return { event: record, messages: [] };
  }

  /**
   * Feed one telemetry sample (tracker telemetry extended with phase/progressPct).
   */
  ingest(sample = {}) {
    const ts = num(sample.timestampMs, this._now());
    const telemetry = {
      timestampMs: ts,
      lat: sample.lat,
      lon: sample.lon,
      fuelWeightKg: num(sample.fuelWeightKg, 0),
      onGround: Boolean(sample.onGround),
      phase: sample.phase || null,
      progressPct: num(sample.progressPct, 0)
    };
    if (Number.isFinite(telemetry.lat) && Number.isFinite(telemetry.lon)) {
      this.samples.push({
        timestampMs: ts,
        fuelWeightKg: telemetry.fuelWeightKg,
        progressPct: telemetry.progressPct,
        phase: telemetry.phase
      });
      if (this.samples.length > this.maxSamples) this.samples.shift();
    }

    const firedNow = [];
    const messagesNow = [];

    for (const event of this.events) {
      if (event.fired || event.suppressed) continue;
      const phaseOk = !event.phase || !telemetry.phase || AIRBORNE_PHASES.has(telemetry.phase);
      if (phaseOk && telemetry.progressPct >= num(event.triggerProgressPct, 0)) {
        if (event.trafficGate && !this._passTrafficGate(event)) continue;
        if (event.weatherGate && !this._passWeatherGate(event)) continue;
        const result = this._fire(event, telemetry);
        if (result) {
          firedNow.push(result.event);
          messagesNow.push(...result.messages);
        }
      }
    }

    // Staged fuel-leak escalation: once stage 1 has fired, look for a sustained deviation.
    if (this.leak.stage === 1) {
      const deviation = detectFuelDeviation({
        samples: this.samples,
        expectedBurnKgPerHr: this.leak.expectedBurnKgPerHr,
        thresholdKgPerHr: this.leak.thresholdKgPerHr,
        consecutiveSamples: 3
      });
      if (deviation.detected) {
        this.leak.stage = 2;
        const leakEvent = this.events.find((e) => e.type === 'FUEL_LEAK_INFLIGHT' && e.fired);
        if (leakEvent) {
          const message = this._fuelLeakStage2(leakEvent, telemetry);
          this.messages.push(message);
          messagesNow.push(message);
        }
      }
    }

    this._lastApplyKg = 0;
    if (this.leak.stage >= 1 && this.leak.simulator.isActive()) {
      this._lastApplyKg = this.leak.simulator.tick(ts);
    }

    return {
      fired: firedNow,
      messages: messagesNow,
      applyFuelLeakKg: this._lastApplyKg,
      applyFuelLeakEnabled: Boolean(this.settings.applyFuelLeak),
      state: this.getSnapshot()
    };
  }

  /** Practice/test path: force one event to fire immediately. */
  fireTestEvent({ type = 'MEDICAL', severity = 'severe', sample = null, effects = null } = {}) {
    const scenario = getOpsScenario(type);
    if (scenario) {
      const sev = ['minor', 'moderate', 'severe'].includes(severity) ? severity : 'moderate';
      const rolledEffects = effects || rollOpsEffects(scenario.effectsBySeverity?.[sev] || {}, () => 0.5);
      const event = {
        id: `TEST-OPS-${scenario.id}-${this.fired.length + 1}`,
        type: 'OPS_SCENARIO',
        scenarioId: scenario.id,
        title: scenario.title || scenario.id,
        severity: sev,
        hook: 'CRUISE',
        triggerProgressPct: num(sample?.progressPct, num(this.samples.at(-1)?.progressPct, 50)),
        phase: sample?.phase || 'CRUISE',
        preDeparture: false,
        fired: false,
        rolledEffects,
        rate: 0,
        rateBasis: scenario.rateBasis || 'UNKNOWN',
        implementationTier: scenario.implementationTier,
        pilotDecisions: (scenario.pilotDecisions || []).map((d) => ({ ...d }))
      };
      this.events.push(event);
      const useSample = sample || this.samples.at(-1) || { timestampMs: this._now(), progressPct: 50, phase: 'CRUISE' };
      const result = this._fire(event, useSample);
      return result || { event, messages: [] };
    }

    const def = getIocEventDefinition(type);
    if (!def) return null;
    const sev = ['minor', 'moderate', 'severe'].includes(severity) ? severity : 'moderate';
    const event = {
      id: `TEST-${def.type}-${this.fired.length + 1}`,
      type: def.type,
      severity: sev,
      triggerProgressPct: num(sample?.progressPct, num(this.samples.at(-1)?.progressPct, 50)),
      phase: sample?.phase || 'CRUISE',
      fired: false,
      test: true
    };
    this.events.push(event);
    const useSample = sample || this.samples.at(-1) || { timestampMs: this._now(), progressPct: 50, phase: 'CRUISE' };
    const result = this._fire(event, useSample);
    return result || { event, messages: [] };
  }

  ack(ids) {
    this.messages = markRead(this.messages, ids);
    return this.getSnapshot();
  }

  getSnapshot() {
    return {
      armed: this.armed,
      flight: this.flight ? { ...this.flight } : null,
      events: this.events.map((e) => ({ ...e })),
      fired: this.fired.map((e) => ({ ...e })),
      messages: this.messages.map((m) => ({ ...m })),
      leak: {
        stage: this.leak.stage,
        simulator: this.leak.simulator.getSnapshot(),
        expectedBurnKgPerHr: this.leak.expectedBurnKgPerHr,
        thresholdKgPerHr: this.leak.thresholdKgPerHr
      },
      opsDelayMin: this.opsDelayMin,
      applyFuelLeakEnabled: Boolean(this.settings.applyFuelLeak),
      lastApplyFuelLeakKg: this._lastApplyKg,
      jev: this.jev ? { ...this.jev } : null,
      traffic: this.traffic ? { ...this.traffic } : null,
      weather: this.weather ? { ...this.weather } : null
    };
  }
}
