// Shared fixture for the ASR specs: a logbook entry as engine/career.js stores it.
export function warningEvent(overrides = {}) {
  return {
    id: 'FDM-HARD_LANDING-1', code: 'HARD_LANDING', label: 'Hard landing', level: 'WARNING', status: 'VALID',
    value: 712, unit: 'fpm', limit: 600, phase: 'LANDING', aglFt: 0, reasons: [], dataQuality: [], points: 3, trace: null,
    ...overrides
  };
}

export function cautionEvent(overrides = {}) {
  return warningEvent({ id: 'FDM-EXCESSIVE_BANK-2', code: 'EXCESSIVE_BANK', label: 'Excessive bank angle', level: 'CAUTION', points: 1, ...overrides });
}

export function logEntry(events = [warningEvent(), cautionEvent()], extra = {}) {
  const points = events.reduce((s, e) => s + (e.status === 'VALID' ? e.points : 0), 0);
  return {
    legId: 'LEG-1', flightNumber: 'CX464', orig: 'HKG', dest: 'TPE', dateStr: '2026-07-15', aircraftReg: 'B-HPA',
    fdm: { grade: 'REPORTABLE', points, counts: { warning: 1, caution: 1, indeterminate: 0, resolved: 0 }, events },
    ...extra
  };
}

export const GOOD_NARRATIVE = 'Touched down firmly in a gusty crosswind; flare was late.';
