/**
 * NOTAM card for the dispatch briefing: highlighted notices per airport, the rest folded away.
 * NOTAM text comes from outside, so every dynamic string is escaped.
 */
import { NOTAM_KINDS } from '../engine/notams.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const KIND_BADGE = {
  AIRPORT_CLOSED: 'badge-danger',
  RUNWAY_CLOSED: 'badge-danger',
  TAXIWAY_CLOSED: 'badge-warn',
  STAND_CLOSED: 'badge-warn',
  OBSTACLE: 'badge-warn',
  WORKS: 'badge-gold',
  RESTRICTED: 'badge-gold'
};

const TIMING_TEXT = {
  CHECK: 'Check the hours',
  OFF_HOURS: 'Outside its hours for this flight',
  LATER: 'Starts after this flight',
  ENDED: 'Ends before this flight'
};

/** 2026-12-21T02:00:00.000Z -> "21 Dec 0200Z" (with the year when it is not the flight's year). */
function shortTime(iso, atIso) {
  const d = new Date(iso);
  const month = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  const year = atIso && new Date(atIso).getUTCFullYear() === d.getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`;
  return `${d.getUTCDate()} ${month}${year} ${iso.slice(11, 13)}${iso.slice(14, 16)}Z`;
}

function validity(n, atIso) {
  const from = n.validFrom ? shortTime(n.validFrom, atIso) : 'now';
  const to = n.validTo ? `${shortTime(n.validTo, atIso)}${n.validToEstimated ? ' (est)' : ''}` : 'permanent';
  return `${from} to ${to}${n.schedule ? ` · ${n.schedule}` : ''}`;
}

function noticeRow(n, atIso) {
  const applies = n.timing === 'ACTIVE' || n.timing === 'CHECK';
  const badge = n.kind ? `<span class="badge ${applies ? KIND_BADGE[n.kind] : 'badge-neutral'}">${esc(NOTAM_KINDS[n.kind].label)}</span>` : '';
  const timing = TIMING_TEXT[n.timing] ? `<span class="badge badge-neutral">${esc(TIMING_TEXT[n.timing])}</span>` : '';
  return `
    <div style="padding:8px 0;border-top:1px solid var(--border);">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
        ${badge}${timing}
        <span class="mono muted" style="font-size:11px;">${esc(n.id)} · ${esc(validity(n, atIso))}</span>
      </div>
      <div class="mono" style="font-size:12px;margin-top:4px;white-space:pre-line;overflow-wrap:anywhere;">${esc(n.text)}</div>
      ${n.hold ? `<div class="muted" style="font-size:12px;margin-top:4px;">Not placed in the sim: ${esc(n.hold)}</div>` : ''}
    </div>`;
}

function othersBlock(airport) {
  if (airport.others.length === 0) return '';
  const counts = new Map();
  for (const n of airport.others) counts.set(n.subject, (counts.get(n.subject) || 0) + 1);
  const summary = [...counts].sort((a, b) => b[1] - a[1]).map(([subject, count]) => `${count} ${subject.toLowerCase()}`).join(', ');
  return `
    <details style="border-top:1px solid var(--border);padding-top:8px;">
      <summary class="muted" style="cursor:pointer;font-size:12px;">Other notices: ${esc(summary)}</summary>
      ${airport.others.map((n) => noticeRow(n, airport.at)).join('')}
    </details>`;
}

function airportBlock(airport) {
  const active = airport.highlights.filter((n) => n.timing === 'ACTIVE' || n.timing === 'CHECK').length;
  const total = airport.highlights.length + airport.others.length;
  const status = total === 0
    ? 'No NOTAMs in this OFP'
    : `${active} to note${airport.at ? ` around ${shortTime(airport.at, airport.at)}` : ''} · ${total} in total`;
  return `
    <section style="margin-top:14px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <strong>${esc(airport.role)} <span class="mono">${esc(airport.icao)}</span></strong>
        <span class="muted" style="font-size:12px;">${esc(status)}</span>
      </div>
      ${airport.highlights.map((n) => noticeRow(n, airport.at)).join('')}
      ${othersBlock(airport)}
    </section>`;
}

/** On/off control and status for showing the notices in the sim. */
export function renderNotamSceneControl(scene, { bridgeOnline = true } = {}) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const shown = scene.shown?.length
    ? `${scene.airport}: ${plural(scene.shown.length, 'notice')} shown with ${plural(scene.objects, 'object')} (${scene.shown.join(', ')}).`
    : (scene.airport ? `${scene.airport}: no objects placed.` : '');
  const reasons = (list, what) => (scene.enabled && list?.length ? `
    <details style="margin-top:6px;">
      <summary class="muted" style="cursor:pointer;font-size:12px;">${esc(plural(list.length, 'notice'))} ${what}</summary>
      ${list.map((n) => `<div class="muted" style="font-size:12px;margin-top:4px;"><span class="mono">${esc(n.id)}</span>: ${esc(n.reason)}</div>`).join('')}
    </details>` : '');
  const missing = scene.enabled && scene.missingModels?.length
    ? `<div class="muted" style="font-size:12px;margin-top:4px;">Not found in the sim: ${esc(scene.missingModels.join(', '))}. Restart MSFS after an update of DispatchX.</div>`
    : '';
  const underground = scene.enabled && scene.underground?.length
    ? `<div class="muted" style="font-size:12px;margin-top:4px;">Removed because they ended up underground: ${esc(scene.underground.join(', '))}.</div>`
    : '';
  return `
    <label style="display:flex;gap:8px;align-items:center;">
      <input id="notam-scene-enabled" type="checkbox" ${scene.enabled ? 'checked' : ''} ${bridgeOnline ? '' : 'disabled'} />
      Show NOTAM closures and cranes in the sim (experimental)
    </label>
    <div class="muted" style="font-size:12px;margin-top:6px;">${esc([shown, scene.message].filter(Boolean).join(' ') || 'Uses models you already have. Switch it off at any time to remove them.')}</div>
    ${missing}${underground}${reasons(scene.partial, 'only partly shown')}${reasons(scene.notShown, 'not shown')}`;
}

/** `ofp` is the pulled SimBrief summary; `flight` holds the ICAO codes of the flight on screen. */
export function renderNotamBriefing(ofp, flight = {}) {
  const airports = Array.isArray(ofp?.notams) ? ofp.notams : [];
  if (airports.length === 0) return '';
  const otherFlight = (flight.orig && ofp.orig && flight.orig !== ofp.orig) || (flight.dest && ofp.dest && flight.dest !== ofp.dest);
  const issued = ofp.ofpTime ? ` · OFP made ${shortTime(ofp.ofpTime, ofp.ofpTime)}` : '';
  return `
    <div id="notam-panel" class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h3 class="card-title">NOTAMs</h3>
          <div class="muted">Closures, cranes, works and restrictions from your SimBrief OFP${esc(issued)} · simulation only</div>
        </div>
      </div>
      ${otherFlight ? `<div class="badge badge-warn" style="white-space:normal;">This OFP is for ${esc(ofp.orig)} → ${esc(ofp.dest)}, not the flight on this page.</div>` : ''}
      ${airports.map(airportBlock).join('')}
    </div>`;
}
