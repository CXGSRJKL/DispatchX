/**
 * Maintenance: random technical defects, deferral against a simulated MEL, engineer fix attempts
 * (which can fail, and can come back on the next flight), and the maintenance release required
 * before an aircraft with deferred defects may be dispatched.
 *
 * Per-aircraft state (stored on the fleetState entries so it follows the tail):
 *   defects[]   open or deferred defects
 *   watch[]     recently "fixed" defects that may reappear after the next flight
 *   techLog[]   recent history, newest first
 *   techDelayMin  engineering time spent since the last flight (a delay to the next departure)
 *   mxRelease   the signed release for the current set of deferred defects
 *
 * Everything is pure; randomness comes from an injectable `rng` so tests are deterministic.
 */

import { DEFECT_CATALOG, getDefectDefinition } from '../data/defects.js';

export const MEL_CATEGORY_DAYS = { A: 1, B: 3, C: 10, D: 120 };

/** Chance of a new defect being found after each completed flight. */
export const DEFECT_FREQUENCIES = { off: 0, rare: 0.03, normal: 0.07, frequent: 0.15 };
export const DEFAULT_DEFECT_FREQUENCY = 'normal';

export const MX_STATUS = {
  SERVICEABLE: 'SERVICEABLE',
  ACTION_REQUIRED: 'ACTION_REQUIRED',
  RELEASE_REQUIRED: 'RELEASE_REQUIRED',
  RELEASED: 'RELEASED',
  AOG: 'AOG'
};

const TURBOPROP_FLEETS = new Set(['AT72', 'AT75', 'AT76', 'DH8B', 'DH8C', 'DH8D']);
const MAX_FUEL_PENALTY_PCT = 0.15;
const TECH_LOG_LIMIT = 30;

export function isTurboprop(fleetCode) {
  return TURBOPROP_FLEETS.has(String(fleetCode || '').toUpperCase());
}

export function normalizeFrequency(value) {
  return Object.prototype.hasOwnProperty.call(DEFECT_FREQUENCIES, value) ? value : DEFAULT_DEFECT_FREQUENCY;
}

function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function daysBetween(fromStr, toStr) {
  const parse = (s) => {
    const [y, m, d] = String(s).split('-').map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  };
  return Math.round((parse(toStr) - parse(fromStr)) / 86400000);
}

/** Fill in maintenance fields on aircraft saved before the maintenance system existed. */
export function withMaintenance(ac) {
  return {
    ...ac,
    defects: Array.isArray(ac.defects) ? ac.defects : [],
    watch: Array.isArray(ac.watch) ? ac.watch : [],
    techLog: Array.isArray(ac.techLog) ? ac.techLog : [],
    techDelayMin: Number(ac.techDelayMin) || 0,
    defectCounter: Number(ac.defectCounter) || 0,
    mxRelease: ac.mxRelease || null,
    aogUntilDate: ac.aogUntilDate || null
  };
}

function logEntry(ac, dateStr, text) {
  return [{ date: dateStr, text }, ...ac.techLog].slice(0, TECH_LOG_LIMIT);
}

function pickWeighted(items, rng) {
  const total = items.reduce((sum, it) => sum + it.weight, 0);
  let roll = rng() * total;
  for (const it of items) {
    roll -= it.weight;
    if (roll < 0) return it;
  }
  return items[items.length - 1];
}

function makeDefect(ac, def, { dateStr, legId, repeat = false, recurrences = 0 }) {
  const seq = ac.defectCounter + 1;
  return {
    id: `${ac.reg}-${String(seq).padStart(3, '0')}`,
    code: def.code,
    ata: def.ata,
    system: def.system,
    title: def.title,
    kind: def.kind,
    category: def.category,
    openedDate: dateStr,
    openedLegId: legId || '',
    status: 'OPEN', // OPEN (awaiting engineering decision) | DEFERRED (accepted under MEL)
    deferredDate: null,
    dueDate: null,
    attempts: 0,
    repeat,
    recurrences
  };
}

/**
 * Create a specific defect from an operational scenario (bird strike, pack fault, ...).
 * Honours the requested MEL/NO_GO kind and category, and never duplicates an open defect on the
 * same ATA chapter. The catalogue definition supplies fix time, success chance and effects.
 */
