import { applyAsrCredit } from './asr-credit.js';
import { makeMessage, pushMessages } from './ioc.js';

// ASR task 04: file a safety report against a logbook entry. Pure: never mutates its arguments.
export function fileSafetyReport(state, { legId, eventId, narrative, nowIso } = {}) {
  const fail = (reason) => ({ ok: false, reason, state });
  const src = state !== null && typeof state === 'object' ? state : {};
  const logbook = Array.isArray(src.logbook) ? src.logbook : [];
  const idx = logbook.findIndex((e) => e !== null && typeof e === 'object' && e.legId === legId);
  if (idx === -1) return fail('NO_SUCH_FLIGHT');
  const credited = applyAsrCredit(logbook[idx], { eventId, narrative, filedAtIso: nowIso });
  if (!credited.ok) return fail(credited.reason);
  const { entry: newEntry, creditPts } = credited;
  const careerStats = src.careerStats !== null && typeof src.careerStats === 'object' ? src.careerStats : {};
  const fdm = careerStats.fdm !== null && typeof careerStats.fdm === 'object' ? careerStats.fdm : {};
  const points = Math.max(0, (Number(fdm.points) || 0) - creditPts);
  const asrFiled = (Number(fdm.asrFiled) || 0) + 1;
  const msg = makeMessage({
    source: 'FDM',
    severity: 'INFO',
    title: `SAFETY REPORT FILED — ${newEntry.flightNumber}`,
    body: `SAFETY REPORT RECEIVED — ${newEntry.flightNumber} ${newEntry.orig}-${newEntry.dest} ${newEntry.dateStr}. EVENT ${eventId} CREDITED ${creditPts} POINT(S).`,
    reg: newEntry.aircraftReg || '',
    flight: newEntry.flightNumber || '',
    dateStr: newEntry.dateStr || '',
    kind: 'asr-filed',
    key: `asr:${legId}:${eventId}`
  });
  return {
    ok: true,
    state: {
      ...src,
      careerStats: { ...careerStats, fdm: { ...fdm, points, asrFiled } },
      logbook: logbook.map((e, i) => (i === idx ? newEntry : e)),
      opsMessages: pushMessages(src.opsMessages, [msg])
    }
  };
}