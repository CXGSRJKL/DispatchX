export const ASR_NARRATIVE_MIN = 20;
export const ASR_NARRATIVE_MAX = 600;

export function validateNarrative(text) {
  if (typeof text !== 'string') return { ok: false, reason: 'NARRATIVE_TOO_SHORT' };
  const cleaned = text.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length < ASR_NARRATIVE_MIN) return { ok: false, reason: 'NARRATIVE_TOO_SHORT' };
  if (cleaned.length > ASR_NARRATIVE_MAX) return { ok: false, reason: 'NARRATIVE_TOO_LONG' };
  return { ok: true, text: cleaned };
}
