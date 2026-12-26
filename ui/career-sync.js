/**
 * Career save queue + conflict handling for two devices open at once
 * (PC + iPad). Extracted from ui/app.js so `npm test` can exercise it with
 * fake deps (see tests/career-sync.test.mjs).
 *
 * Rules that keep a rejected save from being silently overwritten later:
 * - Snapshots are built when a save is SENT, never when it is queued.
 * - A reload (409 conflict or another device's save) bumps an epoch counter.
 *   Queued saves captured under an older epoch are dropped, never sent, and
 *   reported via onDropped with their label.
 * - After a 409 the latest career is loaded, finished flights from this
 *   device are re-applied onto it (unless already logged there), and the
 *   result is saved again. Outcomes are reported via onOutcome so the UI
 *   message always matches what actually happened: `lostChange` is the
 *   triggering change when it was NOT saved (e.g. a toggle that raced a
 *   finished flight), and is null when that change itself was re-applied.
 * - A queued save whose change was already saved by a conflict re-apply is
 *   not reported as dropped again.
 *
 * deps: {
 *   buildSnapshot: () => snapshot,
 *   postSnapshot: (snapshot, rev) => Promise<{status, rev}>,
 *   fetchLatest: () => Promise<{rev, exists, state}>,
 *   adoptRemote: (state) => Promise<void>,
 *   applyPendingPireps: (items) => Promise<{reappliedItems, alreadyLoggedItems}>,
 *   snapshotHasPirep: (snapshot, item) => boolean,
 *   ready: Promise<void>,
 *   onOutcome: ({type:'reapplied'|'already-logged'|'not-saved'|'failed', label, items?, alreadyLoggedItems?, lostChange?, pendingCount?}) => void,
 *   onDropped: (label) => void,
 * }
 */
/**
 * Decide how an initial/reconnect server sync adopts the saved career.
 * On the FIRST load the saved career is followed fully (including the active
 * airline, as before); only later reloads keep the user's place.
 * Returns 'adopt-full' | 'adopt-keep-place' | 'persist-local' | 'none'.
 */
export function decideCareerSync({ isFirstLoad, exists, hasState, remoteOk, localLogbookCount, remoteLogbookCount, revChanged, pendingCount }) {
  if (exists && hasState) {
    if (!remoteOk) return 'none';
    const adopt = remoteLogbookCount >= localLogbookCount || (revChanged && !pendingCount);
    if (!adopt) return 'persist-local';
    return isFirstLoad ? 'adopt-full' : 'adopt-keep-place';
  }
  if (localLogbookCount > 0 || !exists) return 'persist-local';
  return 'none';
}

/**
 * The one user-facing message for a conflict outcome. Every message reports
 * exactly what was saved and what was not: `lostChange` is named as NOT
 * saved, re-applied flights are named as saved.
 */
export function conflictOutcomeMessage({ type, label, items = [], lostChange = null, pendingCount = 0 }) {
  if (type === 'reapplied') {
    const saved = items.map((r) => r.label).join(', ');
    if (lostChange) {
      return `Another device saved first. Your change (${lostChange}) was NOT saved — please redo it if it still applies. Your finished flight (${saved}) WAS saved to the latest career.`;
    }
    return `Another device saved first — loaded the latest career and saved your finished flight (${saved}).`;
  }
  if (type === 'already-logged') {
    const extra = lostChange ? ` Your change (${lostChange}) was NOT saved — please redo it if it still applies.` : '';
    return `That flight was already logged on another device — loaded the latest career, nothing was logged twice.${extra}`;
  }
  if (type === 'failed') {
    const flightNote = pendingCount > 0 ? ' The finished flight is kept in this browser — reload the page to retry.' : '';
    return `Your change (${lostChange || label}) could NOT be saved after several tries because other devices kept saving first.${flightNote}`;
  }
  return `Your change (${label}) was NOT saved because another device saved first. Loaded the latest saved career — please redo that change (${label}) if it still applies.`;
}

