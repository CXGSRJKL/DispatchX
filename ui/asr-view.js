/**
 * ASR (air-safety report) panel: one row per valid WARNING event of a logbook entry. An unfiled
 * event gets a narrative form with a file button; a filed event shows FILED, its credit and the
 * narrative. Every dynamic string is escaped.
 */

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Render the safety-report panel for one logbook entry; '' when it has no valid WARNING event. */
export function renderAsrPanel(entry) {
  const events = (Array.isArray(entry?.fdm?.events) ? entry.fdm.events : []).filter((e) => e && e.level === 'WARNING' && e.status === 'VALID');
  if (events.length === 0) return '';
  const filed = new Map();
  for (const rec of Array.isArray(entry?.asr) ? entry.asr : []) {
    if (rec && rec.eventId != null) filed.set(String(rec.eventId), rec);
  }
  const legId = String(entry?.legId ?? '');
  const rows = events.map((e) => {
    const rec = filed.get(String(e.id));
    if (rec) {
      return `
        <div class="u-flex u-items-center u-gap-10 u-mt-6" data-asr-filed="${esc(rec.eventId)}">
          <span class="badge badge-neutral mono u-minw-74 u-text-center">FILED</span>
          <div class="u-flex-1 u-minw-0">
            <div class="u-fs-12"><strong>${esc(e.label)}</strong> <span class="mono muted">-${esc(rec.creditPts)} PT</span></div>
            <div class="mono muted u-fs-11">${esc(rec.narrative)}</div>
          </div>
        </div>`;
    }
    return `
      <div class="u-mt-6">
        <div class="u-fs-12"><strong>${esc(e.label)}</strong></div>
        <textarea class="u-w-full u-boxsizing" data-asr-narrative="${esc(e.id)}" maxlength="600" rows="3"></textarea>
        <button data-asr-file="${esc(legId)}|${esc(e.id)}" type="button">File report</button>
        <span class="mono muted u-fs-11">Filing a narrative earns 1 point.</span>
      </div>`;
  }).join('');
  return `<div class="u-mt-6">${rows}</div>`;
}