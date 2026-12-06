/**
 * Ops Control inbox card (ACARS telex style). Messages are plain objects from engine/ioc.js.
 * Every dynamic string is escaped. CRITICAL messages require an explicit acknowledgement; other
 * unread messages are marked read as soon as the card is viewed.
 */

import { SEVERITY_BADGE } from '../engine/ioc.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (s) => (s ? String(s) : '—');

function messageHtml(m, ctx) {
  const badge = SEVERITY_BADGE[m.severity] || 'badge-neutral';
  const critical = m.severity === 'CRITICAL';
  const ack = critical && !m.read
    ? `<button type="button" class="btn btn-sm btn-primary" data-ioc-ack="${esc(m.id)}">Acknowledge</button>`
    : '';
  const meta = [m.flight, m.reg, m.dateStr ? fmtDate(m.dateStr) : ''].filter(Boolean).join(' · ');
  return `
    <div class="ioc-msg" data-ioc-id="${esc(m.id)}" style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:8px;background:var(--surface-alt);">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between;">
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <span class="badge ${badge}" style="text-transform:uppercase;">${esc(m.severity)}</span>
          ${m.source ? `<span class="badge badge-neutral mono">${esc(m.source)}</span>` : ''}
          <strong>${esc(m.title)}</strong>
        </div>
        <span class="mono muted" style="font-size:11px;">${esc(meta)}</span>
      </div>
      <pre class="mono" style="white-space:pre-wrap;word-break:break-word;margin:8px 0 0;padding:8px 10px;border-left:3px solid var(--border);background:var(--surface);font-size:12px;letter-spacing:0.02em;text-transform:uppercase;">${esc(m.body)}</pre>
      ${ack ? `<div style="margin-top:8px;display:flex;justify-content:flex-end;">${ack}</div>` : ''}
    </div>`;
}

export function renderIocPanel(root, ctx = {}) {
  if (!root) return;
  const messages = Array.isArray(ctx.messages) ? ctx.messages : [];
  const visible = messages.slice(0, Number(ctx.maxMessages) || 12);
  const unread = messages.filter((m) => m && !m.read).length;
  const critical = messages.filter((m) => m && !m.read && m.severity === 'CRITICAL').length;

  const body = visible.length > 0
    ? visible.map((m) => messageHtml(m, ctx)).join('')
    : '<div class="muted">No operations messages. IOC and Maintenance Control traffic appears here.</div>';

  root.innerHTML = `
    <div class="card-header" style="margin-bottom:10px;padding-bottom:10px;">
      <div>
        <h3 class="card-title">Ops Control · IOC Inbox</h3>
        <div class="muted">Automatic engineering and in-flight events · ACARS telex</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        ${critical ? `<span class="badge badge-danger">${critical} CRITICAL TO ACKNOWLEDGE</span>` : ''}
        <span class="badge ${unread ? 'badge-warn' : 'badge-neutral'} mono">${unread} UNREAD</span>
      </div>
    </div>
    ${body}
    ${messages.length > visible.length ? `<div class="muted" style="font-size:12px;margin-top:4px;">Showing the latest ${visible.length} of ${messages.length} messages.</div>` : ''}`;

  root.querySelectorAll('[data-ioc-ack]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.onAck?.(btn.dataset.iocAck));
  });

  // Viewing the card marks non-critical messages read. CRITICAL traffic requires Acknowledge.
  const toRead = visible.filter((m) => m && !m.read && m.severity !== 'CRITICAL').map((m) => m.id);
  if (toRead.length > 0) ctx.onMarkRead?.(toRead);
}
