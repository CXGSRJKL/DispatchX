/**
 * Maintenance Control: automated engineering for the "no micro-management" mode.
 *
 * The engine still exposes the manual primitives in maintenance.js. This module composes them into
 * the automatic policy: try to rectify, defer MEL items and sign the release, or ground the tail AOG
 * when a no-go item cannot be fixed. Every action produces an operations message.
 *
 * Pure and deterministic given an injected `rng`.
 */

import { getDefectDefinition } from '../data/defects.js';
import {
  withMaintenance,
  attemptFix,
  deferDefect,
  signMaintenanceRelease,
  evaluateAircraft,
  completeInspection,
  inspectionPending,
  MEL_CATEGORY_DAYS,
  MX_STATUS
} from './maintenance.js';
import { makeMessage } from './ioc.js';

export const DEFAULT_MX_POLICY = {
  melAttempts: 2,
  noGoAttempts: 3,
  aogDays: [1, 3]
};

const MEL_WARNING_DAYS = 2;
const SIGNER = 'Maintenance Control';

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

function normalizePolicy(policy = {}) {
  const melAttempts = Math.max(1, Math.round(Number(policy.melAttempts) || DEFAULT_MX_POLICY.melAttempts));
  const noGoAttempts = Math.max(1, Math.round(Number(policy.noGoAttempts) || DEFAULT_MX_POLICY.noGoAttempts));
  let aogDays = policy.aogDays || DEFAULT_MX_POLICY.aogDays;
  if (Number.isFinite(Number(aogDays))) aogDays = [Number(aogDays), Number(aogDays)];
  if (!Array.isArray(aogDays) || aogDays.length === 0) aogDays = [...DEFAULT_MX_POLICY.aogDays];
  const lo = Math.max(1, Math.round(Number(aogDays[0]) || 1));
  const hi = Math.max(lo, Math.round(Number(aogDays[1] ?? aogDays[0]) || lo));
  return { ...DEFAULT_MX_POLICY, ...policy, melAttempts, noGoAttempts, aogDays: [lo, hi] };
}

function pickAogDays(policy, rng) {
  const [lo, hi] = policy.aogDays;
  return lo + Math.floor(Math.max(0, Math.min(0.999999, Number(rng()) || 0)) * (hi - lo + 1));
}

function mxMessage({ dateStr, reg, severity, title, body, kind, defectId, read = false }) {
  return makeMessage({
    source: 'MX',
    severity,
    title,
    body,
    reg,
    dateStr,
    kind,
    key: `${dateStr}:${reg}:${kind}:${defectId || '-'}`,
    id: `MX-${dateStr}-${reg}-${kind}-${defectId || 'tail'}`
  });
}

function watchEntry(ac, defect, dateStr) {
  const def = getDefectDefinition(defect.code);
  const recurrenceChance = Math.min(0.6, (def?.recurrence ?? 0.1) + 0.1 * (defect.recurrences || 0));
  return {
    ...ac,
    defects: ac.defects.filter((d) => d.id !== defect.id),
    watch: [...ac.watch, { code: defect.code, recurrences: defect.recurrences || 0, chance: recurrenceChance, fixedDate: dateStr }]
  };
}

function restrictionsFor(defect) {
  const def = getDefectDefinition(defect.code);
  return def?.effects?.restrictions || [];
}

/**
 * Run automatic engineering across the aircraft's OPEN defects.
 * @returns {{aircraft: object, messages: object[]}}
 */
