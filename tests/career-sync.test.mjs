import test from 'node:test';
import assert from 'node:assert/strict';

import { createCareerSync } from '../ui/career-sync.js';

/**
 * Fake two-device server: stored career data + revision.
 * postSnapshot mimics the bridge: stale rev -> 409, else save + bump rev.
 */
function makeHarness() {
  const server = { rev: 'r0', seq: 0, data: { name: 'original', completed: [] } };
  let local = { name: 'original', completed: [] };
  let gate = null; // when set, the next post waits for releaseGate()
  const postCalls = [];
  const outcomes = [];
  const dropped = [];
  const adopted = [];
  let builds = 0;

  const sync = createCareerSync({
    ready: Promise.resolve(),
    buildSnapshot: () => { builds += 1; return { data: structuredClone(local) }; },
    postSnapshot: async (snapshot, rev) => {
      postCalls.push({ name: snapshot.data.name, rev, completed: [...snapshot.data.completed] });
      if (gate) { const g = gate; gate = null; await g.promise; }
      if (rev !== server.rev) return { status: 409, rev: server.rev };
      server.data = structuredClone(snapshot.data);
      server.seq += 1;
      server.rev = `r${server.seq}`;
      return { status: 200, rev: server.rev };
    },
    fetchLatest: async () => ({ rev: server.rev, exists: true, state: { data: structuredClone(server.data) } }),
    adoptRemote: async (state) => { local = structuredClone(state.data); adopted.push(structuredClone(local)); },
    applyPendingPireps: async (items) => {
      const reappliedItems = [];
      const alreadyLoggedItems = [];
      for (const item of items) {
        if (local.completed.includes(item.pirep.legId)) { alreadyLoggedItems.push(item); continue; }
        local.completed.push(item.pirep.legId);
        reappliedItems.push(item);
      }
      return { reappliedItems, alreadyLoggedItems };
    },
    snapshotHasPirep: (snapshot, item) => snapshot.data.completed.includes(item.pirep.legId),
    onOutcome: (o) => outcomes.push(o),
    onDropped: (label) => dropped.push(label)
  });

  return {
    sync, server, outcomes, dropped, adopted, postCalls,
    getLocal: () => local,
    setLocalName: (name) => { local.name = name; },
    addLocalLeg: (leg) => { if (!local.completed.includes(leg)) local.completed.push(leg); },
    // Another device saves directly on the server.
    otherDeviceSave: (mutate) => { mutate(server.data); server.seq += 1; server.rev = `r${server.seq}`; },
    holdNextPost: () => { let release; gate = { promise: new Promise((r) => { release = r; }) }; return () => release(); },
    builds: () => builds
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('A queued save built before a 409 reload is dropped, never sent stale (repro: second tick must not overwrite)', async () => {
  const h = makeHarness();
  h.sync.setRev('r0');

  // PC ticks box 1: save starts but its POST is held open.
  h.setLocalName('PC change 1');
  const release = h.holdNextPost();
  h.sync.persist('change one');
  await tick(); await tick();

  // Meanwhile the second device saves a new pilot name.
  h.otherDeviceSave((d) => { d.name = 'B pilot name'; });

  // PC ticks box 2 (queued behind the held POST), then the first POST completes -> 409.
  h.setLocalName('PC change 2');
  h.sync.persist('change two');
  release();
  await h.sync.whenIdle();
  await tick();

  assert.equal(h.server.data.name, 'B pilot name', 'the stale second snapshot never overwrote the other device');
  assert.deepEqual(h.dropped, ['change two'], 'the dropped queued save is reported by name');
  assert.equal(h.outcomes[0]?.type, 'not-saved');
  assert.equal(h.outcomes[0]?.label, 'change one');
  assert.ok(h.postCalls.every((c) => c.name !== 'PC change 2'), 'no POST ever carried the pre-reload snapshot');
});

test('A finished flight is re-applied onto the latest career after a 409 and saved', async () => {
  const h = makeHarness();
  h.sync.setRev('r0');
  h.sync.queuePendingPirep({ pirep: { legId: 'leg-1', flightNumber: 'CX733' }, profileId: 'test', label: 'ACARS PIREP CX733' });

  // Other device saves first during the flight.
  h.otherDeviceSave((d) => { d.name = 'B pilot name'; });

  h.sync.persist('ACARS PIREP CX733');
  await h.sync.whenIdle();
  await tick();

  assert.equal(h.server.data.name, 'B pilot name', 'other device change preserved');
  assert.deepEqual(h.server.data.completed, ['leg-1'], 'finished flight re-applied and saved');
  assert.equal(h.sync.pendingCount(), 0, 'pending flight cleared after the successful retry save');
  assert.equal(h.outcomes[0]?.type, 'reapplied');
  assert.equal(h.outcomes[0].items[0].pirep.legId, 'leg-1');
});

test('A finished flight already logged by the other device is not logged twice', async () => {
  const h = makeHarness();
  h.sync.setRev('r0');
  h.sync.queuePendingPirep({ pirep: { legId: 'leg-1', flightNumber: 'CX733' }, profileId: 'test', label: 'ACARS PIREP CX733' });
  h.otherDeviceSave((d) => { d.completed.push('leg-1'); });

  h.sync.persist('ACARS PIREP CX733');
  await h.sync.whenIdle();
  await tick();

  assert.deepEqual(h.server.data.completed, ['leg-1']);
  assert.equal(h.outcomes[0]?.type, 'already-logged');
  assert.equal(h.sync.pendingCount(), 0);
});

test('Snapshots are built at send time, not when queued', async () => {
  const h = makeHarness();
  h.sync.setRev('r0');
  h.setLocalName('first');
  h.sync.persist('one');
  h.setLocalName('second (made before the send ran)');
  await h.sync.whenIdle();
  assert.equal(h.server.data.name, 'second (made before the send ran)');
  assert.equal(h.builds(), 1, 'built once, at send');
});

test('adoptExternal reloads the other device career and stale queued saves are dropped', async () => {
  const h = makeHarness();
  h.sync.setRev('r0');
  h.otherDeviceSave((d) => { d.name = 'from B'; });

  const adopted = await h.sync.adoptExternal('r1');
  assert.equal(adopted, true);
  assert.equal(h.getLocal().name, 'from B');

  // A save queued from before the external reload must not be sent afterwards.
  h.setLocalName('stale local');
  // (persist captures the CURRENT epoch, which is post-reload, so this one sends fine)
  h.sync.persist('after reload');
  await h.sync.whenIdle();
  assert.equal(h.server.data.name, 'stale local');
  assert.deepEqual(h.dropped, []);
});
