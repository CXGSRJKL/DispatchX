/**
 * Ops Control inbox card (ACARS telex style). Messages are plain objects from engine/ioc.js.
 * Every dynamic string is escaped. CRITICAL messages require an explicit acknowledgement; other
 * unread messages are marked read as soon as the card is viewed.
 *
 * Ops-scenario messages also carry `meta.rateBasis`, rolled effects and pilot decisions. Decisions
 * whose consequence is not implemented in phase 1 are labelled "(advice only)" rather than faking
 * an outcome.
 */

import { SEVERITY_BADGE } from '../engine/ioc.js';
import { renderFdmEvents } from './fdm-view.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (s) => (s ? String(s) : '—');

function decisionsHtml(m, meta) {
  const decisions = Array.isArray(meta.decisions) ? meta.decisions : [];
  if (decisions.length === 0) return '';
  const chosen = meta.decision?.id || null;
  const buttons = decisions.map((d) => {
    const label = d.implemented ? d.label : `${d.label} (advice only)`;
    return `<button type="button" class="btn btn-sm ${chosen === d.id ? 'btn-primary' : ''}"
      data-ioc-decision="${esc(d.id)}" data-ioc-msg="${esc(m.id)}"
      ${chosen ? 'disabled' : ''} title="${esc(d.consequences || '')}">${esc(label)}</button>`;
  }).join(' ');
  return `
    <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
      <span class="field-label" style="margin:0;">Pilot decision:</span>
      ${buttons}
      ${chosen ? `<span class="muted mono" style="font-size:11px;">RECORDED: ${esc(chosen)}</span>` : ''}
    </div>`;
}

function aiDetailText(ai) {
  if (!ai || typeof ai !== 'object') return '';
  const parts = [];
  if (ai.p != null && Number.isFinite(Number(ai.p))) parts.push(`plausibility p=${Number(ai.p).toFixed(2)}`);
  if (ai.rateMultiplier != null && Number.isFinite(Number(ai.rateMultiplier)) && Number(ai.rateMultiplier) !== 1) {
    parts.push(`rate x${Number(ai.rateMultiplier).toFixed(2)}`);
  }
  if (ai.severityProbabilities && typeof ai.severityProbabilities === 'object') {
    const mix = Object.entries(ai.severityProbabilities)
      .filter(([, v]) => Number.isFinite(Number(v)))
      .map(([key, v]) => `${key} ${Math.round(Number(v) * 100)}%`)
      .join(' / ');
    if (mix) parts.push(`severity ${mix}`);
  }
  if (ai.model) parts.push(String(ai.model));
  return parts.join(' · ');
}

function messageHtml(m, ctx) {
  const badge = SEVERITY_BADGE[m.severity] || 'badge-neutral';
  const critical = m.severity === 'CRITICAL';
  const ack = critical && !m.read
    ? `<button type="button" class="btn btn-sm btn-primary" data-ioc-ack="${esc(m.id)}">Acknowledge</button>`
    : '';
  const meta = m.meta && typeof m.meta === 'object' ? m.meta : {};
  const metaLine = [m.flight, m.reg, m.dateStr ? fmtDate(m.dateStr) : ''].filter(Boolean).join(' · ');
  const provenance = meta.rateBasis
    ? `<span class="badge badge-neutral mono" title="Data provenance for the scenario rate">${esc(meta.rateBasis)}</span>`
    : '';
  const aiBadge = meta.aiAssisted
    ? `<span class="badge badge-gold mono" title="Odds, severity and/or outcome were weighted by the optional Jev decision layer">AI-assisted</span>`
    : '';
  const aiText = meta.aiAssisted ? aiDetailText(meta.ai || meta.outcome) : '';
  const aiDetails = aiText
    ? `<div class="mono muted" style="font-size:11px;margin-top:4px;">AI INPUT · ${esc(aiText)}</div>`
    : '';
  const effects = meta.effectsText
    ? `<div class="mono muted" style="font-size:11px;margin-top:6px;">${esc(meta.effectsText)}</div>`
    : '';
  const hide = m.hidden
    ? `<button type="button" class="btn btn-sm" data-ioc-unhide="${esc(m.id)}">Unhide</button>`
    : (critical && !m.read ? '' : `<button type="button" class="btn btn-sm" data-ioc-hide="${esc(m.id)}">Hide</button>`);
  return `
    <div class="ioc-msg" data-ioc-id="${esc(m.id)}" style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:8px;background:var(--surface-alt);${m.hidden ? 'opacity:0.65;' : ''}">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between;">
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <span class="badge ${badge}" style="text-transform:uppercase;">${esc(m.severity)}</span>
          ${m.source ? `<span class="badge badge-neutral mono">${esc(m.source)}</span>` : ''}
          ${provenance}
          ${aiBadge}
          <strong>${esc(m.title)}</strong>
        </div>
        <span style="display:flex;align-items:center;gap:8px;"><span class="mono muted" style="font-size:11px;">${esc(metaLine)}</span>${hide}</span>
      </div>
      <pre class="mono" style="white-space:pre-wrap;word-break:break-word;margin:8px 0 0;padding:8px 10px;border-left:3px solid var(--border);background:var(--surface);font-size:12px;letter-spacing:0.02em;text-transform:uppercase;">${esc(m.body)}</pre>
      ${effects}
      ${aiDetails}
      ${meta.fdm ? renderFdmEvents(meta.fdm) : ''}
      ${decisionsHtml(m, meta)}
      ${ack ? `<div style="margin-top:8px;display:flex;justify-content:flex-end;">${ack}</div>` : ''}
    </div>`;
}