export function runMaintenanceControl(aircraft, { rng = Math.random, dateStr, policy = {}, nowMs = Date.now() } = {}) {
  let ac = withMaintenance(aircraft);
  const p = normalizePolicy(policy);
  const messages = [];
  const openIds = ac.defects.filter((d) => d.status === 'OPEN').map((d) => d.id);

  // Phase 1: rectification attempts. MEL and no-go items get different attempt budgets.
  for (const id of openIds) {
    let defect = ac.defects.find((d) => d.id === id);
    if (!defect || defect.status !== 'OPEN') continue;

    // Conditional inspections report once their time is up; until then there is nothing to say.
    if (getDefectDefinition(defect.code)?.inspection) {
      if (inspectionPending(defect, nowMs)) continue;
      const result = completeInspection(ac, id, { rng, dateStr });
      ac = result.aircraft;
      messages.push(mxMessage({
        dateStr,
        reg: ac.reg,
        severity: result.findings ? 'WARNING' : 'INFO',
        title: `INSPECTION REPORT — ${ac.reg}`,
        body: result.findings
          ? `${defect.title}: DAMAGE FOUND AND REPAIRED, TESTED SERVICEABLE (${result.delayMin} MIN TECHNICAL DELAY).`
          : `${defect.title}: NO FINDINGS. AIRCRAFT SERVICEABLE.`,
        kind: 'inspection',
        defectId: id
      }));
      continue;
    }

    const repeat = Boolean(defect.repeat);
    const isMel = defect.kind === 'MEL';
    const limit = isMel ? p.melAttempts : p.noGoAttempts;

    if (repeat) {
      messages.push(mxMessage({
        dateStr,
        reg: ac.reg,
        severity: 'WARNING',
        title: `REPEAT DEFECT — ${ac.reg}`,
        body: `${defect.title} HAS RECURRED (recurrence ${defect.recurrences || 1}). Engineering is attempting a permanent rectification.`,
        kind: 'repeat',
        defectId: defect.id
      }));
    }

    let attempts = 0;
    let fixed = false;
    let totalDelayMin = 0;
    for (let i = 0; i < limit; i += 1) {
      const before = ac.techDelayMin;
      const result = attemptFix(ac, id, { rng, dateStr });
      totalDelayMin += Math.max(0, result.aircraft.techDelayMin - before);
      ac = result.aircraft;
      attempts += 1;
      if (result.outcome === 'FIXED') {
        fixed = true;
        break;
      }
      defect = ac.defects.find((d) => d.id === id);
      if (!defect) {
        fixed = true;
        break;
      }
    }

    if (fixed) {
      messages.push(mxMessage({
        dateStr,
        reg: ac.reg,
        severity: 'INFO',
        title: `DEFECT RECTIFIED — ${ac.reg}`,
        body: `${defect?.title || 'DEFECT'} WAS RECTIFIED AND TESTED SERVICEABLE AFTER ${attempts} ATTEMPT${attempts === 1 ? '' : 'S'} (${totalDelayMin} MIN TECHNICAL DELAY).`,
        kind: 'rectified',
        defectId: id
      }));
    }
  }

  // Phase 2: defer what is left of the MEL items, then sign one release.
  const remainingOpen = ac.defects.filter((d) => d.status === 'OPEN');
  const deferredNow = [];
  for (const defect of remainingOpen) {
    if (defect.kind !== 'MEL' || !MEL_CATEGORY_DAYS[defect.category]) continue;
    const current = ac.defects.find((d) => d.id === defect.id);
    if (!current || current.status !== 'OPEN') continue;

    const provisional = deferDefect(ac, current.id, dateStr).aircraft;
    const check = evaluateAircraft(provisional, dateStr);
    const selfBlocked = check.status === MX_STATUS.AOG && check.blockers.some((b) => b.defectId === current.id);
    if (selfBlocked) {
      messages.push(mxMessage({
        dateStr,
        reg: ac.reg,
        severity: 'WARNING',
        title: `DEFERRAL BLOCKED — ${ac.reg}`,
        body: `${current.title} CANNOT BE DEFERRED: THE COMBINED DEFERRED SET WOULD NOT BE DISPATCHABLE.`,
        kind: 'defer-blocked',
        defectId: current.id
      }));
      continue;
    }
    ac = provisional;
    const updated = ac.defects.find((d) => d.id === current.id);
    deferredNow.push(updated);
  }

  let evaluation = evaluateAircraft(ac, dateStr);
  if (evaluation.status === MX_STATUS.RELEASE_REQUIRED) {
    try {
      ac = signMaintenanceRelease(ac, { signedBy: SIGNER, dateStr }).aircraft;
      evaluation = evaluateAircraft(ac, dateStr);
    } catch {
      // Other open items remain; the release is signed once they are resolved.
    }
  }

  for (const defect of deferredNow) {
    const restrictions = restrictionsFor(defect);
    messages.push(mxMessage({
      dateStr,
      reg: ac.reg,
      severity: 'ADVISORY',
      title: `DEFECT DEFERRED — ${ac.reg}`,
      body: `${defect.title} DEFERRED UNDER MEL CAT ${defect.category} UNTIL ${defect.dueDate}.${restrictions.length ? ` RESTRICTIONS: ${restrictions.join('; ')}.` : ' NO OPERATIONAL RESTRICTION.'}`,
      kind: 'deferred',
      defectId: defect.id
    }));
  }

  // Phase 3: anything no-go that survived the attempts grounds the tail until parts arrive.
  const survivingNoGo = ac.defects.filter((d) => d.status === 'OPEN' && d.kind === 'NO_GO' && !inspectionPending(d, nowMs));
  for (const defect of survivingNoGo) {
    const days = pickAogDays(p, rng);
    const aogUntilDate = addDays(dateStr, days);
    ac = { ...ac, aogUntilDate };
    messages.push(mxMessage({
      dateStr,
      reg: ac.reg,
      severity: 'CRITICAL',
      title: `AIRCRAFT AOG — ${ac.reg}`,
      body: `${defect.title}: NO-GO ITEM COULD NOT BE RECTIFIED AFTER ${p.noGoAttempts} ATTEMPTS. AOG UNTIL ${aogUntilDate} (${days} DAY${days === 1 ? '' : 'S'}, AWAITING PARTS). REQUEST A REPLACEMENT TAIL AT ${ac.currentStation || 'STATION'}.`,
      kind: 'aog',
      defectId: defect.id
    }));
  }

  // Expiry warnings for deferred items inside the two-day window.
  for (const defect of ac.defects.filter((d) => d.status === 'DEFERRED' && d.dueDate)) {
    const daysLeft = daysBetween(dateStr, defect.dueDate);
    if (daysLeft >= 0 && daysLeft <= MEL_WARNING_DAYS) {
      messages.push(mxMessage({
        dateStr,
        reg: ac.reg,
        severity: 'WARNING',
        title: `MEL EXPIRING — ${ac.reg}`,
        body: `${defect.title} (CAT ${defect.category}) IS DUE ${defect.dueDate} — ${daysLeft === 0 ? 'TODAY' : `${daysLeft} DAY${daysLeft === 1 ? '' : 'S'} LEFT`}.`,
        kind: 'mel-expiring',
        defectId: defect.id
      }));
    }
  }

  return { aircraft: ac, messages };
}