export function spawnDefect(aircraft, { ataChapter, kind = 'MEL', melCategory = null, dateStr, legId = '', code = null } = {}) {
  const ac = withMaintenance(aircraft);
  if (code) {
    // An exact catalogue entry (e.g. a flight-data inspection); never duplicates the same open code.
    const exact = getDefectDefinition(code);
    if (!exact) return { aircraft: ac, defect: null, reason: 'no-definition' };
    if (ac.defects.some((d) => d.code === code)) return { aircraft: ac, defect: null, reason: 'duplicate-code' };
    const defect = makeDefect(ac, exact, { dateStr, legId });
    const next = { ...ac, defects: [...ac.defects, defect], defectCounter: ac.defectCounter + 1 };
    next.techLog = logEntry(next, dateStr, `FLIGHT DATA: ${defect.title} (ATA ${defect.ata})`);
    return { aircraft: next, defect, reason: 'spawned' };
  }
  const ata = String(ataChapter || '').trim();
  if (!ata) return { aircraft: ac, defect: null, reason: 'missing-ata' };
  if (ac.defects.some((d) => String(d.ata) === ata)) {
    return { aircraft: ac, defect: null, reason: 'duplicate-ata' };
  }
  const wantKind = kind === 'NO_GO' ? 'NO_GO' : 'MEL';
  const pool = DEFECT_CATALOG.filter((d) => String(d.ata) === ata);
  const def = pool.find((d) => d.kind === wantKind && (wantKind !== 'MEL' || !melCategory || d.category === melCategory))
    || pool.find((d) => d.kind === wantKind)
    || null;
  if (!def) return { aircraft: ac, defect: null, reason: 'no-definition' };

  const defect = makeDefect(ac, def, { dateStr, legId });
  if (wantKind === 'MEL' && melCategory && MEL_CATEGORY_DAYS[melCategory]) defect.category = melCategory;
  const next = { ...ac, defects: [...ac.defects, defect], defectCounter: ac.defectCounter + 1 };
  next.techLog = logEntry(next, dateStr, `OPS defect reported: ${defect.title} (ATA ${defect.ata})`);
  return { aircraft: next, defect, reason: 'spawned' };
}

/**
 * Post-flight tech log review for one aircraft: recurrence of recently fixed defects, then a chance of a new one.
 * @returns {{aircraft: object, raised: object[]}}
 */
export function rollPostFlightDefects(aircraft, { rng = Math.random, dateStr, legId = '', frequency = DEFAULT_DEFECT_FREQUENCY, fleetCode = '' } = {}) {
  let ac = withMaintenance(aircraft);
  const raised = [];

  // The aircraft has flown, so any engineering delay has been absorbed by that departure.
  ac = { ...ac, techDelayMin: 0 };

  // 1. Defects that were "fixed" before this flight may reappear
  for (const w of ac.watch) {
    const def = getDefectDefinition(w.code);
    if (!def || ac.defects.some((d) => d.code === w.code)) continue;
    if (rng() < w.chance) {
      const defect = makeDefect(ac, def, { dateStr, legId, repeat: true, recurrences: w.recurrences + 1 });
      ac = { ...ac, defects: [...ac.defects, defect], defectCounter: ac.defectCounter + 1 };
      ac.techLog = logEntry(ac, dateStr, `REPEAT DEFECT: ${def.title} (recurrence ${defect.recurrences})`);
      raised.push(defect);
    }
  }
  ac = { ...ac, watch: [] };

  // 2. A brand-new defect
  const chance = DEFECT_FREQUENCIES[normalizeFrequency(frequency)];
  if (chance > 0 && rng() < chance) {
    const taken = new Set(ac.defects.map((d) => d.code));
    // Weight-0 entries (flight-data inspections) are raised only by their trigger, never at random.
    const candidates = DEFECT_CATALOG.filter((d) => d.weight > 0 && !taken.has(d.code) && !(d.jetOnly && isTurboprop(fleetCode || ac.fleet)));
    if (candidates.length > 0) {
      const defect = makeDefect(ac, pickWeighted(candidates, rng), { dateStr, legId });
      ac = { ...ac, defects: [...ac.defects, defect], defectCounter: ac.defectCounter + 1 };
      ac.techLog = logEntry(ac, dateStr, `Defect reported: ${defect.title}`);
      raised.push(defect);
    }
  }

  return { aircraft: ac, raised };
}

function findDefect(ac, defectId) {
  const defect = ac.defects.find((d) => d.id === defectId);
  if (!defect) throw new Error(`Defect ${defectId} not found on ${ac.reg}.`);
  return defect;
}

/** True while a conditional inspection is still being carried out and has not reported. */
export function inspectionPending(defect, nowMs = Date.now()) {
  return Number(defect?.reportDueMs) > nowMs;
}