export function createCareerSync(deps) {
  let rev = null;
  let chain = Promise.resolve();
  let inFlight = false;
  let epoch = 0;
  let conflicting = false;
  let pending = []; // { pirep, profileId, label }
  let savedByReapply = []; // labels of finished flights saved through a conflict re-apply

  function pruneSaved(snapshot) {
    pending = pending.filter((item) => !deps.snapshotHasPirep(snapshot, item));
  }

  function queuePendingPirep(item) {
    if (!item?.pirep?.legId) return;
    const profileId = item.profileId || item.pirep.profileId || '';
    if (pending.some((p) => p.pirep.legId === item.pirep.legId && p.profileId === profileId)) return;
    pending.push({ pirep: { ...item.pirep }, profileId, label: item.label || `PIREP ${item.pirep.flightNumber || ''}`.trim() });
  }

  async function handleConflict(label) {
    if (conflicting) return;
    conflicting = true;
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const latest = await deps.fetchLatest();
        if (!latest?.exists) return;
        if (latest.rev) rev = latest.rev;
        epoch += 1; // any save queued before this reload is now stale: drop it, never send it
        await deps.adoptRemote(latest.state);
        // Read the pending flights now (not when the conflict began): a flight
        // that finished while we were reloading must be re-applied too.
        const itemsNow = [...pending];
        const outcome = (await deps.applyPendingPireps(itemsNow)) || {};
        const reapplied = outcome.reappliedItems || [];
        const alreadyLogged = outcome.alreadyLoggedItems || [];
        pending = pending.filter((item) => !alreadyLogged.includes(item));
        const alreadyLabels = alreadyLogged.map((i) => i.label);
        if (!reapplied.length) {
          if (!alreadyLogged.length) {
            deps.onOutcome?.({ type: 'not-saved', label, lostChange: label, pendingCount: pending.length });
            return;
          }
          // These flights ARE logged on the server (by the other device): a
          // queued save carrying the same flight must not be reported lost.
          for (const l of alreadyLabels) savedByReapply.push(l);
          const lostChange = alreadyLabels.includes(label) ? null : label;
          deps.onOutcome?.({ type: 'already-logged', label, items: alreadyLogged, alreadyLoggedItems: alreadyLogged, lostChange, pendingCount: pending.length });
          return;
        }
        const snapshot = deps.buildSnapshot();
        const res = await deps.postSnapshot(snapshot, rev);
        if (res?.rev) rev = res.rev;
        if (res?.status >= 200 && res.status < 300) {
          pruneSaved(snapshot);
          const savedLabels = reapplied.map((r) => r.label);
          for (const l of savedLabels) savedByReapply.push(l);
          const lostChange = savedLabels.includes(label) ? null : label;
          deps.onOutcome?.({ type: 'reapplied', label, items: reapplied, alreadyLoggedItems: alreadyLogged, lostChange, pendingCount: pending.length });
          return;
        }
        // 409 again (another save raced the retry): reload latest and re-apply again.
      }
      deps.onOutcome?.({ type: 'failed', label, lostChange: label, pendingCount: pending.length });
    } catch {
      // Bridge gone mid-recovery: localStorage copy stays; pending flights stay queued here.
    } finally {
      conflicting = false;
    }
  }

  async function postBuilt(label) {
    await deps.ready; // never save before the first load has finished
    const snapshot = deps.buildSnapshot(); // built NOW, at send time — never a stale queued copy
    inFlight = true;
    try {
      const res = await deps.postSnapshot(snapshot, rev);
      if (res?.rev) rev = res.rev;
      if (res?.status === 409) {
        await handleConflict(label);
        return res;
      }
      if (res?.status >= 200 && res.status < 300) pruneSaved(snapshot);
      return res;
    } finally {
      inFlight = false;
    }
  }

  function persist(label) {
    const myEpoch = epoch;
    const myLabel = label || 'a career change';
    chain = chain.catch(() => {}).then(async () => {
      if (myEpoch !== epoch) {
        // A reload happened while this save was queued. Sending its (pre-reload)
        // snapshot could overwrite the other device's newer change, so drop it.
        // If its change was a finished flight already saved by the conflict
        // re-apply, it was reported as saved — do not report it as dropped.
        const savedIdx = savedByReapply.indexOf(myLabel);
        if (savedIdx >= 0) {
          savedByReapply.splice(savedIdx, 1);
          return;
        }
        deps.onDropped?.(myLabel);
        return;
      }
      try {
        await postBuilt(myLabel);
      } catch { /* bridge offline — localStorage remains the copy */ }
    });
    return chain;
  }

  /** Another device saved (broadcast): adopt its career unless we have unsaved work in flight. */
  async function adoptExternal(revIn) {
    if (!revIn || revIn === rev || conflicting) return false;
    if (inFlight || pending.length) return false; // our own 409 path will sort it out
    const latest = await deps.fetchLatest();
    if (!latest?.exists || !latest.rev || latest.rev === rev) return false;
    rev = latest.rev;
    epoch += 1; // queued saves from before this reload are stale now
    await deps.adoptRemote(latest.state);
    return true;
  }

  return {
    persist,
    queuePendingPirep,
    handleConflict,
    adoptExternal,
    reloadAndReapply: handleConflict,
    noteExternalReload: () => { epoch += 1; },
    getRev: () => rev,
    setRev: (r) => { rev = r; },
    isSaveInFlight: () => inFlight,
    isConflicting: () => conflicting,
    pendingCount: () => pending.length,
    pendingItems: () => [...pending],
    whenIdle: () => chain
  };
}
