// ASR task 02: FDM events from a logbook entry that can still be reported.
export function reportableEvents(entry) {
  const ok = (v) => v !== null && typeof v === 'object';
  const events = ok(entry) && ok(entry.fdm) && Array.isArray(entry.fdm.events) ? entry.fdm.events : [];
  const asr = ok(entry) && Array.isArray(entry.asr) ? entry.asr : [];
  const filed = new Set(asr.filter(ok).map((a) => a.eventId));
  return events
    .filter((e) => ok(e) && e.level === 'WARNING' && e.status === 'VALID' && !filed.has(e.id))
    .map((e) => ({ id: e.id, code: e.code, label: e.label }));
}