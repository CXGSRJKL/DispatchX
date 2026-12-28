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
      <div class="u-flex u-items-center u-gap-10 u-mt-6">
        <span class="badge ${badge} u-minw-74 u-text-center">${esc(text)}</span>
        <div class="u-flex-1 u-minw-0 u-fs-12"><strong>${esc(c.label)}</strong> <span class="muted">${esc(c.icao)} · ${esc(c.detail)}${note}</span></div>
      </div>`;
  }).join('');
  return rows ? `<div class="u-mt-8">${rows}</div>` : '';
}

/** `briefing` comes from noiseBriefing(). Empty when neither airport has rules here. */
export function renderNoiseBriefing(briefing) {
  if (!Array.isArray(briefing) || briefing.length === 0) return '';
  const blocks = briefing.map((b) => `
    <section class="u-mt-12">
      <div class="u-flex u-flex-wrap u-justify-between u-gap-8">
        <strong>${b.stage === 'departure' ? 'Departure' : 'Arrival'} <span class="mono">${esc(b.icao)}</span> ${esc(b.name)}</strong>
        <span class="muted u-fs-12">${esc([b.local && `planned ${b.local}`, b.runway && `runway ${b.runway}`].filter(Boolean).join(' · '))}</span>
      </div>
      ${b.warnings.map((w) => `<div class="u-mt-6 u-fs-13"><span class="badge badge-warn">Check</span> ${esc(w)}</div>`).join('')}
      <ul class="u-m-6-0-0 u-pl-18 u-fs-13">${b.rules.map((r) => `<li class="u-mt-4">${esc(r)}</li>`).join('')}</ul>
      <div class="muted u-fs-11 u-mt-4">${esc(b.source)}</div>
    </section>`).join('');
  return `
    <div class="card u-mb-16">
      <h3 class="card-title">Noise abatement</h3>
      <div class="muted u-fs-12 u-mt-4">Safety and ATC instructions always come first. Times are those set in the sim.</div>
      ${blocks}
    </div>`;
}

/** Live checks and the two marks, on the ACARS panel. `stages` are those with rules for this flight. */
export function renderNoiseStatus(noise, stages) {
  if (!noise || !stages?.length) return '';
  const boxes = stages.map((stage) => `
    <label class="u-inline-flex u-items-center u-gap-6">
      <input type="checkbox" data-noise-excused="${esc(stage)}" ${noise.excused?.[stage] ? 'checked' : ''} />
      ${stage === 'departure' ? 'Departure' : 'Arrival'}
    </label>`).join('');
  return `
    <div class="u-mt-10 u-fs-12">
      <div class="u-flex u-flex-wrap u-gap-12 u-items-center">
        <span>Do not score noise rules (ATC instruction or safety):</span>${boxes}
      </div>
      ${renderNoiseChecks(noise.checks)}
    </div>`;
}