/**
 * Time-based maintenance: AOG return to service and expired-MEL handling. Call whenever the sim
 * date changes and at application start.
 */
export function advanceMaintenance(fleetState, dateStr, { rng = Math.random, policy = {} } = {}) {
  const p = normalizePolicy(policy);
  const messages = [];
  const nextFleet = (Array.isArray(fleetState) ? fleetState : []).map((aircraft) => {
    let ac = withMaintenance(aircraft);

    // Parts arrived: rectify the no-go defect(s) and put the tail back on watch.
    if (ac.aogUntilDate && String(dateStr) >= String(ac.aogUntilDate)) {
      const grounded = ac.defects.filter((d) => d.status === 'OPEN' && d.kind === 'NO_GO' && !inspectionPending(d));
      for (const defect of grounded) {
        ac = watchEntry(ac, defect, dateStr);
        messages.push(mxMessage({
          dateStr,
          reg: ac.reg,
          severity: 'INFO',
          title: `RETURNED TO SERVICE — ${ac.reg}`,
          body: `${defect.title} WAS RECTIFIED ON ARRIVAL OF PARTS AND THE AIRCRAFT HAS RETURNED TO SERVICE.`,
          kind: 'aog-cleared',
          defectId: defect.id
        }));
      }
      ac = { ...ac, aogUntilDate: null };
      if (grounded.length === 0) {
        messages.push(mxMessage({
          dateStr,
          reg: ac.reg,
          severity: 'INFO',
          title: `RETURNED TO SERVICE — ${ac.reg}`,
          body: 'AOG HOLD EXPIRED; THE AIRCRAFT HAS RETURNED TO SERVICE.',
          kind: 'aog-cleared',
          defectId: null
        }));
      }
    }

    // Expired or due-today MEL items are worked automatically.
    const due = ac.defects.filter((d) => d.status === 'DEFERRED' && d.dueDate && daysBetween(dateStr, d.dueDate) <= 0);
    for (const candidate of due) {
      let defect = ac.defects.find((d) => d.id === candidate.id);
      if (!defect) continue;
      let fixed = false;
      let attempts = 0;
      for (let i = 0; i < p.melAttempts; i += 1) {
        const result = attemptFix(ac, defect.id, { rng, dateStr });
        ac = result.aircraft;
        attempts += 1;
        if (result.outcome === 'FIXED') {
          fixed = true;
          break;
        }
        defect = ac.defects.find((d) => d.id === candidate.id);
        if (!defect) {
          fixed = true;
          break;
        }
      }
      if (fixed) {
        messages.push(mxMessage({
          dateStr,
          reg: ac.reg,
          severity: 'INFO',
          title: `MEL ITEM RECTIFIED — ${ac.reg}`,
          body: `${candidate.title} WAS RECTIFIED WHEN ITS MEL INTERVAL EXPIRED (${attempts} ATTEMPT${attempts === 1 ? '' : 'S'}).`,
          kind: 'mel-rectified',
          defectId: candidate.id
        }));
      } else {
        const days = pickAogDays(p, rng);
        const aogUntilDate = addDays(dateStr, days);
        ac = { ...ac, aogUntilDate };
        messages.push(mxMessage({
          dateStr,
          reg: ac.reg,
          severity: 'CRITICAL',
          title: `AIRCRAFT AOG — ${ac.reg}`,
          body: `${candidate.title}: MEL INTERVAL EXPIRED AND THE ITEM COULD NOT BE RECTIFIED AFTER ${attempts} ATTEMPT${attempts === 1 ? '' : 'S'}. AOG UNTIL ${aogUntilDate} (${days} DAY${days === 1 ? '' : 'S'}).`,
          kind: 'mel-aog',
          defectId: candidate.id
        }));
      }
    }

    // Expiring MEL warning (deferred items untouched by the due-date work above).
    for (const defect of ac.defects.filter((d) => d.status === 'DEFERRED' && d.dueDate)) {
      const daysLeft = daysBetween(dateStr, defect.dueDate);
      if (daysLeft >= 0 && daysLeft <= MEL_WARNING_DAYS) {
        messages.push(mxMessage({
          dateStr,
          reg: ac.reg,
          severity: 'WARNING',
          title: `MEL EXPIRING — ${ac.reg}`,
          body: `${defect.title} (CAT ${defect.category}) IS DUE ${defect.dueDate} — ${daysLeft === 0 ? 'TODAY' : `${daysLeft} DAY${daysLeft === 1 ? '' : 'S'} LEFT`}.`,
          kind: 'mel-expiring',
          defectId: defect.id
        }));
      }
    }

    // Any OPEN item from an older save (or a mid-day state) is processed now too.
    if (ac.defects.some((d) => d.status === 'OPEN')) {
      const controlled = runMaintenanceControl(ac, { rng, dateStr, policy: p });
      ac = controlled.aircraft;
      for (const msg of controlled.messages) messages.push(msg);
    }

    // A deferred set left over from a prior AOG/expiry still needs a release before dispatch.
    if (evaluateAircraft(ac, dateStr).status === MX_STATUS.RELEASE_REQUIRED) {
      try {
        ac = signMaintenanceRelease(ac, { signedBy: SIGNER, dateStr }).aircraft;
      } catch {
        // Leave it for the manual release flow if the set changed underneath us.
      }
    }

    return ac;
  });

  return { fleetState: nextFleet, messages };
}

/**
 * Find a dispatchable replacement tail at the same station, preferring the same variant.
 */
export function findReplacementTail(fleetState, reg, { station = null, dateStr, variantPreference = null } = {}) {
  const pool = (Array.isArray(fleetState) ? fleetState : [])
    .filter((ac) => ac && ac.reg !== reg)
    .filter((ac) => (station ? ac.currentStation === station : true))
    .filter((ac) => evaluateAircraft(ac, dateStr).dispatchable);
  pool.sort((a, b) => {
    const av = variantPreference && a.variant === variantPreference ? 0 : 1;
    const bv = variantPreference && b.variant === variantPreference ? 0 : 1;
    return (av - bv) || String(a.reg).localeCompare(String(b.reg));
  });
  return pool[0] || null;
}
