/**
 * Settings card block for the optional Jev AI decision layer. Pure template string; every dynamic
 * value (including the saved key and any calibration cell) is escaped here.
 */

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderAiSettings({ aiDecisions = false, jevApiKey = '', statusText = 'off', calibrationRowsHtml = '' } = {}) {
  return `
    <div class="u-border-top u-pt-10">
      <div class="u-flex u-justify-between u-items-center u-gap-8 u-flex-wrap">
        <strong>Jev AI decision layer (optional)</strong>
        <span class="badge badge-neutral mono" id="jev-status">${esc(statusText)}</span>
      </div>
      <label class="u-flex u-items-center u-gap-8 u-fs-13 u-cursor-pointer u-mt-8">
        <input id="set-ai-decisions" type="checkbox" ${aiDecisions ? 'checked' : ''} />
        <span>Use Jev AI for context-aware event odds and decision outcomes (optional)</span>
      </label>
      <div class="grid-2 u-gap-10 u-mt-8 u-items-end">
        <div>
          <label for="set-jev-key" class="field-label">TypeSafe / Jev API key</label>
          <input id="set-jev-key" type="password" value="${esc(jevApiKey)}" placeholder="Sent only to api.typesafe.ai by the local bridge" class="input mono" autocomplete="off" />
        </div>
        <div class="u-flex u-gap-8">
          <button id="btn-test-jev" type="button" class="btn btn-sm">Test Jev key</button>
        </div>
      </div>
      <div class="muted u-fs-12 u-mt-6">Off by default. Only the whitelisted flight context is sent (see README). Without it the engine behaves exactly as before.</div>
      <div class="u-mt-8">
        <div class="field-label u-m-0">Plausibility calibration (vendor claim check)</div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>p bucket</th><th>Asked</th><th>Fired</th><th>Observed</th></tr></thead>
            <tbody>${calibrationRowsHtml || '<tr><td colspan="4" class="muted">No calibration samples yet.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>`;
}
