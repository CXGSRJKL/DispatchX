/**
 * Fuel release sign-off + GSX refuelling monitor.
 *
 * Flow:
 *   1. The pilot reviews the planned block fuel (plus any captain extra fuel) and signs the fuel release.
 *      The signed "final fuel on board" is the target the refuel must reach.
 *   2. Signing is the go-ahead for GSX: the pilot is told to request refuelling (or, if enabled, the bridge asks
 *      GSX to start it). GSX/the aircraft EFB actually loads the fuel; DispatchX cannot choose the quantity.
 *   3. This tracker watches fuel on board (the ground truth) and GSX's refuel service state (informational) and
 *      reports RELEASED -> REFUELING -> COMPLETE, or DISCREPANCY when loading stops outside tolerance.
 *   4. At OUT the result is frozen so a short/over-fuelled departure is recorded.
 *
 * Pure logic with injected timestamps so it can be unit-tested without a simulator.
 */

export const FUEL_RELEASE_STATUS = {
  NONE: 'NONE',
  RELEASED: 'RELEASED',
  REFUELING: 'REFUELING',
  COMPLETE: 'COMPLETE',
  DISCREPANCY: 'DISCREPANCY'
};

/**
 * Meaning of L:FSDT_GSX_REFUELING_STATE. Community-documented, not an official FSDT contract;
 * the raw value is always shown next to the label.
 */
export const GSX_SERVICE_STATES = {
  1: 'Not available',
  2: 'Available',
  3: 'Not requested',
  4: 'Requested',
  5: 'In progress',
  6: 'Completed'
};

const MAX_FUEL_KG = 200000;
const STABLE_MS = 8000;
const REFUEL_RISE_KG = 30;
const GSX_ACK_TIMEOUT_MS = 20000;

export function defaultFuelToleranceKg(finalFuelKg) {
  return Math.max(100, Math.round(finalFuelKg * 0.01 / 10) * 10);
}

export function gsxStateLabel(raw) {
  if (raw == null) return 'GSX not detected';
  if (raw === 0) return 'GSX not detected';
  return GSX_SERVICE_STATES[raw] || `Unknown (${raw})`;
}

function cleanText(v, max = 80) {
  return String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}

export class FuelReleaseTracker {
  constructor({ stableMs = STABLE_MS } = {}) {
    this.stableMs = stableMs;
    this._reset();
  }

  _reset() {
    this.release = null;
    this.status = FUEL_RELEASE_STATUS.NONE;
    this.fuelKg = null;
    this.gsxState = null;
    this.lastChangeMs = null;
    this.lastFuelKg = null;
    this.refuelStartedMs = null;
    this.completedMs = null;
    this.outCheck = null;
    this.gsxRequest = null;
    this.messages = [];
  }

  /** Sign a fuel release. Returns the snapshot. Throws on invalid input. */
  sign(input, { nowMs = Date.now() } = {}) {
    const finalFuelKg = Math.round(Number(input.finalFuelKg));
    if (!Number.isFinite(finalFuelKg) || finalFuelKg < 100 || finalFuelKg > MAX_FUEL_KG) {
      throw new Error('Final fuel on board must be between 100 and 200,000 kg.');
    }
    const extra = Math.max(0, Math.round(Number(input.extraFuelKg) || 0));
    const planned = Math.round(Number(input.plannedFuelKg) || finalFuelKg - extra);
    const signedBy = cleanText(input.signedBy);
    if (!signedBy) throw new Error('A signer name is required to release fuel.');
    const toleranceKg = Math.max(20, Math.round(Number(input.toleranceKg) || defaultFuelToleranceKg(finalFuelKg)));
    // The GSX menu line is found by its text at request time; a typed menu number is ignored because
    // the menu order changes with context and a wrong one requests another service (e.g. catering).
    const gsxAuto = Boolean(input.gsxAuto);

    const keepFuel = this.fuelKg;
    this._reset();
    this.fuelKg = keepFuel;
    this.lastFuelKg = keepFuel;
    this.lastChangeMs = nowMs;
    this.release = {
      releaseId: cleanText(input.releaseId, 60),
      flightNumber: cleanText(input.flightNumber, 12),
      profileId: cleanText(input.profileId, 60),
      aircraftReg: cleanText(input.aircraftReg, 12),
      plannedFuelKg: planned,
      extraFuelKg: extra,
      finalFuelKg,
      toleranceKg,
      signedBy,
      signedAtMs: nowMs,
      signedAtIso: new Date(nowMs).toISOString(),
      baselineKg: keepFuel,
      simulated: Boolean(input.simulated)
    };
    this.status = FUEL_RELEASE_STATUS.RELEASED;
    this.gsxRequest = {
      mode: gsxAuto ? 'auto' : 'manual',
      status: 'none', // none | sent | acknowledged | unconfirmed | unavailable
      sentAtMs: null,
      stateAtSend: null
    };
    this._note(`Fuel release signed by ${signedBy}: ${finalFuelKg.toLocaleString('en-US')} kg final fuel on board.`);
    return this.getSnapshot();
  }

