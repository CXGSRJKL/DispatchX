/**
 * Fuel release sign-off card for the Dispatch tab.
 * The pilot signs the final fuel on board; that is the go-ahead to refuel (GSX Pro or the aircraft's own flow),
 * and the bridge then tracks fuel on board against the release.
 */

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));

const STATUS_BADGE = {
  NONE: ['badge-neutral', 'NOT RELEASED'],
  RELEASED: ['badge-gold', 'RELEASED — AWAITING REFUEL'],
  REFUELING: ['badge-warn', 'REFUELLING'],
  COMPLETE: ['badge-success', 'FUEL COMPLETE'],
  DISCREPANCY: ['badge-warn', 'FUEL DISCREPANCY']
};

function isCurrent(fr, rel) {
  return fr && fr.status && fr.status !== 'NONE'
    && fr.flightNumber === rel.flightNumber
    && fr.aircraftReg === rel.aircraft.reg
    && fr.finalFuelKg === rel.fuel.blockFuelKg;
}

function isStale(fr, rel) {
  return fr && fr.status && fr.status !== 'NONE'
    && fr.flightNumber === rel.flightNumber
    && !isCurrent(fr, rel);
}

export function renderFuelReleasePanel(root, ctx) {
  if (!root) return;
  const rel = ctx.release;
  const fr = ctx.fuelRelease || { status: 'NONE', gsx: {} };
  const pilot = ctx.pilot;
  const current = isCurrent(fr, rel);
  const stale = isStale(fr, rel);
  const status = current ? fr.status : 'NONE';
  const [badgeClass, badgeText] = STATUS_BADGE[status] || STATUS_BADGE.NONE;
  const block = rel.fuel.blockFuelKg;
  const extra = rel.fuel.extraFuelKg;
  const gsx = fr.gsx || {};
  const req = gsx.request;
  const online = ctx.bridgeOnline;

  // The bridge streams state about once a second; do not rebuild the sign-off form (and wipe typing) unless it changed.
  const renderKey = JSON.stringify(current
    ? { fr, online, sim: ctx.simConnected }
    : { mx: ctx.maintenanceBlocked, block, extra, flt: rel.flightNumber, reg: rel.aircraft.reg, online, stale, frFinal: fr.finalFuelKg, frReg: fr.aircraftReg, name: pilot.name, auto: pilot.gsxAutoRefuel, menu: pilot.gsxRefuelMenuChoice });
  if (root.dataset.frKey === renderKey) return;
  root.dataset.frKey = renderKey;

  let body;
  if (!current) {
    body = `
      ${stale ? `<div class="badge badge-warn" style="width:100%;padding:6px 10px;margin-bottom:10px;">The plan changed after signing (released ${fmt(fr.finalFuelKg)} kg, plan is now ${fmt(block)} kg${fr.aircraftReg !== rel.aircraft.reg ? `, tail ${esc(fr.aircraftReg)} → ${esc(rel.aircraft.reg)}` : ''}). Sign again to re-release.</div>` : ''}
      <div class="grid-3" style="gap:10px;margin-bottom:12px;">
        <div class="kpi-card"><div class="kpi-label">Planned Block Fuel</div><div class="kpi-val mono">${fmt(block - extra)}</div><div class="muted mono">kg · from loadsheet</div></div>
        <div class="kpi-card"><div class="kpi-label">Captain Extra</div><div class="kpi-val mono">+${fmt(extra)}</div><div class="muted mono">kg · set in Fuel Planner</div></div>
        <div class="kpi-card"><div class="kpi-label">Final Fuel On Board</div><div class="kpi-val mono" style="color:var(--jade-text);">${fmt(block)}</div><div class="muted mono">kg · to be released</div></div>
      </div>
      <form id="fr-sign-form" style="display:grid;gap:10px;">
        <div class="grid-2" style="gap:10px;">
          <div>
            <label for="fr-signer" class="field-label">Released by</label>
            <input id="fr-signer" class="input" maxlength="80" value="${esc(pilot.name)}" required />
          </div>
          <div>
            <label class="field-label" for="fr-auto">GSX Pro</label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
              <input id="fr-auto" type="checkbox" ${pilot.gsxAutoRefuel ? 'checked' : ''} />
              <span>Ask GSX to start refuelling when I sign (experimental)</span>
            </label>
            <div id="fr-menu-row" style="margin-top:6px;${pilot.gsxAutoRefuel ? '' : 'display:none;'}">
              <label for="fr-menu" class="field-label">GSX menu entry number for "Refuelling" (0 = first line)</label>
              <input id="fr-menu" type="number" min="0" max="20" step="1" class="input mono" style="width:90px;" value="${esc(pilot.gsxRefuelMenuChoice ?? '')}" />
            </div>
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary" ${online && !ctx.maintenanceBlocked ? '' : 'disabled'}>Sign Fuel Release — ${fmt(block)} kg</button>
          ${online ? '' : '<span class="muted">Start the bridge to sign a release.</span>'}
          ${ctx.maintenanceBlocked ? '<span class="muted">Aircraft not released by maintenance — see the Tech Log above.</span>' : ''}
        </div>
        <div class="muted" style="font-size:12px;">Signing is the go-ahead to refuel. Enter ${fmt(block)} kg in your aircraft's fuel planner / EFB / MCDU, then request refuelling in GSX${pilot.gsxAutoRefuel ? ' (DispatchX will also try to request it)' : ''}. DispatchX tracks fuel on board against this release; it cannot choose the quantity GSX loads.</div>
      </form>`;
  } else {
    const target = fr.finalFuelKg;
    const fob = fr.fuelOnBoardKg;
    const delta = fr.deltaKg;
    const deltaText = delta == null ? '—' : `${delta > 0 ? '+' : ''}${fmt(delta)} kg`;
    const barClass = status === 'DISCREPANCY' ? 'gold' : '';
    let instruction = '';
    if (status === 'RELEASED') {
      instruction = req?.mode === 'auto' && req.status !== 'unavailable' && req.status !== 'unconfirmed'
        ? `Fuel released. DispatchX asked GSX to start refuelling — set ${fmt(target)} kg in your aircraft's fuel planner / EFB.`
        : `Fuel released. Set ${fmt(target)} kg in your aircraft's fuel planner / EFB, then choose <strong>Request refuelling</strong> in the GSX menu.`;
    } else if (status === 'REFUELING') {
      instruction = 'Refuelling in progress — wait for the truck to finish.';
    } else if (status === 'COMPLETE') {
      instruction = 'Fuel on board matches the release. You are clear to continue the pre-departure sequence.';
    } else if (status === 'DISCREPANCY') {
      instruction = delta > 0
        ? `Fuel on board is ${fmt(delta)} kg over the release. Defuel, or sign a new release for the actual quantity.`
        : `Fuel on board is ${fmt(-delta)} kg short. Request refuelling again or correct the fuel in your aircraft's fuel planner.`;
    }
    body = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-bottom:8px;">
        <span class="mono muted">Signed by ${esc(fr.signedBy)} · ${esc(new Date(fr.signedAtMs).toISOString().slice(11, 16))}Z${fr.simulated ? ' · SIMULATED' : ''}</span>
        <span class="mono muted">Tolerance ±${fmt(fr.toleranceKg)} kg</span>
      </div>
      <div class="grid-3" style="gap:10px;margin-bottom:12px;">
        <div class="kpi-card"><div class="kpi-label">Released Fuel</div><div class="kpi-val mono">${fmt(target)}</div><div class="muted mono">kg · plan ${fmt(fr.plannedFuelKg)} + extra ${fmt(fr.extraFuelKg)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Fuel On Board</div><div class="kpi-val mono">${fmt(fob)}</div><div class="muted mono">kg · ${deltaText}</div></div>
        <div class="kpi-card"><div class="kpi-label">GSX Refuel Service</div><div class="kpi-val mono" style="font-size:15px;">${esc(gsx.label || '—')}</div><div class="muted mono">${gsx.refuelState != null ? `raw ${esc(gsx.refuelState)}` : 'no GSX data'}${req?.mode === 'auto' ? ` · auto: ${esc(req.status)}` : ' · manual request'}</div></div>
      </div>
      <div class="progress-track" style="height:8px;margin-bottom:10px;"><div class="progress-fill ${barClass}" style="width:${fr.progressPct || 0}%;"></div></div>
      <div style="font-size:13px;margin-bottom:8px;">${instruction}</div>
      ${fr.outCheck ? `<div class="badge ${fr.outCheck.ok ? 'badge-success' : 'badge-warn'}" style="margin-bottom:8px;">At OUT: ${fmt(fr.outCheck.outFuelKg)} kg (${fr.outCheck.deltaKg > 0 ? '+' : ''}${fmt(fr.outCheck.deltaKg)} vs release)</div>` : ''}
      ${(fr.messages || []).length ? `<ul class="mono muted" style="margin:0 0 10px 16px;padding:0;font-size:12px;">${fr.messages.slice(-4).map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" id="fr-cancel" class="btn btn-sm" ${online ? '' : 'disabled'}>Cancel Release</button>
        ${status === 'RELEASED' && !ctx.simConnected && online ? '<button type="button" id="fr-simulate" class="btn btn-sm">Simulate GSX Refuel (practice)</button>' : ''}
      </div>`;
  }

  root.innerHTML = `
    <div class="card-header" style="margin-bottom:10px;padding-bottom:10px;">
      <div>
        <h3 class="card-title">Fuel Release · GSX Refuelling</h3>
        <div class="muted">Sign the final fuel on board to release the aircraft for refuelling</div>
      </div>
      <span class="badge ${badgeClass}">${badgeText}</span>
    </div>
    ${body}`;

  const autoBox = root.querySelector('#fr-auto');
  autoBox?.addEventListener('change', () => {
    root.querySelector('#fr-menu-row').style.display = autoBox.checked ? '' : 'none';
  });

  root.querySelector('#fr-sign-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const gsxAuto = root.querySelector('#fr-auto').checked;
    const menuRaw = root.querySelector('#fr-menu').value;
    if (gsxAuto && menuRaw === '') {
      ctx.showToast('Enter the GSX menu entry number for "Refuelling", or untick the automatic request.');
      return;
    }
    const signedBy = root.querySelector('#fr-signer').value.trim();
    try {
      ctx.savePilotSettings({ gsxAutoRefuel: gsxAuto, gsxRefuelMenuChoice: menuRaw === '' ? '' : Number(menuRaw) });
      await ctx.post('/api/fuel-release/sign', {
        releaseId: rel.releaseId,
        flightNumber: rel.flightNumber,
        profileId: rel.profileId,
        aircraftReg: rel.aircraft.reg,
        plannedFuelKg: block - extra,
        extraFuelKg: extra,
        finalFuelKg: block,
        signedBy,
        gsxAuto,
        gsxMenuChoice: gsxAuto ? Number(menuRaw) : null
      });
      ctx.showToast(`Fuel released: ${fmt(block)} kg.`);
    } catch (err) {
      ctx.showToast(`Fuel release failed: ${err.message}`);
    }
  });

  root.querySelector('#fr-cancel')?.addEventListener('click', async () => {
    try {
      await ctx.post('/api/fuel-release/cancel', {});
      ctx.showToast('Fuel release cancelled.');
    } catch (err) {
      ctx.showToast(`Cancel failed: ${err.message}`);
    }
  });

  root.querySelector('#fr-simulate')?.addEventListener('click', async () => {
    try {
      await ctx.post('/api/fuel-release/simulate', {});
    } catch (err) {
      ctx.showToast(`Simulation failed: ${err.message}`);
    }
  });
}
