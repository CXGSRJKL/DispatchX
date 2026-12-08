/**
 * Settings card block for the optional Jev AI decision layer. Pure template string; every dynamic
 * value (including the saved key and any calibration cell) is escaped here.
 */

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderAiSettings({ aiDecisions = false, jevApiKey = '', statusText = 'off', calibrationRowsHtml = '' } = {}) {
  return `
    <div style="border-top:1px solid var(--border);padding-top:10px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <strong>Jev AI decision layer (optional)</strong>
        <span class="badge badge-neutral mono" id="jev-status">${esc(statusText)}</span>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;margin-top:8px;">
        <input id="set-ai-decisions" type="checkbox" ${aiDecisions ? 'checked' : ''} />
        <span>Use Jev AI for context-aware event odds and decision outcomes (optional)</span>
      </label>
      <div class="grid-2" style="gap:10px;margin-top:8px;align-items:end;">
        <div>
          <label for="set-jev-key" class="field-label">TypeSafe / Jev API key</label>
          <input id="set-jev-key" type="password" value="${esc(jevApiKey)}" placeholder="Sent only to api.typesafe.ai by the local bridge" class="input mono" autocomplete="off" />
        </div>
        <div style="display:flex;gap:8px;">
          <button id="btn-test-jev" type="button" class="btn btn-sm">Test Jev key</button>
        </div>
      </div>
      <div class="muted" style="font-size:12px;margin-top:6px;">Off by default. Only the whitelisted flight context is sent (see README). Without it the engine behaves exactly as before.</div>
      <div style="margin-top:8px;">
        <div class="field-label" style="margin:0;">Plausibility calibration (vendor claim check)</div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>p bucket</th><th>Asked</th><th>Fired</th><th>Observed</th></tr></thead>
            <tbody>${calibrationRowsHtml || '<tr><td colspan="4" class="muted">No calibration samples yet.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>`;
}