export function renderIocPanel(root, ctx = {}) {
  if (!root) return;
  const messages = Array.isArray(ctx.messages) ? ctx.messages : [];
  const showHidden = Boolean(ctx.showHidden);
  const hiddenCount = messages.filter((m) => m && m.hidden).length;
  const listed = showHidden ? messages : messages.filter((m) => m && !m.hidden);
  const visible = listed.slice(0, Number(ctx.maxMessages) || 12);
  // Viewing marks non-critical messages read, so they count as read here too.
  const hideable = listed.filter((m) => !m.hidden && (m.read || m.severity !== 'CRITICAL')).map((m) => m.id);
  const unread = messages.filter((m) => m && !m.read).length;
  const critical = messages.filter((m) => m && !m.read && m.severity === 'CRITICAL').length;

  const body = visible.length > 0
    ? visible.map((m) => messageHtml(m, ctx)).join('')
    : `<div class="muted">${hiddenCount ? 'All messages are hidden.' : 'No operations messages. IOC and Maintenance Control traffic appears here.'}</div>`;

  root.innerHTML = `
    <div class="card-header" style="margin-bottom:10px;padding-bottom:10px;">
      <div>
        <h3 class="card-title">Ops Control · IOC Inbox</h3>
        <div class="muted">Automatic engineering and operational scenarios · ACARS telex</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        ${critical ? `<span class="badge badge-danger">${critical} CRITICAL TO ACKNOWLEDGE</span>` : ''}
        <span class="badge ${unread ? 'badge-warn' : 'badge-neutral'} mono">${unread} UNREAD</span>
        ${hideable.length ? '<button type="button" class="btn btn-sm" data-ioc-hide-read>Hide all read</button>' : ''}
        ${hiddenCount ? `<button type="button" class="btn btn-sm" data-ioc-toggle-hidden>${showHidden ? 'Stop showing hidden' : `Show hidden (${hiddenCount})`}</button>` : ''}
      </div>
    </div>
    ${body}
    ${listed.length > visible.length ? `<div class="muted" style="font-size:12px;margin-top:4px;">Showing the latest ${visible.length} of ${listed.length} messages.</div>` : ''}`;

  root.querySelectorAll('[data-ioc-hide]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.onHide?.([btn.dataset.iocHide], true));
  });
  root.querySelectorAll('[data-ioc-unhide]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.onHide?.([btn.dataset.iocUnhide], false));
  });
  root.querySelectorAll('[data-ioc-hide-read]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.onHide?.(hideable, true));
  });
  root.querySelectorAll('[data-ioc-toggle-hidden]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.onToggleHidden?.());
  });

  root.querySelectorAll('[data-ioc-ack]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.onAck?.(btn.dataset.iocAck));
  });
  root.querySelectorAll('[data-ioc-decision]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.onDecision?.(btn.dataset.iocMsg, btn.dataset.iocDecision));
  });

  // Viewing the card marks non-critical messages read. CRITICAL traffic requires Acknowledge.
  const toRead = visible.filter((m) => m && !m.read && m.severity !== 'CRITICAL').map((m) => m.id);
  if (toRead.length > 0) ctx.onMarkRead?.(toRead);
}