  cancel() {
    const keepFuel = this.fuelKg;
    this._reset();
    this.fuelKg = keepFuel;
    return this.getSnapshot();
  }

  isActive() {
    return this.status !== FUEL_RELEASE_STATUS.NONE;
  }

  _note(text) {
    this.messages.push(text);
    if (this.messages.length > 12) this.messages.shift();
  }

  _withinTolerance(fuelKg) {
    return Math.abs(fuelKg - this.release.finalFuelKg) <= this.release.toleranceKg;
  }

  /**
   * Feed one telemetry sample.
   * @param {{ts:number, fuelKg:number, gsxRefuelState:(number|null), onGround:boolean, enginesRunning:boolean, departed:boolean}} s
   * @returns {{snapshot:object, actions:Array<{type:string}>}}
   */
  ingest(s) {
    const actions = [];
    const ts = Number(s.ts) || Date.now();
    const fuelKg = Math.max(0, Math.round(Number(s.fuelKg) || 0));
    this.gsxState = s.gsxRefuelState == null ? null : Number(s.gsxRefuelState);

    if (this.lastFuelKg == null || Math.abs(fuelKg - this.lastFuelKg) >= 5) {
      this.lastFuelKg = fuelKg;
      this.lastChangeMs = ts;
    }
    this.fuelKg = fuelKg;

    if (!this.release) return { snapshot: this.getSnapshot(), actions };
    const rel = this.release;
    if (rel.baselineKg == null) rel.baselineKg = fuelKg;

    // Freeze at OUT: record what the aircraft actually left with.
    if (s.departed && !this.outCheck) {
      this.outCheck = {
        outFuelKg: fuelKg,
        deltaKg: fuelKg - rel.finalFuelKg,
        ok: this.status === FUEL_RELEASE_STATUS.COMPLETE && this._withinTolerance(fuelKg)
      };
      this._note(this.outCheck.ok
        ? 'Departed with released fuel on board.'
        : `Departed with ${this.outCheck.deltaKg > 0 ? '+' : ''}${this.outCheck.deltaKg} kg vs released fuel (release not completed).`);
    }
    if (this.outCheck) return { snapshot: this.getSnapshot(), actions };

    this._maybeRequestGsx(ts, s, actions);
    this._trackGsxAck(ts);

    const stable = this.lastChangeMs != null && (ts - this.lastChangeMs) >= this.stableMs;
    const rising = rel.baselineKg != null && fuelKg - rel.baselineKg >= REFUEL_RISE_KG;
    const gsxBusy = this.gsxState === 5;
    const gsxDone = this.gsxState === 6;

    if (this.status === FUEL_RELEASE_STATUS.RELEASED) {
      if (gsxBusy || rising) {
        this.status = FUEL_RELEASE_STATUS.REFUELING;
        this.refuelStartedMs = ts;
        this._note('Refuelling started.');
      } else if (stable && this._withinTolerance(fuelKg)) {
        this._complete(ts, 'Aircraft already holds the released fuel.');
      }
    }

    if (this.status === FUEL_RELEASE_STATUS.REFUELING) {
      if (stable || gsxDone) {
        if (this._withinTolerance(fuelKg)) this._complete(ts, 'Refuelling complete — fuel on board matches the release.');
        else if (stable) this._discrepancy(fuelKg);
      }
    } else if (this.status === FUEL_RELEASE_STATUS.DISCREPANCY) {
      if (!stable) {
        this.status = FUEL_RELEASE_STATUS.REFUELING;
      } else if (this._withinTolerance(fuelKg)) {
        this._complete(ts, 'Fuel on board now matches the release.');
      }
    } else if (this.status === FUEL_RELEASE_STATUS.COMPLETE && !s.enginesRunning && s.onGround && stable && !this._withinTolerance(fuelKg)) {
      // Someone changed the fuel after completion (before OUT)
      this._discrepancy(fuelKg);
    }

    return { snapshot: this.getSnapshot(), actions };
  }

