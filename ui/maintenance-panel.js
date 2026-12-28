/**
 * Tech log & maintenance release card for the Dispatch tab.
 * Shows the selected tail's defects, lets the pilot ask an engineer to rectify or defer each one,
 * and the maintenance release that must be signed before an aircraft with deferred defects can be dispatched.
 */

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS_BADGE = {
  SERVICEABLE: ['badge-success', 'SERVICEABLE'],
  ACTION_REQUIRED: ['badge-warn', 'DEFECT — ENGINEERING ACTION REQUIRED'],
  RELEASE_REQUIRED: ['badge-gold', 'DEFERRED — MAINTENANCE RELEASE REQUIRED'],
  RELEASED: ['badge-success', 'RELEASED WITH DEFERRED DEFECTS'],
  AOG: ['badge-danger', 'AOG — NOT DISPATCHABLE']
};

function defectRow(d, ctx) {
  const mel = d.kind === 'MEL';
  let state;
  if (d.kind === 'NO_GO') state = '<span class="badge badge-danger">NO-GO</span>';
  else if (d.expired) state = '<span class="badge badge-danger">MEL EXPIRED</span>';
  else if (d.status === 'DEFERRED') state = `<span class="badge badge-gold">DEFERRED · CAT ${esc(d.category)} · ${d.daysLeft === 0 ? 'due today' : `${d.daysLeft} d left`}</span>`;
  else state = '<span class="badge badge-warn">OPEN</span>';
  const actions = [];
  actions.push(`<button type="button" class="btn btn-sm" data-mx-fix="${esc(d.id)}">Engineer: attempt fix</button>`);
  if (mel && d.status === 'OPEN') actions.push(`<button type="button" class="btn btn-sm" data-mx-defer="${esc(d.id)}">Defer per MEL (CAT ${esc(d.category)})</button>`);
  return `
    <tr>
      <td><strong>${esc(d.title)}</strong>${d.repeat ? ' <span class="badge badge-warn">REPEAT</span>' : ''}
        <div class="muted mono">ATA ${esc(d.ata)} · ${esc(d.system)} · raised ${esc(d.openedDate)}${d.attempts ? ` · ${d.attempts} failed attempt${d.attempts === 1 ? '' : 's'}` : ''}</div></td>
      <td>${state}</td>
      <td class="u-text-right u-nowrap">${actions.join(' ')}</td>
    </tr>`;
}

