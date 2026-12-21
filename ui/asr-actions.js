import { fileSafetyReport } from '../engine/asr-career.js';

const MESSAGES = {
  NO_SUCH_FLIGHT: 'That flight is no longer in the logbook.',
  NO_SUCH_EVENT: 'That event is not on this flight.',
  NOT_REPORTABLE: 'Only warning events can be reported.',
  ALREADY_FILED: 'A report was already filed for this event.',
  NO_FDM: 'This flight has no flight-data record.',
  NARRATIVE_TOO_SHORT: 'Write at least 20 characters.',
  NARRATIVE_TOO_LONG: 'Keep the report under 600 characters.'
};

export function submitAsr(state, input, nowIso) {
  const { legId, eventId, narrative } = input ?? {};
  const result = fileSafetyReport(state, { legId, eventId, narrative, nowIso });
  if (!result.ok) {
    return { ok: false, state, message: MESSAGES[result.reason] ?? 'Could not file the report.' };
  }
  const entry = result.state.logbook.find((e) => e?.legId === legId);
  const record = entry?.asr?.find((a) => a?.eventId === eventId);
  const credit = record?.creditPts ?? 0;
  return { ok: true, state: result.state, message: `Safety report filed: ${credit} ${credit === 1 ? 'point' : 'points'} credited.` };
}