  _complete(ts, message) {
    this.status = FUEL_RELEASE_STATUS.COMPLETE;
    this.completedMs = ts;
    this._note(message);
  }

  _discrepancy(fuelKg) {
    const delta = fuelKg - this.release.finalFuelKg;
    this.status = FUEL_RELEASE_STATUS.DISCREPANCY;
    this._note(`Fuel on board ${delta > 0 ? 'exceeds' : 'is below'} the release by ${Math.abs(delta).toLocaleString('en-US')} kg.`);
  }

  _maybeRequestGsx(ts, s, actions) {
    const req = this.gsxRequest;
    if (!req || req.mode !== 'auto' || req.status !== 'none') return;
    if (this.status !== FUEL_RELEASE_STATUS.RELEASED) return;
    if (!s.onGround || s.enginesRunning) return;
    if (!this.gsxState) {
      req.status = 'unavailable';
      this._note('GSX was not detected — request refuelling manually from the GSX menu.');
      return;
    }
    if (this.gsxState >= 4) {
      req.status = 'acknowledged';
      return;
    }
    req.status = 'sent';
    req.sentAtMs = ts;
    req.stateAtSend = this.gsxState;
    actions.push({ type: 'GSX_REQUEST_REFUEL' });
    this._note('Asking GSX for refuelling (the menu line is picked by its text).');
  }

  /**
   * Report how the bridge's attempt to press "Refuelling" in the GSX menu went. A failure here means
   * nothing was requested in GSX, so the pilot must do it by hand.
   * @param {{ok:boolean, label?:string, reason?:string}} result
   */
  reportGsxRequest(result) {
    const req = this.gsxRequest;
    if (!req || req.status !== 'sent') return;
    if (result?.ok) {
      this._note(`Selected "${result.label}" in the GSX menu.`);
      return;
    }
    req.status = 'unavailable';
    this._note(`Could not request refuelling automatically (${result?.reason || 'unknown reason'}) — request refuelling manually from the GSX menu.`);
  }

  _trackGsxAck(ts) {
    const req = this.gsxRequest;
    if (!req || req.status !== 'sent') return;
    if (this.gsxState != null && this.gsxState !== req.stateAtSend && this.gsxState >= 4) {
      req.status = 'acknowledged';
      this._note('GSX acknowledged the refuel request.');
    } else if (ts - req.sentAtMs > GSX_ACK_TIMEOUT_MS) {
      req.status = 'unconfirmed';
      this._note('GSX did not start refuelling after the automatic request. Check the GSX menu — a different service may have been requested — and request refuelling manually if needed.');
    }
  }

  getSnapshot() {
    if (!this.release) {
      return { status: FUEL_RELEASE_STATUS.NONE, fuelOnBoardKg: this.fuelKg, gsx: this._gsxSnapshot(), messages: [] };
    }
    const rel = this.release;
    const base = rel.baselineKg ?? 0;
    const span = Math.max(1, rel.finalFuelKg - base);
    const progress = this.fuelKg == null ? 0 : Math.max(0, Math.min(100, Math.round(((this.fuelKg - base) / span) * 100)));
    return {
      status: this.status,
      ...rel,
      fuelOnBoardKg: this.fuelKg,
      deltaKg: this.fuelKg == null ? null : this.fuelKg - rel.finalFuelKg,
      progressPct: this.status === FUEL_RELEASE_STATUS.COMPLETE ? 100 : progress,
      refuelStartedMs: this.refuelStartedMs,
      completedMs: this.completedMs,
      outCheck: this.outCheck ? { ...this.outCheck } : null,
      gsx: this._gsxSnapshot(),
      messages: [...this.messages]
    };
  }

  _gsxSnapshot() {
    return {
      detected: Boolean(this.gsxState),
      refuelState: this.gsxState,
      label: gsxStateLabel(this.gsxState),
      request: this.gsxRequest ? { ...this.gsxRequest } : null
    };
  }
}