function renderAutomatic(root, ctx) {
  const ev = ctx.evaluation;
  const ac = ctx.aircraft;
  const [badgeClass] = STATUS_BADGE[ev.status] || STATUS_BADGE.SERVICEABLE;
  const badgeText = {
    SERVICEABLE: 'SERVICEABLE',
    ACTION_REQUIRED: 'DEFECT — MAINTENANCE CONTROL IS WORKING IT',
    RELEASE_REQUIRED: 'DEFERRED — RELEASE IN PROGRESS',
    RELEASED: 'RELEASED WITH DEFERRED DEFECTS',
    AOG: 'AOG — NOT DISPATCHABLE'
  }[ev.status] || 'SERVICEABLE';
  const fx = ev.effects;

  const rows = ev.defects.map((d) => {
    let state;
    if (d.kind === 'NO_GO') state = '<span class="badge badge-danger">NO-GO</span>';
    else if (d.expired) state = '<span class="badge badge-danger">MEL EXPIRED</span>';
    else if (d.status === 'DEFERRED') state = `<span class="badge badge-gold">DEFERRED · CAT ${esc(d.category)} · due ${esc(d.dueDate)}${d.daysLeft === 0 ? ' (today)' : ''}</span>`;
    else state = '<span class="badge badge-warn">OPEN</span>';
    const restrictions = (d.status === 'DEFERRED' ? ctx.restrictionsFor?.(d) : []) || [];
    return `
      <tr>
        <td><strong>${esc(d.title)}</strong>${d.repeat ? ' <span class="badge badge-warn">REPEAT</span>' : ''}
          <div class="muted mono">ATA ${esc(d.ata)} · ${esc(d.system)} · raised ${esc(d.openedDate)}${d.attempts ? ` · ${d.attempts} attempt${d.attempts === 1 ? '' : 's'}` : ''}</div>
          ${restrictions.length ? `<div class="mono muted u-fs-11 u-mt-2">${restrictions.map(esc).join(' · ')}</div>` : ''}</td>
        <td>${state}</td>
      </tr>`;
  }).join('');

  const messages = (Array.isArray(ctx.messages) ? ctx.messages : [])
    .filter((m) => !m.reg || m.reg === ac.reg)
    .slice(0, 6);

  const impacts = [];
  if (fx.fuelPenaltyPct) impacts.push(`Fuel penalty +${(fx.fuelPenaltyPct * 100).toFixed(0)}%`);
  if (fx.usableFuelPenaltyKg) impacts.push(`${fx.usableFuelPenaltyKg.toLocaleString('en-US')} kg unusable`);
  if (fx.mlwPenaltyKg) impacts.push(`MLW −${fx.mlwPenaltyKg.toLocaleString('en-US')} kg`);
  if (fx.maxFlightLevel) impacts.push(`Max FL${fx.maxFlightLevel}`);

  root.innerHTML = `
    <div class="card-header u-mb-10 u-pb-10">
      <div>
        <h3 class="card-title">Maintenance Control · ${esc(ac.reg)}</h3>
        <div class="muted">Automatic engineering — no action required from the pilot</div>
      </div>
      <span class="badge ${badgeClass}">${badgeText}</span>
    </div>
    ${ac.aogUntilDate && ev.status === 'AOG' ? `<div class="badge badge-danger u-w-full u-pad-6-10 u-mb-10">Awaiting parts until ${esc(ac.aogUntilDate)}${ctx.noReplacement ? ' — no serviceable aircraft at this station.' : '.'}</div>` : ''}
    ${ctx.noReplacement ? '<div class="badge badge-danger u-w-full u-pad-6-10 u-mb-10">No serviceable aircraft at this station. Maintenance Control cannot release this tail before the flight.</div>' : ''}
    ${ev.defects.length === 0
      ? `<div class="muted">No open tech log items on ${esc(ac.reg)}.${ac.watch?.length ? ` ${ac.watch.length} recently rectified item${ac.watch.length === 1 ? '' : 's'} on watch.` : ''}</div>`
      : `<table class="data-table"><tbody>${rows}</tbody></table>`}
    ${impacts.length || fx.restrictions.length ? `
      <div class="u-mt-10 u-pad-10-12 u-boxed u-radius-8 u-bg-alt u-fs-12">
        <strong>Operational impact of deferred defects</strong>
        ${impacts.length ? `<div class="mono u-mt-4">${impacts.map(esc).join(' · ')}</div>` : ''}
        <ul class="u-list">${fx.restrictions.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      </div>` : ''}
    ${ev.techDelayMin ? `<div class="muted mono u-mt-8">Technical delay added by engineering: +${ev.techDelayMin} min.</div>` : ''}
    ${ev.release ? `<div class="mono muted u-mt-8">Released by ${esc(ev.release.signedBy)} · ${esc(ev.release.signedDate)}</div>` : ''}
    ${messages.length ? `
      <div class="u-mt-12">
        <span class="field-label">Recent Maintenance Control messages</span>
        <ul class="mono muted u-list-4 u-fs-12">
          ${messages.map((m) => `<li>${esc(m.dateStr)} — ${esc(m.title)}</li>`).join('')}
        </ul>
      </div>` : ''}`;
}

export function renderMaintenancePanel(root, ctx) {
  if (!root) return;
  if (ctx.mode === 'automatic') {
    renderAutomatic(root, ctx);
    return;
  }
  const ev = ctx.evaluation;
  const ac = ctx.aircraft;
  const [badgeClass, badgeText] = STATUS_BADGE[ev.status] || STATUS_BADGE.SERVICEABLE;
  const fx = ev.effects;

  const impacts = [];
  if (fx.fuelPenaltyPct) impacts.push(`Fuel penalty +${(fx.fuelPenaltyPct * 100).toFixed(0)}% of trip fuel`);
  if (fx.usableFuelPenaltyKg) impacts.push(`${fx.usableFuelPenaltyKg.toLocaleString('en-US')} kg fuel unusable`);
  if (fx.mlwPenaltyKg) impacts.push(`Max landing weight −${fx.mlwPenaltyKg.toLocaleString('en-US')} kg`);
  if (fx.landingDistFactor > 1) impacts.push(`Landing distance ×${fx.landingDistFactor}`);
  if (fx.maxFlightLevel) impacts.push(`Maximum FL${fx.maxFlightLevel}`);

  let body;
  if (ev.defects.length === 0) {
    body = `<div class="muted">No open tech log items on ${esc(ac.reg)}.${ac.watch?.length ? ` <span class="badge badge-neutral">Recently rectified: ${ac.watch.length} item${ac.watch.length === 1 ? '' : 's'} on watch</span>` : ''}</div>`;
  } else {
    body = `
      <table class="data-table"><tbody>${ev.defects.map((d) => defectRow(d, ctx)).join('')}</tbody></table>
      ${ev.blockers.length ? `<div class="badge badge-danger u-w-full u-pad-6-10 u-mt-10">${ev.blockers.map((b) => esc(b.reason)).join(' ')} Select another tail or have an engineer rectify it.</div>` : ''}
      ${impacts.length || fx.restrictions.length ? `
        <div class="u-mt-10 u-pad-10-12 u-boxed u-radius-8 u-bg-alt u-fs-12">
          <strong>Operational impact of deferred defects</strong>
          ${impacts.length ? `<div class="mono u-mt-4">${impacts.map(esc).join(' · ')}</div>` : ''}
          <ul class="u-list">${fx.restrictions.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
        </div>` : ''}
      ${ev.techDelayMin ? `<div class="muted mono u-mt-8">Engineering time on this aircraft: +${ev.techDelayMin} min technical delay to departure.</div>` : ''}`;
  }

  const release = ev.release;
  const canSign = ev.status === 'RELEASE_REQUIRED';
  const footer = `
    <div class="u-flex u-flex-wrap u-gap-8 u-items-center u-mt-12">
      ${canSign ? '<button type="button" id="mx-sign" class="btn btn-primary">Sign Maintenance Release</button>' : ''}
      ${release ? `<span class="mono muted">Released by ${esc(release.signedBy)} · ${esc(release.signedDate)}</span>` : ''}
      ${ev.status === 'ACTION_REQUIRED' ? '<span class="muted">Rectify or defer every open item to get a maintenance release.</span>' : ''}
    </div>`;

  const log = (ac.techLog || []).slice(0, 4);
  root.innerHTML = `
    <div class="card-header u-mb-10 u-pb-10">
      <div>
        <h3 class="card-title">Tech Log · ${esc(ac.reg)}</h3>
        <div class="muted">Defects, deferrals and maintenance release</div>
      </div>
      <span class="badge ${badgeClass}">${badgeText}</span>
    </div>
    ${body}
    ${footer}
    ${log.length ? `<ul class="mono muted u-list-12 u-fs-12">${log.map((l) => `<li>${esc(l.date)} — ${esc(l.text)}</li>`).join('')}</ul>` : ''}`;

  root.querySelectorAll('[data-mx-fix]').forEach((b) => b.addEventListener('click', () => ctx.onFix(b.dataset.mxFix)));
  root.querySelectorAll('[data-mx-defer]').forEach((b) => b.addEventListener('click', () => ctx.onDefer(b.dataset.mxDefer)));
  root.querySelector('#mx-sign')?.addEventListener('click', () => ctx.onSign());
}
