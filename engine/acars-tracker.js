/**
 * Real-Time ACARS OOOI Flight State Machine
 * Processes MSFS 2024 SimConnect (or Demo) telemetry ticks and automatically detects
 * OUT, OFF, ON (with pre-contact touchdown VS capture), and IN (engine shutdown at gate),
 * producing a complete PIREP for the armed airline profile.
 *
 * Airport coordinates come from the `airports` map supplied when arming (the active profile's
 * airports), so the tracker itself is airline-agnostic.
 */

import { calcDistanceAndBearing } from './loadsheet.js';
import { buildFdmReport, createFdmMonitor, fdmSummaryText } from './flight-data-events.js';
import { createNoiseMonitor, noiseFdmEvents } from './noise-monitor.js';

/** Light FDM view for live snapshots (no traces). */
function fdmLight(report) {
  if (!report) return null;
  return {
    grade: report.grade,
    points: report.points,
    provisional: report.provisional,
    counts: { ...report.counts },
    events: report.events.map((e) => ({ id: e.id, code: e.code, label: e.label, level: e.level, status: e.status, value: e.value, unit: e.unit }))
  };
}

export const ACARS_PHASES = {
  IDLE: 'IDLE',
  PREFLIGHT: 'PREFLIGHT',
  TAXI_OUT: 'TAXI_OUT',
  CLIMB: 'CLIMB',
  CRUISE: 'CRUISE',
  DESCENT: 'DESCENT',
  APPROACH: 'APPROACH',
  TAXI_IN: 'TAXI_IN',
  ON_BLOCKS: 'ON_BLOCKS'
};

const AIRBORNE_PHASES = new Set([
  ACARS_PHASES.CLIMB,
  ACARS_PHASES.CRUISE,
  ACARS_PHASES.DESCENT,
  ACARS_PHASES.APPROACH
]);