/** Schedule when the inspection defect on an aircraft will report. */
export function scheduleInspection(aircraft, defectId, { rng = Math.random, nowMs = Date.now() } = {}) {
  const ac = withMaintenance(aircraft);
  const def = getDefectDefinition(findDefect(ac, defectId).code);
  const [minMin, maxMin] = def.fixMinutes;
  const minutes = Math.round((minMin + rng() * (maxMin - minMin)) / 5) * 5;
  const defects = ac.defects.map((d) => (d.id === defectId ? { ...d, reportDueMs: nowMs + minutes * 60000 } : d));
  return { aircraft: { ...ac, defects }, minutes };
}

/**
 * Close a conditional inspection. Usually nothing is found, and the time already waited is the only
 * cost. Findings are repaired, which adds a technical delay.
 */
export function completeInspection(aircraft, defectId, { rng = Math.random, dateStr } = {}) {
  const ac = withMaintenance(aircraft);
  const defect = findDefect(ac, defectId);
  const def = getDefectDefinition(defect.code);
  const findings = rng() < def.findingsChance;
  const [minMin, maxMin] = def.repairMinutes;
  const delayMin = findings ? Math.round((minMin + rng() * (maxMin - minMin)) / 5) * 5 : 0;
  const next = { ...ac, techDelayMin: ac.techDelayMin + delayMin, defects: ac.defects.filter((d) => d.id !== defectId) };
  next.techLog = logEntry(next, dateStr, findings
    ? `${defect.title}: damage found and repaired (${delayMin} min).`
    : `${defect.title}: inspected, no findings.`);
  return { aircraft: next, findings, delayMin };
}

/** An engineer tries to rectify a defect. Takes time (a technical delay) and may not succeed. */
export function attemptFix(aircraft, defectId, { rng = Math.random, dateStr } = {}) {
  const ac = withMaintenance(aircraft);
  const defect = findDefect(ac, defectId);
  const def = getDefectDefinition(defect.code);
  const [minMin, maxMin] = def.fixMinutes;
  const delayMin = Math.round((minMin + rng() * (maxMin - minMin)) / 5) * 5;
  const successChance = Math.max(0.2, Math.min(0.95, def.fixSuccess + 0.15 * defect.attempts - 0.1 * defect.recurrences));
  const fixed = rng() < successChance;

  let next = { ...ac, techDelayMin: ac.techDelayMin + delayMin };
  let message;
  if (fixed) {
    const recurrenceChance = Math.min(0.6, def.recurrence + 0.1 * defect.recurrences);
    next = {
      ...next,
      defects: ac.defects.filter((d) => d.id !== defectId),
      watch: [...ac.watch, { code: defect.code, recurrences: defect.recurrences, chance: recurrenceChance, fixedDate: dateStr }]
    };
    message = `${defect.title}: rectified and tested serviceable (${delayMin} min).`;
  } else {
    next = { ...next, defects: ac.defects.map((d) => (d.id === defectId ? { ...d, attempts: d.attempts + 1 } : d)) };
    message = `${defect.title}: could not be rectified (${delayMin} min).`;
  }
  next.techLog = logEntry(next, dateStr, message);
  return { aircraft: next, outcome: fixed ? 'FIXED' : 'NOT_FIXED', delayMin, message };
}

/** Accept a defect under the simulated MEL. Only MEL items can be deferred. */
export function deferDefect(aircraft, defectId, dateStr) {
  const ac = withMaintenance(aircraft);
  const defect = findDefect(ac, defectId);
  if (defect.kind !== 'MEL' || !MEL_CATEGORY_DAYS[defect.category]) {
    throw new Error(`${defect.title} cannot be deferred: aircraft must be rectified before dispatch.`);
  }
  if (defect.status === 'DEFERRED') return { aircraft: ac };
  const dueDate = addDays(dateStr, MEL_CATEGORY_DAYS[defect.category]);
  const next = {
    ...ac,
    defects: ac.defects.map((d) => (d.id === defectId ? { ...d, status: 'DEFERRED', deferredDate: dateStr, dueDate } : d))
  };
  next.techLog = logEntry(next, dateStr, `Deferred (MEL cat ${defect.category}, due ${dueDate}): ${defect.title}`);
  return { aircraft: next };
}

function releaseKey(defects) {
  return defects.filter((d) => d.status === 'DEFERRED').map((d) => d.id).sort().join('|');
}

