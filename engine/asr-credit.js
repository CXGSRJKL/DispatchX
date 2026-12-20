import { validateNarrative } from './asr-narrative.js';

// ASR task 03: apply the safety-report credit to a logbook entry. Pure: never mutates its arguments.
export function applyAsrCredit(entry, { eventId, narrative, filedAtIso } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  const entryOk = entry !== null && typeof entry === 'object';
  const fdm = entryOk && entry.fdm !== null && typeof entry.fdm === 'object' ? entry.fdm : null;
  if (!fdm || !Array.isArray(fdm.events)) return fail('NO_FDM');
  const idx = fdm.events.findIndex((e) => e !== null && typeof e === 'object' && e.id === eventId);
  if (idx === -1) return fail('NO_SUCH_EVENT');
  const event = fdm.events[idx];
  if (event.level !== 'WARNING' || event.status !== 'VALID') return fail('NOT_REPORTABLE');
  const asr = Array.isArray(entry.asr) ? entry.asr : [];
  if (asr.some((a) => a !== null && typeof a === 'object' && a.eventId === eventId)) return fail('ALREADY_FILED');
  const checked = validateNarrative(narrative);
  if (!checked.ok) return fail(checked.reason);
  const text = checked.text;
  const creditPts = Number(event.points) > 0 ? 1 : 0;
  const events = fdm.events.map((e, i) => (i === idx ? { ...e, points: Math.max(0, (Number(e.points) || 0) - creditPts) } : e));
  const newEntry = {
    ...entry,
    fdm: { ...fdm, points: Math.max(0, (Number(fdm.points) || 0) - creditPts), events },
    asr: [...asr, { eventId, code: event.code, filedAt: filedAtIso, narrative: text, creditPts }]
  };
  return { ok: true, entry: newEntry, creditPts };
}
