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
 *   message always matches what actually happened.
 *
 * deps: {
 *   buildSnapshot: () => snapshot,
 *   postSnapshot: (snapshot, rev) => Promise<{status, rev}>,
 *   fetchLatest: () => Promise<{rev, exists, state}>,
 *   adoptRemote: (state) => Promise<void>,
 *   applyPendingPireps: (items) => Promise<{reappliedItems, alreadyLoggedItems}>,
 *   snapshotHasPirep: (snapshot, item) => boolean,
 *   ready: Promise<void>,
 *   onOutcome: ({type:'reapplied'|'already-logged'|'not-saved'|'failed', label, items?, count?}) => void,
 *   onDropped: (label) => void,
 * }
 */
export function createCareerSync(deps) {
  let rev = null;
  let chain = Promise.resolve();
  let inFlight = false;
  let epoch = 0;
  let conflicting = false;
  let pending = []; // { pirep, profileId, label }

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
    const pendingAtStart = [...pending];
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const latest = await deps.fetchLatest();
        if (!latest?.exists) return;
        if (latest.rev) rev = latest.rev;
        epoch += 1; // any save queued before this reload is now stale: drop it, never send it
        await deps.adoptRemote(latest.state);
        const outcome = (await deps.applyPendingPireps(pendingAtStart)) || {};
        const reapplied = outcome.reappliedItems || [];
        const alreadyLogged = outcome.alreadyLoggedItems || [];
        pending = pending.filter((item) => !alreadyLogged.includes(item));
        if (!reapplied.length) {
          if (pendingAtStart.length && alreadyLogged.length === pendingAtStart.length) {
            deps.onOutcome?.({ type: 'already-logged', label, count: alreadyLogged.length });
          } else {
            deps.onOutcome?.({ type: 'not-saved', label });
          }
          return;
        }
        const snapshot = deps.buildSnapshot();
        const res = await deps.postSnapshot(snapshot, rev);
        if (res?.rev) rev = res.rev;
        if (res?.status >= 200 && res.status < 300) {
          pruneSaved(snapshot);
          deps.onOutcome?.({ type: 'reapplied', label, items: reapplied });
          return;
        }
        // 409 again (another save raced the retry): reload latest and re-apply again.
      }
      deps.onOutcome?.({ type: 'failed', label });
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
        // snapshot could overwrite the other device's newer change, so drop it
        // and say so. Finished flights are re-applied by the app's onDropped.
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