/** Evaluate whether the aircraft may be dispatched and what restrictions its deferred defects impose. */
export function evaluateAircraft(aircraft, dateStr) {
  const ac = withMaintenance(aircraft);
  const defects = ac.defects.map((d) => {
    const daysLeft = d.status === 'DEFERRED' && d.dueDate ? daysBetween(dateStr, d.dueDate) : null;
    return { ...d, daysLeft, expired: daysLeft != null && daysLeft < 0 };
  });

  const blockers = [];
  const aogActive = Boolean(ac.aogUntilDate) && String(ac.aogUntilDate) > String(dateStr);
  if (aogActive) blockers.push({ defectId: null, reason: `awaiting parts until ${ac.aogUntilDate}` });
  for (const d of defects) {
    if (inspectionPending(d)) blockers.push({ defectId: d.id, reason: `${d.title}: awaiting the inspection report.` });
    else if (d.kind === 'NO_GO') blockers.push({ defectId: d.id, reason: `${d.title}: no-go item, aircraft must be rectified.` });
    else if (d.expired) blockers.push({ defectId: d.id, reason: `${d.title}: MEL repair interval expired.` });
  }

  const deferred = defects.filter((d) => d.status === 'DEFERRED' && !d.expired);
  const open = defects.filter((d) => d.status === 'OPEN' && d.kind !== 'NO_GO');

  let status;
  if (aogActive) status = MX_STATUS.AOG;
  else if (defects.length === 0) status = MX_STATUS.SERVICEABLE;
  else if (blockers.length > 0) status = MX_STATUS.AOG;
  else if (open.length > 0) status = MX_STATUS.ACTION_REQUIRED;
  else status = ac.mxRelease && ac.mxRelease.key === releaseKey(ac.defects) ? MX_STATUS.RELEASED : MX_STATUS.RELEASE_REQUIRED;

  return {
    status,
    defects,
    blockers,
    open,
    deferred,
    techDelayMin: ac.techDelayMin,
    release: status === MX_STATUS.RELEASED ? ac.mxRelease : null,
    effects: aggregateEffects(deferred),
    dispatchable: status === MX_STATUS.SERVICEABLE || status === MX_STATUS.RELEASED
  };
}

export function aggregateEffects(deferredDefects) {
  const out = { fuelPenaltyPct: 0, usableFuelPenaltyKg: 0, mlwPenaltyKg: 0, landingDistFactor: 1, maxFlightLevel: null, restrictions: [] };
  for (const d of deferredDefects) {
    const fx = getDefectDefinition(d.code)?.effects || {};
    out.fuelPenaltyPct += fx.fuelPenaltyPct || 0;
    out.usableFuelPenaltyKg += fx.usableFuelPenaltyKg || 0;
    out.mlwPenaltyKg += fx.mlwPenaltyKg || 0;
    out.landingDistFactor *= fx.landingDistFactor || 1;
    if (fx.maxFlightLevel) out.maxFlightLevel = out.maxFlightLevel == null ? fx.maxFlightLevel : Math.min(out.maxFlightLevel, fx.maxFlightLevel);
    for (const r of fx.restrictions || []) if (!out.restrictions.includes(r)) out.restrictions.push(r);
  }
  out.fuelPenaltyPct = Math.min(MAX_FUEL_PENALTY_PCT, Number(out.fuelPenaltyPct.toFixed(4)));
  out.landingDistFactor = Number(out.landingDistFactor.toFixed(3));
  return out;
}

/** Sign the maintenance release for the aircraft's current set of deferred defects. */
export function signMaintenanceRelease(aircraft, { signedBy, dateStr }) {
  const ac = withMaintenance(aircraft);
  const evaluation = evaluateAircraft(ac, dateStr);
  if (evaluation.status !== MX_STATUS.RELEASE_REQUIRED) {
    throw new Error(evaluation.status === MX_STATUS.RELEASED
      ? 'Maintenance release is already signed.'
      : 'The aircraft is not ready for a maintenance release: resolve every open defect first.');
  }
  const name = String(signedBy || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60) || 'Line Maintenance';
  const next = { ...ac, mxRelease: { signedBy: name, signedDate: dateStr, key: releaseKey(ac.defects), items: evaluation.deferred.map((d) => d.id) } };
  next.techLog = logEntry(next, dateStr, `Maintenance release signed by ${name} (${evaluation.deferred.length} deferred item${evaluation.deferred.length === 1 ? '' : 's'}).`);
  return { aircraft: next };
}
