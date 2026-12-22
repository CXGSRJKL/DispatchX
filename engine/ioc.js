/**
 * Shared IOC operations model: message factory, ring-buffer inbox helpers and severity metadata.
 *
 * Messages are plain objects so they survive JSON persistence. They are never logged to the server
 * console and any dynamic text is escaped by the UI when rendered.
 */

export const OPS_MESSAGE_CAP = 100;
export const OPS_SEVERITIES = ['INFO', 'ADVISORY', 'WARNING', 'CRITICAL'];
export const OPS_SOURCES = ['IOC', 'MX', 'FDM'];

export const SEVERITY_BADGE = {
  INFO: 'badge-neutral',
  ADVISORY: 'badge-warn',
  WARNING: 'badge-warn',
  CRITICAL: 'badge-danger'
};

export const SEVERITY_RANK = { INFO: 0, ADVISORY: 1, WARNING: 2, CRITICAL: 3 };

function cleanText(value, max = 500) {
  return String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}

function hashString(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** Stable message id derived from its content unless one is supplied. */
export function messageId({ source, dateStr, reg, flight, kind, title, body, meta = null }) {
  const parts = [source, dateStr, reg, flight, kind, title, body];
  if (meta) parts.push(JSON.stringify(meta));
  return `MSG-${hashString(parts.join('|'))}`;
}

function safeMeta(value, depth = 0) {
  if (depth > 4) return null;
  if (value == null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return cleanText(value, 400);
  if (Array.isArray(value)) return value.slice(0, 24).map((v) => safeMeta(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value).slice(0, 32)) out[cleanText(key, 40)] = safeMeta(val, depth + 1);
    return out;
  }
  return null;
}

/**
 * Build an operations message.
 * `body` is stored upper-case: the inbox is rendered in ACARS telex style.
 */
export function makeMessage({
  source = 'IOC',
  severity = 'INFO',
  title = '',
  body = '',
  reg = '',
  flight = '',
  dateStr = '',
  kind = '',
  key = null,
  id = null,
  actions = [],
  read = false,
  meta = null
} = {}) {
  const src = OPS_SOURCES.includes(source) ? source : 'IOC';
  const sev = OPS_SEVERITIES.includes(severity) ? severity : 'INFO';
  const cleanTitle = cleanText(title, 120);
  const cleanBody = cleanText(body, 1200).toUpperCase();
  const safeActions = Array.isArray(actions)
    ? actions.slice(0, 4).map((a, i) => ({
        id: cleanText(a?.id || `action-${i + 1}`, 40),
        label: cleanText(a?.label || a?.id || 'ACTION', 40),
        type: cleanText(a?.type || 'INFO', 40)
      }))
    : [];
  const base = {
    source: src,
    severity: sev,
    title: cleanTitle,
    body: cleanBody,
    reg: cleanText(reg, 12),
    flight: cleanText(flight, 16),
    dateStr: cleanText(dateStr, 10),
    kind: cleanText(kind, 40),
    key: key == null ? null : cleanText(key, 160),
    read: Boolean(read),
    actions: safeActions,
    meta: meta ? safeMeta(meta) : null
  };
  return { id: cleanText(id || messageId(base), 60), ...base };
}

function messageIdentity(msg) {
  return msg?.key ? `k:${msg.key}` : `id:${msg?.id}`;
}

/** True when a message with the same key (or id) already exists in the inbox. */
export function hasMessage(opsMessages, message) {
  const identity = messageIdentity(message);
  return (Array.isArray(opsMessages) ? opsMessages : []).some((m) => messageIdentity(m) === identity);
}

export function findMessage(opsMessages, idOrKey) {
  const wanted = String(idOrKey ?? '');
  return (Array.isArray(opsMessages) ? opsMessages : [])
    .find((m) => m.id === wanted || m.key === wanted) || null;
}

/**
 * Prepend new messages, newest first. `incoming` is treated as chronological (oldest first); the
 * last item becomes the newest. Duplicate keys/ids are ignored and the inbox is capped at 100.
 */
export function pushMessages(opsMessages, incoming) {
  const existing = Array.isArray(opsMessages) ? opsMessages : [];
  const seen = new Set(existing.map(messageIdentity));
  const fresh = [];
  for (const msg of Array.isArray(incoming) ? incoming : []) {
    if (!msg || typeof msg !== 'object') continue;
    const identity = messageIdentity(msg);
    if (seen.has(identity)) continue;
    seen.add(identity);
    fresh.push(msg);
  }
  if (fresh.length === 0) return existing.slice(0, OPS_MESSAGE_CAP);
  return [...fresh.reverse(), ...existing].slice(0, OPS_MESSAGE_CAP);
}

/** Merge a single message; convenience for callers that do not build arrays. */
export function addMessage(opsMessages, message) {
  return pushMessages(opsMessages, [message]);
}

export function unreadCount(opsMessages) {
  return (Array.isArray(opsMessages) ? opsMessages : []).filter((m) => m && !m.read).length;
}

export function criticalUnreadCount(opsMessages) {
  return (Array.isArray(opsMessages) ? opsMessages : []).filter((m) => m && !m.read && m.severity === 'CRITICAL').length;
}

/** Mark one or more messages read. Accepts an id, a key, an array, or '*'. */
export function markRead(opsMessages, ids) {
  const list = Array.isArray(opsMessages) ? opsMessages : [];
  if (ids === '*') return list.map((m) => (m.read ? m : { ...m, read: true }));
  const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map((v) => String(v ?? '')).filter(Boolean));
  if (wanted.size === 0) return list;
  return list.map((m) => ((wanted.has(m.id) || (m.key && wanted.has(m.key))) && !m.read ? { ...m, read: true } : m));
}