function formatUtcZ(ms) {
  if (!ms) return '--:--Z';
  const dt = new Date(ms);
  return `${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}Z`;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function findNearestAirport(lat, lon, maxRangeNm = 25, airports = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let best = null;
  let bestDist = Infinity;
  const pt = { lat, lon };
  for (const ap of Object.values(airports)) {
    const { distanceNm } = calcDistanceAndBearing(pt, ap);
    if (distanceNm < bestDist) {
      bestDist = distanceNm;
      best = ap;
    }
  }
  if (!best || bestDist > maxRangeNm) return null;
  return { iata: best.iata, icao: best.icao, city: best.city, distanceNm: bestDist };
}

export class AcarsFlightTracker {
  constructor() {
    this._resetState();
  }

  _resetState() {
    this.armedFlight = null;
    this.airportDb = {};
    this._resolveDb = {};
    this.diversionCandidates = [];
    this.scheduledIocEvents = [];
    this.firedIocEvents = [];
    this.tankerFuelKg = 0;
    this.tankerSavingUsd = 0;
    this.opsDelayMin = 0;
    this.phase = ACARS_PHASES.IDLE;
    this.oooi = {
      outMs: null, outIso: null,
      offMs: null, offIso: null,
      onMs: null, onIso: null,
      inMs: null, inIso: null
    };
    this.fuel = {
      outKg: null,
      offKg: null,
      onKg: null,
      inKg: null
    };
    this.telemetry = null;
    this.maxAltFt = 0;
    this.maxGsKt = 0;
    this.maxSimRate = 1;
    this.landingRateFpm = null;
    this.landingDistFromDestNm = null;
    this.landedAtDestination = false;
    this.completedPirep = null;
    this._airborneDebounce = 0;
    this._recentAirVs = [];
    this._bounceVs = [];
    this.fdm = null;
    this.fdmReport = null;
    this.noise = null;
    this.noiseReport = null;
  }

  arm(flightContext) {
    this._resetState();
    this.airportDb = flightContext.airports && typeof flightContext.airports === 'object' ? flightContext.airports : {};
    this.diversionCandidates = Array.isArray(flightContext.diversionCandidates)
      ? flightContext.diversionCandidates.filter((c) => c && c.icao && Number.isFinite(c.lat) && Number.isFinite(c.lon))
      : [];
    // Profile airports plus explicitly armed diversion candidates, so an actual landing can be
    // resolved within 25 nm against either set.
    this._resolveDb = { ...this.airportDb };
    this.diversionCandidates.forEach((c, i) => {
      const key = c.iata && this._resolveDb[c.iata] ? `CAND-${i}` : (c.iata || `CAND-${i}`);
      this._resolveDb[key] = c;
    });
    this.scheduledIocEvents = Array.isArray(flightContext.iocEvents) ? flightContext.iocEvents.map((e) => ({ ...e })) : [];
    this.tankerFuelKg = Math.max(0, Number(flightContext.tankerFuelKg) || 0);
    this.tankerSavingUsd = Math.max(0, Number(flightContext.tankerSavingUsd) || 0);
    this.opsDelayMin = Math.max(0, Math.round(Number(flightContext.opsDelayMin) || 0));
    const db = this.airportDb;
    this.armedFlight = {
      profileId: flightContext.profileId || '',
      legId: flightContext.legId || '',
      flightNumber: flightContext.flightNumber || 'XX000',
      orig: flightContext.orig || '',
      origIcao: flightContext.origIcao || db[flightContext.orig]?.icao || '',
      dest: flightContext.dest || '',
      destIcao: flightContext.destIcao || db[flightContext.dest]?.icao || '',
      scheduledBlockMin: Number(flightContext.scheduledBlockMin) || 110,
      aircraftReg: flightContext.aircraftReg || '',
      variantCode: flightContext.variantCode || '',
      paxCount: Number(flightContext.paxCount) || 0,
      freightKg: Number(flightContext.freightKg) || 0,
      loadFactorPct: Number(flightContext.loadFactorPct) || 0,
      dateStr: flightContext.dateStr || new Date().toISOString().slice(0, 10)
    };
    this.fdm = createFdmMonitor({ aircraftType: flightContext.aircraftType || '' });
    this.noise = createNoiseMonitor({
      origIcao: this.armedFlight.origIcao,
      destIcao: this.armedFlight.destIcao,
      aircraftType: flightContext.aircraftType || ''
    });
    this.phase = ACARS_PHASES.PREFLIGHT;
    return this.getSnapshot();
  }

  disarm() {
    this._resetState();
    return this.getSnapshot();
  }

  /** The bridge hands the scheduled IOC events to the tracker so the PIREP can report outcomes. */
  setIocSchedule(events) {
    this.scheduledIocEvents = Array.isArray(events) ? events.map((e) => ({ ...e })) : [];
    return this.getSnapshot();
  }

  /** Record an IOC event that actually fired (medical, leak, ...). */
  noteIocEvent(event) {
    if (!event || (!event.type && !event.scenarioId)) return;
    const firedType = event.scenarioId || event.type;
    const id = event.id || `${firedType}-${this.firedIocEvents.length + 1}`;
    if (this.firedIocEvents.some((e) => (e.id || '') === id)) return;
    this.firedIocEvents.push({
      id,
      type: firedType,
      scenarioId: event.scenarioId || null,
      severity: event.severity || 'moderate',
      firedAtMs: Number(event.firedAtMs) || null
    });
  }

  /** Ops-scenario delay minutes accumulated by the IOC monitor for the flight record. */
  setOpsDelayMin(minutes) {
    this.opsDelayMin = Math.max(0, Math.round(Number(minutes) || 0));
    return this.getSnapshot();
  }

  _pickTouchdownRate(currentVs) {
    const candidates = [];
    if (Number.isFinite(currentVs) && currentVs < -10) candidates.push(currentVs);
    const tail = this._recentAirVs.slice(-2);
    for (const v of tail) {
      if (Number.isFinite(v) && v < -10) candidates.push(v);
    }
    if (candidates.length === 0) return -120;
    const mostNegative = Math.min(...candidates);
    return Math.round(clamp(mostNegative, -1800, -30));
  }

  /** The pilot marks a stage as flown under an ATC instruction or for safety, so nothing is scored there. */
  setNoiseExcused(stages) {
    this.noise?.setExcused(stages);
    return this.getSnapshot();
  }

  /** Feed one telemetry tick: OOOI state machine first, then flight-data monitoring. */
  ingestTelemetry(sample) {
    const phaseBefore = this.phase;
    const result = this._ingestCore(sample);
    const tracking = this.fdm && this.armedFlight && phaseBefore !== ACARS_PHASES.IDLE && phaseBefore !== ACARS_PHASES.ON_BLOCKS;
    if (tracking) {
      this.fdm.ingest(sample, this.phase);
      this.noise.ingest(sample);
    }
    if (result.justCompletedPirep && this.fdm) {
      const pirep = result.justCompletedPirep;
      const flown = this.fdm.finish();
      this.noiseReport = this.noise.report({
        goAround: flown.events.some((e) => e.code === 'GO_AROUND'),
        medical: this.firedIocEvents.some((e) => e.type === 'MEDICAL' || e.type === 'MED_INFLIGHT_EMERGENCY'),
        diverted: pirep.diverted
      });
      const report = {
        ...buildFdmReport([...flown.events, ...noiseFdmEvents(this.noiseReport)], { aircraftType: flown.aircraftType }),
        noise: this.noiseReport.checks
      };
      this.fdmReport = report;
      pirep.fdm = report;
      pirep.remarks = `${pirep.remarks} · ${fdmSummaryText(report)}`;
      this.completedPirep = pirep;
      return { state: this.getSnapshot(), justCompletedPirep: pirep };
    }
    if (tracking) result.state = this.getSnapshot();
    return result;
  }

  _ingestCore(sample) {
    const ts = Number(sample.timestampMs) || Date.now();
    const iso = new Date(ts).toISOString();
    const lat = Number(sample.lat) || 0;
    const lon = Number(sample.lon) || 0;
    const altFt = Math.round(Number(sample.altFt) || 0);
    const aglFt = Math.round(Number(sample.aglFt) || 0);
    const gsKt = Math.round(Number(sample.gsKt) || 0);
    const iasKt = Math.round(Number(sample.iasKt) || 0);
    const vsFpm = Math.round(Number(sample.vsFpm) || 0);
    const hdgDeg = Math.round(Number(sample.hdgDeg) || 0);
    const onGround = Boolean(sample.onGround);
    const parkingBrake = Boolean(sample.parkingBrake);
    const enginesRunning = Boolean(sample.enginesRunning);
    const fuelWeightKg = Math.max(0, Math.round(Number(sample.fuelWeightKg) || 0));
    const simRate = Number(sample.simRate) || 1;
    const paused = Boolean(sample.paused);

    let distFromOrigNm = null;
    let distToDestNm = null;
    let totalDistNm = null;
    let progressPct = 0;

    if (this.armedFlight && Number.isFinite(lat) && Number.isFinite(lon)) {
      const origAp = this.airportDb[this.armedFlight.orig];
      const destAp = this.airportDb[this.armedFlight.dest];
      if (origAp && destAp) {
        totalDistNm = Math.max(1, calcDistanceAndBearing(origAp, destAp).distanceNm);
        distFromOrigNm = calcDistanceAndBearing(origAp, { lat, lon }).distanceNm;
        distToDestNm = calcDistanceAndBearing({ lat, lon }, destAp).distanceNm;
        progressPct = clamp(Math.round(((totalDistNm - distToDestNm) / totalDistNm) * 100), 0, 100);
      }
    }

    const nearestAirport = findNearestAirport(lat, lon, 25, this._resolveDb);

    this.telemetry = {
      timestampMs: ts,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
      altFt,
      aglFt,
      gsKt,
      iasKt,
      vsFpm,
      hdgDeg,
      onGround,
      parkingBrake,
      enginesRunning,
      fuelWeightKg,
      aircraftTitle: sample.aircraftTitle || '',
      simRate,
      paused,
      distFromOrigNm,
      distToDestNm,
      totalDistNm,
      progressPct,
      nearestAirport
    };

    if (!this.armedFlight || this.phase === ACARS_PHASES.IDLE || this.phase === ACARS_PHASES.ON_BLOCKS || paused) {
      return { state: this.getSnapshot(), justCompletedPirep: null };
    }

    // 1. OUT detection: PREFLIGHT -> TAXI_OUT
    if (this.phase === ACARS_PHASES.PREFLIGHT) {
      if (enginesRunning && (!parkingBrake || gsKt > 3)) {
        this.phase = ACARS_PHASES.TAXI_OUT;
        this.oooi.outMs = ts;
        this.oooi.outIso = iso;
        this.fuel.outKg = fuelWeightKg;
      }
    }

    // 2. OFF detection: PREFLIGHT or TAXI_OUT -> CLIMB (2-tick airborne debounce)
    if (this.phase === ACARS_PHASES.PREFLIGHT || this.phase === ACARS_PHASES.TAXI_OUT) {
      if (!onGround && aglFt > 35) {
        this._airborneDebounce += 1;
        this._recentAirVs.push(vsFpm);
        if (this._recentAirVs.length > 4) this._recentAirVs.shift();

        if (this._airborneDebounce >= 2) {
          if (this.oooi.outMs === null) {
            this.oooi.outMs = ts;
            this.oooi.outIso = iso;
            this.fuel.outKg = fuelWeightKg;
          }
          this.phase = ACARS_PHASES.CLIMB;
          this.oooi.offMs = ts;
          this.oooi.offIso = iso;
          this.fuel.offKg = fuelWeightKg;
          this.maxAltFt = Math.max(this.maxAltFt, altFt);
          this.maxGsKt = Math.max(this.maxGsKt, gsKt);
          this.maxSimRate = Math.max(this.maxSimRate, simRate);
        }
      } else {
        this._airborneDebounce = 0;
      }
      return { state: this.getSnapshot(), justCompletedPirep: null };
    }

    // 3. Airborne phases & ON (touchdown) detection
    if (AIRBORNE_PHASES.has(this.phase)) {
      if (!onGround) {
        this._recentAirVs.push(vsFpm);
        if (this._recentAirVs.length > 4) this._recentAirVs.shift();
        this.maxAltFt = Math.max(this.maxAltFt, altFt);
        this.maxGsKt = Math.max(this.maxGsKt, gsKt);
        this.maxSimRate = Math.max(this.maxSimRate, simRate);

        if (distToDestNm !== null && distToDestNm < 25 && aglFt < 4500 && (this.phase === ACARS_PHASES.DESCENT || this.phase === ACARS_PHASES.CRUISE || this.maxAltFt > 2500)) {
          this.phase = ACARS_PHASES.APPROACH;
        } else if (this.phase !== ACARS_PHASES.APPROACH && (this.maxAltFt - altFt) > 1200 && vsFpm < -350) {
          this.phase = ACARS_PHASES.DESCENT;
        } else if ((this.phase === ACARS_PHASES.CLIMB || this.phase === ACARS_PHASES.DESCENT) && altFt >= 14000 && Math.abs(vsFpm) < 350) {
          this.phase = ACARS_PHASES.CRUISE;
        }
        return { state: this.getSnapshot(), justCompletedPirep: null };
      }

      // Touchdown!
      if (this.oooi.offMs !== null) {
        this.landingRateFpm = this._pickTouchdownRate(vsFpm);
        this.oooi.onMs = ts;
        this.oooi.onIso = iso;
        this.fuel.onKg = fuelWeightKg;
        this.landingDistFromDestNm = distToDestNm;
        this.landedAtDestination = distToDestNm !== null ? distToDestNm <= 6 : false;
        this.phase = ACARS_PHASES.TAXI_IN;
        this._bounceVs = [];
      }
      return { state: this.getSnapshot(), justCompletedPirep: null };
    }

    // 4. TAXI_IN (with bounce tolerance) -> ON_BLOCKS (engines off + stationary)
    if (this.phase === ACARS_PHASES.TAXI_IN) {
      if (!onGround && aglFt < 50 && this.oooi.onMs !== null && (ts - this.oooi.onMs) <= 12000) {
        if (vsFpm < -10) this._bounceVs.push(vsFpm);
        return { state: this.getSnapshot(), justCompletedPirep: null };
      }

      if (onGround && this._bounceVs.length > 0) {
        const firmer = Math.min(...this._bounceVs);
        if (firmer < this.landingRateFpm) {
          this.landingRateFpm = Math.round(clamp(firmer, -1800, -30));
        }
        this._bounceVs = [];
      }

      if (onGround && gsKt < 2 && !enginesRunning) {
        this.oooi.inMs = ts;
        this.oooi.inIso = iso;
        this.fuel.inKg = fuelWeightKg;
        this.phase = ACARS_PHASES.ON_BLOCKS;

        const actualBlockMin = sample.overrideBlockMin
          ? Math.max(1, Math.round(Number(sample.overrideBlockMin)))
          : Math.max(1, Math.round((ts - this.oooi.outMs) / 60000));
        const airTimeMin = Math.max(1, Math.round((this.oooi.onMs - this.oooi.offMs) / 60000));
        const fuelBurnKg = Math.max(0, (this.fuel.outKg ?? fuelWeightKg) - fuelWeightKg);
        const diverted = !this.landedAtDestination;
        const firedTypes = this.firedIocEvents.map((e) => e.type);
        const medicalType = firedTypes.find((t) => t === 'MEDICAL' || t === 'MED_INFLIGHT_EMERGENCY');
        const divertReason = diverted && firedTypes.length > 0 ? (medicalType || firedTypes[0]) : null;
        const medicalDiversion = divertReason === 'MEDICAL' || divertReason === 'MED_INFLIGHT_EMERGENCY';
        const onTime = (actualBlockMin <= this.armedFlight.scheduledBlockMin + 15) && !medicalDiversion;
        const iocEvents = (this.scheduledIocEvents.length > 0 ? this.scheduledIocEvents : this.firedIocEvents).map((e) => {
          const eventType = e.scenarioId || e.type;
          const wasFired = Boolean(e.fired)
            || this.firedIocEvents.some((f) => (f.id && e.id && f.id === e.id) || f.type === eventType);
          return {
            type: eventType,
            severity: e.severity || 'moderate',
            outcome: wasFired ? (diverted ? 'DIVERTED' : 'CONTINUED') : 'NONE'
          };
        });
        const divSuffix = diverted
          ? ` · DIVERTED (${nearestAirport ? nearestAirport.iata : `${distToDestNm ?? '?'} nm from ${this.armedFlight.dest}`})${divertReason ? ` · ${divertReason}` : ''}`
          : '';
        const tankerSuffix = this.tankerFuelKg > 0 ? ` · Tankering ${this.tankerFuelKg.toLocaleString('en-US')} kg` : '';

        const pirep = {
          profileId: this.armedFlight.profileId,
          legId: this.armedFlight.legId,
          dateStr: this.armedFlight.dateStr,
          flightNumber: this.armedFlight.flightNumber,
          orig: this.armedFlight.orig,
          dest: this.armedFlight.dest,
          destIcao: diverted && nearestAirport ? nearestAirport.icao : this.armedFlight.destIcao,
          aircraftReg: this.armedFlight.aircraftReg,
          variantCode: this.armedFlight.variantCode,
          scheduledBlockMin: this.armedFlight.scheduledBlockMin,
          actualBlockMin,
          landingRateFpm: this.landingRateFpm ?? -120,
          fuelRemainingKg: fuelWeightKg,
          paxCount: this.armedFlight.paxCount,
          freightKg: this.armedFlight.freightKg,
          loadFactorPct: this.armedFlight.loadFactorPct,
          onTime,
          diverted,
          divertReason,
          iocEvents,
          tankerFuelKg: this.tankerFuelKg,
          tankerSavingUsd: this.tankerSavingUsd,
          opsDelayMin: this.opsDelayMin,
          airTimeMin,
          fuelBurnKg,
          oooi: { ...this.oooi },
          source: sample.demoMode ? 'MSFS_ACARS_DEMO' : 'MSFS_ACARS',
          remarks: `ACARS OOOI ${formatUtcZ(this.oooi.outMs)}/${formatUtcZ(this.oooi.offMs)}/${formatUtcZ(this.oooi.onMs)}/${formatUtcZ(this.oooi.inMs)} · Touchdown ${this.landingRateFpm ?? -120} fpm · Burn ${fuelBurnKg.toLocaleString('en-US')} kg${divSuffix}${tankerSuffix}`
        };

        this.completedPirep = pirep;
        return { state: this.getSnapshot(), justCompletedPirep: pirep };
      }
    }

    return { state: this.getSnapshot(), justCompletedPirep: null };
  }

  getSnapshot() {
    return {
      phase: this.phase,
      armedFlight: this.armedFlight ? { ...this.armedFlight } : null,
      oooi: { ...this.oooi },
      fuel: { ...this.fuel },
      telemetry: this.telemetry ? { ...this.telemetry } : null,
      maxAltFt: this.maxAltFt,
      maxGsKt: this.maxGsKt,
      maxSimRate: this.maxSimRate,
      landingRateFpm: this.landingRateFpm,
      landingDistFromDestNm: this.landingDistFromDestNm,
      landedAtDestination: this.landedAtDestination,
      ioc: {
        scheduled: this.scheduledIocEvents.map((e) => ({ ...e })),
        fired: this.firedIocEvents.map((e) => ({ ...e }))
      },
      opsDelayMin: this.opsDelayMin,
      fdm: fdmLight(this.fdmReport || (this.fdm ? this.fdm.snapshot() : null)),
      noise: this.noiseReport || this.noise?.report() || null,
      completedPirep: this.completedPirep ? { ...this.completedPirep } : null
    };
  }
}
