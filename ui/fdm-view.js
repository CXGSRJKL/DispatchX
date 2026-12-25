/**
 * Flight-data (FDM) report rendering: one row per event with a small onset trace, the value against
 * its limit, and the data-quality flags. Every dynamic string is escaped.
 */

import { renderNoiseChecks } from './noise-view.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const LEVEL_BADGE = { WARNING: 'badge-danger', CAUTION: 'badge-warn', INFO: 'badge-neutral' };
const STATUS_TEXT = { INDETERMINATE: 'Indeterminate (data quality)', RESOLVED: 'Resolved by go-around' };

/** Inline SVG sparkline of an event trace, with the onset marked and the limit as a dashed line. */
export function fdmSparkline(trace, limit = null, { width = 140, height = 30 } = {}) {
  const values = Array.isArray(trace?.values) ? trace.values : [];
  const points = values.map((v, i) => [i, Number(v)]).filter(([, v]) => Number.isFinite(v));
  if (points.length < 2) return '';
  const ys = points.map(([, v]) => v);
  const hasLimit = Number.isFinite(Number(limit));
  const lo = Math.min(...ys, ...(hasLimit ? [Number(limit)] : []));
  const hi = Math.max(...ys, ...(hasLimit ? [Number(limit)] : []));
  const span = hi - lo || 1;
  const n = Math.max(1, values.length - 1);
  const x = (i) => ((i / n) * (width - 4) + 2).toFixed(1);
  const y = (v) => (height - 3 - ((v - lo) / span) * (height - 6)).toFixed(1);
  const path = points.map(([i, v], k) => `${k === 0 ? 'M' : 'L'}${x(i)},${y(v)}`).join(' ');
  const onset = Number(trace.onsetIndex);
  const onsetLine = Number.isFinite(onset)
    ? `<line x1="${x(onset)}" x2="${x(onset)}" y1="1" y2="${height - 1}" stroke="currentColor" stroke-opacity="0.35" stroke-width="1"/>`
    : '';
  const limitLine = hasLimit
    ? `<line x1="2" x2="${width - 2}" y1="${y(Number(limit))}" y2="${y(Number(limit))}" stroke="var(--danger, #c0392b)" stroke-dasharray="3 3" stroke-width="1"/>`
    : '';
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`${trace.param || 'value'} trace`)}">${limitLine}${onsetLine}<path d="${path}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
}

function valueText(e) {
  const v = Number(e.value);
  if (!Number.isFinite(v)) return '';
  const digits = { g: 2, deg: 1 }[e.unit] ?? 0;
  const show = (x) => Math.abs(x).toFixed(digits);
  const limit = Number(e.limit);
  return `${show(v)} ${e.unit}${Number.isFinite(limit) ? ` (limit ${show(limit)})` : ''}`;
}

export function renderFdmEvents(fdm) {
  const events = Array.isArray(fdm?.events) ? fdm.events : [];
  // Missed rules that cost a point are among the events already.
  const noise = renderNoiseChecks((Array.isArray(fdm?.noise) ? fdm.noise : []).filter((c) => !(c.scored && c.result === 'MISSED')));
  if (events.length === 0) {
    return `<div class="mono muted" style="font-size:11px;margin-top:6px;">No flight-data events. Clean flight.</div>${noise}`;
  }
  const rows = events.map((e) => {
    const badge = e.status === 'VALID' ? (LEVEL_BADGE[e.level] || 'badge-neutral') : 'badge-neutral';
    const status = e.status === 'VALID' ? e.level : (STATUS_TEXT[e.status] || e.status);
    const detail = [
      valueText(e),
      ...(e.reasons || []),
      ...(e.dataQuality?.length ? [`data: ${e.dataQuality.join(', ')}`] : []),
      Number.isFinite(Number(e.aglFt)) && e.aglFt > 0 ? `${e.aglFt} ft AGL` : ''
    ].filter(Boolean).join(' · ');
    return `
      <div style="display:flex;align-items:center;gap:10px;margin-top:6px;">
        <span class="badge ${badge} mono" style="min-width:74px;text-align:center;">${esc(status)}</span>
        <div style="flex:1;min-width:0;">
          <div style="font-size:12px;"><strong>${esc(e.label)}</strong>${Number(e.points) > 0 ? ` <span class="mono muted">+${esc(e.points)} pts</span>` : ''}</div>
          <div class="mono muted" style="font-size:11px;">${esc(detail)}</div>
        </div>
        <span class="muted">${e.trace ? fdmSparkline(e.trace, e.limit) : ''}</span>
      </div>`;
  }).join('');
  return `<div style="margin-top:6px;">${rows}</div>${noise}`;
}