export function acknowledgeMessage(opsMessages, id) {
  return markRead(opsMessages, id);
}

const TELEX_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/**
 * Lay a stored message out as an ACARS telex: address block, one sentence or effect per line, END.
 * Works on the message as saved, so old messages get the same layout.
 */
export function formatTelex(message = {}) {
  const [y, m, d] = String(message.dateStr || '').split('-');
  const date = TELEX_MONTHS[Number(m) - 1] ? `${d}${TELEX_MONTHS[Number(m) - 1]}${y.slice(2)}` : '';
  const to = [message.flight, message.reg].filter(Boolean).join(' / ');
  const body = String(message.body || '');
  const effects = String(message.meta?.effectsText || '');
  // The body usually contains the effects already; take them out so they are listed once
  const at = effects ? body.indexOf(effects) : -1;
  const text = at < 0 ? [body] : [body.slice(0, at), body.slice(at + effects.length)];
  const sentences = (part) => part.replace(/^[\s.]+/, '').split(/(?<=[.!?])\s+(?=[A-Z])/).map((s) => s.trim()).filter(Boolean).join('\n');
  const blocks = [
    [message.source ? `FM ${String(message.source).replace(/_/g, ' ')}` : '', to ? `TO ${to}` : '', date ? `DT ${date}` : ''].filter(Boolean).join('\n'),
    sentences(text[0]),
    effects.split(' · ').filter(Boolean).join('\n'),
    sentences(text[1] || ''),
    message.severity === 'CRITICAL' ? 'ACK REQUIRED\nEND' : 'END'
  ];
  return blocks.filter(Boolean).join('\n\n');
}

/**
 * Hide or restore messages by id. Nothing is deleted, so a hidden message is not posted again.
 * A CRITICAL message cannot be hidden until it has been acknowledged.
 */
export function setHidden(opsMessages, ids, hidden = true) {
  const list = Array.isArray(opsMessages) ? opsMessages : [];
  const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map((v) => String(v ?? '')).filter(Boolean));
  return list.map((m) => {
    if (!wanted.has(m.id) || Boolean(m.hidden) === hidden) return m;
    if (hidden && m.severity === 'CRITICAL' && !m.read) return m;
    return hidden ? { ...m, hidden: true, read: true } : { ...m, hidden: false };
  });
}

/** Deterministic de-duplication key used by the pre-departure message flow. */
export function releaseMessageKey(releaseId, kind) {
  return `${cleanText(releaseId, 80)}:${cleanText(kind, 40)}`;
}

/** One-time warning that the shipped fuel price index is placeholder data. */
export function stubFuelPriceMessage({ reg = '', dateStr = '', asOf = null } = {}) {
  return makeMessage({
    source: 'IOC',
    severity: 'WARNING',
    title: 'FUEL PRICE DATA IS PLACEHOLDER',
    body: `THE FUEL PRICE DATA IN THIS BUILD IS A STUB${asOf ? ` (DATED ${asOf})` : ''} AND USES A UNIFORM BASELINE. TANKERING FIGURES ARE ILLUSTRATIVE ONLY UNTIL THE RESEARCH SEED IS IMPORTED.`,
    reg,
    dateStr,
    kind: 'fuel-price-stub',
    key: 'fuel-price-stub'
  });
}

// Re-export the pure IOC analysis helpers so callers can import from one IOC module.
export {
  rankDiversionAirports,
  detectFuelDeviation,
  FuelLeakSimulator
} from './diversion.js';
