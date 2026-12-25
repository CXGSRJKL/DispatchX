/** Noise abatement: the briefing card, the checks of a flight, and the pilot's "do not score" marks. */

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const RESULT = {
  MET: ['badge-success', 'Met'],
  MISSED: ['badge-warn', 'Missed'],
  EXCUSED: ['badge-neutral', 'Excused'],
  NOT_CHECKED: ['badge-neutral', 'Not checked']
};

/** One row per check. */
export function renderNoiseChecks(checks) {
  const rows = (Array.isArray(checks) ? checks : []).map((c) => {
    const [badge, text] = RESULT[c.result] || ['badge-neutral', c.result];
    const note = c.result === 'MISSED' && !c.scored ? ' · for information, no points' : '';
    return `
      <div style="display:flex;align-items:center;gap:10px;margin-top:6px;">
        <span class="badge ${badge}" style="min-width:74px;text-align:center;">${esc(text)}</span>
        <div style="flex:1;min-width:0;font-size:12px;"><strong>${esc(c.label)}</strong> <span class="muted">${esc(c.icao)} · ${esc(c.detail)}${note}</span></div>
      </div>`;
  }).join('');
  return rows ? `<div style="margin-top:8px;">${rows}</div>` : '';
}

/** `briefing` comes from noiseBriefing(). Empty when neither airport has rules here. */
export function renderNoiseBriefing(briefing) {
  if (!Array.isArray(briefing) || briefing.length === 0) return '';
  const blocks = briefing.map((b) => `
    <section style="margin-top:12px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;">
        <strong>${b.stage === 'departure' ? 'Departure' : 'Arrival'} <span class="mono">${esc(b.icao)}</span> ${esc(b.name)}</strong>
        <span class="muted" style="font-size:12px;">${esc([b.local && `planned ${b.local}`, b.runway && `runway ${b.runway}`].filter(Boolean).join(' · '))}</span>
      </div>
      ${b.warnings.map((w) => `<div style="margin-top:6px;font-size:13px;"><span class="badge badge-warn">Check</span> ${esc(w)}</div>`).join('')}
      <ul style="margin:6px 0 0;padding-left:18px;font-size:13px;">${b.rules.map((r) => `<li style="margin-top:4px;">${esc(r)}</li>`).join('')}</ul>
      <div class="muted" style="font-size:11px;margin-top:4px;">${esc(b.source)}</div>
    </section>`).join('');
  return `
    <div class="card" style="margin-bottom:16px;">
      <h3 class="card-title">Noise abatement</h3>
      <div class="muted" style="font-size:12px;margin-top:4px;">Safety and ATC instructions always come first. Times are those set in the sim.</div>
      ${blocks}
    </div>`;
}

/** Live checks and the two marks, on the ACARS panel. `stages` are those with rules for this flight. */
export function renderNoiseStatus(noise, stages) {
  if (!noise || !stages?.length) return '';
  const boxes = stages.map((stage) => `
    <label style="display:inline-flex;align-items:center;gap:6px;">
      <input type="checkbox" data-noise-excused="${esc(stage)}" ${noise.excused?.[stage] ? 'checked' : ''} />
      ${stage === 'departure' ? 'Departure' : 'Arrival'}
    </label>`).join('');
  return `
    <div style="margin-top:10px;font-size:12px;">
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
        <span>Do not score noise rules (ATC instruction or safety):</span>${boxes}
      </div>
      ${renderNoiseChecks(noise.checks)}
    </div>`;
}
