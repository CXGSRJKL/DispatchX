/**
 * Header element state helpers (pure DOM class manipulation, unit-tested in
 * tests/design-utilities.test.mjs). Stage 3 replaced the header's inline
 * styles with utility classes (.u-*, .hidden), so these helpers must use
 * classList — never className replacement or style.display — or they would
 * drop the utility classes the styling depends on.
 */

/** Show/hide the "Today" button: hidden while following today's date (as before). */
export function setFollowTodayButton(button, follow) {
  if (!button) return;
  button.classList.toggle('hidden', Boolean(follow));
}

/**
 * Style and fill the OPS badge. Preserves the utility classes from the
 * markup (u-border-none u-cursor-pointer) and `mono`; swaps status-chip for
 * badge + severity when visible; adds/removes `hidden` for show/hide.
 */
const OPS_BADGE_TOKENS = ['hidden', 'status-chip', 'badge', 'badge-danger', 'badge-warn', 'badge-success', 'badge-jade', 'badge-gold', 'badge-slate'];
export function applyOpsHeaderBadge(el, { unread, critical }) {
  if (!el) return;
  if (unread === 0) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.classList.remove(...OPS_BADGE_TOKENS.filter((c) => c !== 'badge'));
  el.classList.add('badge', 'mono', 'u-border-none', 'u-cursor-pointer', critical ? 'badge-danger' : 'badge-warn');
  el.textContent = critical ? `OPS ${unread} · ${critical} CRITICAL` : `OPS ${unread} UNREAD`;
  el.title = critical ? 'Critical operations messages need acknowledgement' : 'Unread operations messages';
}
