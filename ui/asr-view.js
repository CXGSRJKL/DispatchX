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
        <div data-asr-filed="${esc(rec.eventId)}" style="display:flex;align-items:center;gap:10px;margin-top:6px;">
          <span class="badge badge-neutral mono" style="min-width:74px;text-align:center;">FILED</span>
          <div style="flex:1;min-width:0;">
            <div style="font-size:12px;"><strong>${esc(e.label)}</strong> <span class="mono muted">-${esc(rec.creditPts)} PT</span></div>
            <div class="mono muted" style="font-size:11px;">${esc(rec.narrative)}</div>
          </div>
        </div>`;
    }
    return `
      <div style="margin-top:6px;">
        <div style="font-size:12px;"><strong>${esc(e.label)}</strong></div>
        <textarea data-asr-narrative="${esc(e.id)}" maxlength="600" rows="3" style="width:100%;box-sizing:border-box;"></textarea>
        <button data-asr-file="${esc(legId)}|${esc(e.id)}" type="button">File report</button>
        <span class="mono muted" style="font-size:11px;">Filing a narrative earns 1 point.</span>
      </div>`;
  }).join('');
  return `<div style="margin-top:6px;">${rows}</div>`;
}