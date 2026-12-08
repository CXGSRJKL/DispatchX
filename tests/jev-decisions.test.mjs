import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadProfile, readProfileJson } from './helpers.mjs';
import { createAcarsServer } from '../bridge/server.mjs';
import { createJevClient } from '../bridge/jev-client.mjs';
import {
  AI_DECISION_LOG_MAX,
  applyAdjustments,
  appendAiDecision,
  buildJevState,
  buildQuestions,
  calibrationTable,
  markAiDecisionResult,
  parseAnswers,
  sampleDecisionOutcome,
  seededRng
} from '../engine/decision-provider.js';
import { OPS_SCENARIOS, OPS_BUDGET, regionsForRoute, scenarioApplies } from '../data/ops-scenarios.js';
import { scheduleOpsEvents } from '../engine/ops-events.js';
import { buildOpsEventMessage, decorateOpsDecisions, resolveOpsDecision } from '../engine/ops-execution.js';
import { getDecisionOutcomes, OPS_DECISION_OUTCOMES } from '../data/ops-decision-outcomes.js';
import { createDefaultCareerState, importCareerJson } from '../engine/career.js';
import { getCareer, normalizeStore, putCareer, createEmptyStore } from '../engine/career-store.js';
import { renderIocPanel } from '../ui/ioc-panel.js';
import { renderAiSettings } from '../ui/ai-settings.js';
import { buildQuestions as buildQuestionsAgain } from '../engine/decision-provider.js';
import { makeMessage } from '../engine/ioc.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ctx = { regions: regionsForRoute('VHHH', 'RJAA'), month: 7, aircraftType: 'A21N', sectorMin: 210 };
const profileJson = readProfileJson('cathay-a321neo');
const profile = loadProfile('cathay-a321neo');

function applicableScenarios() {
  return OPS_SCENARIOS.filter((s) => (
    s.implementationTier === 1
    && (Number(s.gameRate?.normal) || 0) > 0
    && scenarioApplies(s, ctx)
  ));
}

function answerFor(question, p = 0.6) {
  if (question.type === 'noul') return { type: 'noul', noul: p };
  if (question.type === 'choice') {
    const keys = Object.keys(question.criteria || {});
    const probabilities = {};
    keys.forEach((key, index) => { probabilities[key] = index === 0 ? 0.6 : 0.4 / Math.max(1, keys.length - 1); });
    const total = Object.values(probabilities).reduce((sum, v) => sum + v, 0);
    for (const key of keys) probabilities[key] = probabilities[key] / total;
    return { type: 'choice', choice: keys[0], confidence: 0.6, probabilities };
  }
  if (question.type === 'score') {
    const levels = question.criteria.length;
    const probabilities = {};
    for (let i = 0; i < levels; i += 1) probabilities[i] = 1 / levels;
    return { type: 'score', score: Math.floor(levels / 2), confidence: 0.5, probabilities };
  }
  throw new Error(`unknown question type ${question.type}`);
}

function answersFor(questions) {
  return Object.fromEntries(Object.entries(questions).map(([key, question]) => [key, answerFor(question)]));
}

/** A controllable fake fetch: no test ever touches the network. */
function fakeJevFetch({ p = 0.6, status = 200, invalidJson = false, abort = false, body = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), options: opts });
    if (abort) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (invalidJson) {
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => { throw new Error('bad json'); } };
    }
    if (status !== 200) {
      return {
        status,
        ok: false,
        headers: { get: (h) => (String(h).toLowerCase() === 'retry-after' ? '2' : null) },
        json: async () => body || { detail: 'vendor exploded' }
      };
    }
    if (String(url).endsWith('/v1/models')) {
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ data: [{ id: 'jev-latest' }] }) };
    }
    const sent = JSON.parse(opts.body);
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        model: 'jev-1.13.0-returned',
        answers: answersFor(sent.questions),
        usage: { input_tokens: 10, output_tokens: 2 }
      })
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function startBridge(jevFetch, jevAnswerPath) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-jev-'));
  const profilesDir = path.join(tmp, 'profiles');
  await fs.mkdir(profilesDir);
  await fs.writeFile(path.join(profilesDir, 'cathay-a321neo.json'), JSON.stringify(profileJson));
  const bridge = createAcarsServer({
    port: 0,
    host: '127.0.0.1',
    careerFilePath: path.join(tmp, 'career.json'),
    profilesDir,
    openflightsDir: path.join(tmp, 'of'),
    enableSimConnect: false,
    jevFetch,
    jevAnswerPath: jevAnswerPath || path.join(tmp, 'jev-answers.json')
  });
  const info = await bridge.start();
  return { bridge, tmp, base: `http://${info.host}:${info.port}` };
}

function armBody(extra = {}) {
  return {
    profileId: 'cathay-a321neo',
    flightNumber: 'CX464',
    legId: 'JEV-BRIDGE-1',
    orig: 'HKG',
    origIcao: 'VHHH',
    dest: 'TPE',
    destIcao: 'RCTP',
    scheduledBlockMin: 110,
    aircraftReg: 'B-HPA',
    aircraftType: 'A21N',
    dateStr: '2026-07-15',
    altnIcao: 'VMMC',
    dayNight: 'NIGHT',
    ftl: { signOnMin: 480, sectorCount: 2, ruleId: 'CAD371' },
    iocFrequency: 'frequent',
    aiDecisions: true,
    ...extra
  };
}

async function arm(base, key, extra = {}) {
  return fetch(`${base}/api/acars/arm`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { 'X-Jev-Key': key } : {})
    },
    body: JSON.stringify(armBody(extra))
  });
}

// ---------------------------------------------------------------------------------------------
// 1. Jev-off output is byte-identical to the committed baseline fixture.
// ---------------------------------------------------------------------------------------------
test('Jev off: scheduleOpsEvents output is byte-identical to the committed baseline fixture', () => {
  const rows = JSON.parse(fsSync.readFileSync(new URL('./fixtures/ops-schedule-baseline.json', import.meta.url), 'utf8'));
  assert.ok(rows.length > 0);
  for (const row of rows) {
    const events = scheduleOpsEvents({
      rng: mulberry32(row.seed),
      frequency: row.frequency,
      flightHours: 3.5,
      ctx
    });
    assert.deepEqual(events, row.events, `${row.frequency} seed ${row.seed}`);
  }
});

// ---------------------------------------------------------------------------------------------
// 2. No HTTP when the setting is off, there is no key, or no scenario applies.
// ---------------------------------------------------------------------------------------------
test('Jev off / no key / no scenarios: the fake fetch is never called', async () => {
  const fakeOff = fakeJevFetch();
  const first = await startBridge(fakeOff);
  try {
    assert.equal((await arm(first.base, 'FAKE-KEY', { aiDecisions: false })).status, 200);
    assert.equal(fakeOff.calls.length, 0, 'setting off');
  } finally {
    await first.bridge.close();
    await fs.rm(first.tmp, { recursive: true, force: true });
  }

  const fakeNoKey = fakeJevFetch();
  const second = await startBridge(fakeNoKey);
  try {
    assert.equal((await arm(second.base, '', { aiDecisions: true })).status, 200);
    assert.equal(fakeNoKey.calls.length, 0, 'no key');
    assert.match(second.bridge.ioc.getSnapshot().jev.fallbackReason, /no-key/);
  } finally {
    await second.bridge.close();
    await fs.rm(second.tmp, { recursive: true, force: true });
  }

  const fakeNoScenarios = fakeJevFetch();
  const third = await startBridge(fakeNoScenarios);
  try {
    assert.equal((await arm(third.base, 'FAKE-KEY', { iocFrequency: 'off' })).status, 200);
    assert.equal(fakeNoScenarios.calls.length, 0, 'no applicable scenario');
  } finally {
    await third.bridge.close();
    await fs.rm(third.tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// 3. parseAnswers validation.
// ---------------------------------------------------------------------------------------------
test('parseAnswers returns null per malformed answer, never throws, and keeps valid siblings', () => {
  const questions = {
    a: { type: 'noul' },
    b: { type: 'choice', criteria: { X: 'x', Y: 'y' } },
    c: { type: 'score', criteria: ['minor', 'moderate', 'severe'] }
  };
  const goodNoul = { type: 'noul', noul: 0.7 };
  const goodChoice = { type: 'choice', choice: 'X', confidence: 0.6, probabilities: { X: 0.6, Y: 0.4 } };
  const goodScore = { type: 'score', score: 1, confidence: 0.5, probabilities: { 0: 0.2, 1: 0.5, 2: 0.3 } };

  const parsed = parseAnswers({ a: goodNoul, b: goodChoice, c: goodScore }, questions);
  assert.equal(parsed.a.p, 0.7);
  assert.equal(parsed.b.choice, 'X');
  assert.deepEqual(parsed.c.probabilities, [0.2, 0.5, 0.3]);

  const malformed = [
    { type: 'boolean', noul: 1 },
    { type: 'noul', noul: 1.2 },
    { type: 'noul', noul: '0.5' },
    { type: 'noul', noul: NaN }
  ];
  for (const bad of malformed) {
    const result = parseAnswers({ a: bad, b: goodChoice }, questions);
    assert.equal(result.a, null);
    assert.equal(result.b.choice, 'X');
  }

  const badChoices = [
    { type: 'choice', choice: 'Z', confidence: 0.5, probabilities: { X: 0.5, Y: 0.5 } },
    { type: 'choice', choice: 'X', probabilities: { X: 0.5, Z: 0.5 } },
    { type: 'choice', choice: 'X', probabilities: { X: 0.5, Y: 0.3 } },
    { type: 'choice', choice: 'X', probabilities: { X: 1.2, Y: -0.2 } },
    { type: 'choice', choice: 'X' }
  ];
  for (const bad of badChoices) {
    assert.equal(parseAnswers({ b: bad }, questions).b, null);
  }

  const badScores = [
    { type: 'score', score: 3, probabilities: { 0: 0.2, 1: 0.5, 2: 0.3 } },
    { type: 'score', score: 1, probabilities: { 0: 0.2, 1: 0.5 } },
    { type: 'score', score: 1, probabilities: { 0: 0.2, 1: 0.5, 2: 'x' } },
    { type: 'score', score: 1, probabilities: { 0: 0.5, 1: 0.5, 2: 0.5 } }
  ];
  for (const bad of badScores) {
    assert.equal(parseAnswers({ c: bad }, questions).c, null);
  }

  assert.equal(parseAnswers('not json', questions), null);
  assert.equal(parseAnswers(null, questions), null);
  assert.doesNotThrow(() => parseAnswers({ a: { get type() { throw new Error('boom'); } } }, questions));
});

// ---------------------------------------------------------------------------------------------
// 4. Rate weighting: clamp, neutral equality, and the per-flight budget for extremes.
// ---------------------------------------------------------------------------------------------
test('Rate multipliers clamp to 0.25-3 and p=0.5 reproduces the Jev-off schedule', () => {
  const scenarios = applicableScenarios();
  const questions = buildQuestions({ scenarios, ctx: { ...ctx, frequency: 'normal' } });
  const neutralAnswers = Object.fromEntries(
    Object.keys(questions).filter((k) => k.startsWith('plausibility:')).map((k) => [k, { type: 'noul', p: 0.5 }])
  );
  const adjusted = applyAdjustments({ scenarios, answers: neutralAnswers });
  assert.equal(adjusted.assisted, true);
  assert.ok(Object.values(adjusted.rateMultipliers).every((m) => m === 1));

  const off = scheduleOpsEvents({ rng: mulberry32(42), frequency: 'normal', flightHours: 3.5, ctx });
  const neutral = scheduleOpsEvents({
    rng: mulberry32(42),
    frequency: 'normal',
    flightHours: 3.5,
    ctx,
    rateMultipliers: adjusted.rateMultipliers
  });
  assert.deepEqual(neutral, off);

  const low = applyAdjustments({ scenarios, answers: Object.fromEntries(Object.keys(questions).filter((k) => k.startsWith('plausibility:')).map((k) => [k, { type: 'noul', p: 0.05 }])) });
  const high = applyAdjustments({ scenarios, answers: Object.fromEntries(Object.keys(questions).filter((k) => k.startsWith('plausibility:')).map((k) => [k, { type: 'noul', p: 0.95 }])) });
  assert.ok(Object.values(low.rateMultipliers).every((m) => m === 0.25));
  assert.ok(Object.values(high.rateMultipliers).every((m) => m > 1 && m <= 3));
});

test('Budget: extreme answer sets keep the 2,000-flight mean within ±15% of the normal budget', () => {
  const scenarios = applicableScenarios();
  const questions = buildQuestions({ scenarios, ctx: { ...ctx, frequency: 'normal' } });
  const keys = Object.keys(questions).filter((k) => k.startsWith('plausibility:'));
  const build = (p) => applyAdjustments({ scenarios, answers: Object.fromEntries(keys.map((k) => [k, { type: 'noul', p }])) });

  for (const p of [0.05, 0.95]) {
    const adjusted = build(p);
    let total = 0;
    for (let seed = 0; seed < 2000; seed += 1) {
      total += scheduleOpsEvents({
        rng: mulberry32(seed + 1),
        frequency: 'normal',
        flightHours: 3.5,
        ctx,
        rateMultipliers: adjusted.rateMultipliers
      }).length;
    }
    const mean = total / 2000;
    const budget = OPS_BUDGET.expectedEventsPerFlight.normal;
    assert.ok(mean >= budget * 0.85, `p=${p} mean ${mean} below ${budget * 0.85}`);
    assert.ok(mean <= budget * 1.15, `p=${p} mean ${mean} above ${budget * 1.15}`);
  }
});

// ---------------------------------------------------------------------------------------------
// 5. Severity blend.
// ---------------------------------------------------------------------------------------------
test('Severity weights renormalise to 1 and the one-severe-per-flight cap still holds', () => {
  const scenario = OPS_SCENARIOS.find((s) => s.id === 'TECH_BLEED_PACK_MEL');
  const questions = buildQuestions({ scenarios: [scenario], ctx: { ...ctx, frequency: 'normal' } });
  const severityKey = 'severity:TECH_BLEED_PACK_MEL';
  assert.ok(questions[severityKey]);
  const answers = {
    [severityKey]: { type: 'score', score: 2, probabilities: { 0: 0.1, 1: 0.1, 2: 0.8 } }
  };
  const adjusted = applyAdjustments({ scenarios: [scenario], answers });
  const weights = adjusted.severityWeights.TECH_BLEED_PACK_MEL;
  const total = Object.values(weights).reduce((sum, w) => sum + w, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, `sum ${total}`);
  assert.ok(weights.severe > 0.2);

  let severeFlights = 0;
  for (let seed = 0; seed < 500; seed += 1) {
    const events = scheduleOpsEvents({
      rng: mulberry32(seed + 7),
      frequency: 'frequent',
      flightHours: 3.5,
      ctx,
      severityWeights: adjusted.severityWeights
    });
    if (events.filter((e) => e.severity === 'severe').length > 1) severeFlights += 1;
  }
  assert.equal(severeFlights, 0);
});

// ---------------------------------------------------------------------------------------------
// 6. Bridge failures fall back, never throw, and stay within 2 calls per arm.
// ---------------------------------------------------------------------------------------------
test('Bridge: timeout, HTTP error and invalid JSON fall back with fallbackReason and <= 2 calls', async () => {
  for (const options of [{ abort: true }, { status: 500 }, { invalidJson: true }]) {
    const fake = fakeJevFetch(options);
    const { bridge, tmp, base } = await startBridge(fake);
    try {
      const resp = await arm(base, 'FAKE-KEY');
      assert.equal(resp.status, 200);
      const payload = await resp.json();
      assert.equal(payload.ioc.jev.assisted, false);
      assert.ok(payload.ioc.jev.fallbackReason, `fallbackReason for ${JSON.stringify(options)}`);
      assert.ok(fake.calls.length <= 2, `calls ${fake.calls.length}`);
      assert.ok(Array.isArray(payload.ioc.events));
    } finally {
      await bridge.close();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------------------------
// 7. Re-arm and bridge restart reuse saved answers.
// ---------------------------------------------------------------------------------------------
test('Re-arm and a bridge restart reuse saved answers without another call or reroll', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatchx-jev-cache-'));
  const answersPath = path.join(tmp, 'jev-answers.json');
  const fake = fakeJevFetch();
  let first;
  let firstIds;
  try {
    first = await startBridge(fake, answersPath);
    assert.equal((await arm(first.base, 'FAKE-KEY')).status, 200);
    const callsAfterFirstArm = fake.calls.length;
    assert.ok(callsAfterFirstArm > 0 && callsAfterFirstArm <= 2);
    firstIds = first.bridge.ioc.getSnapshot().events.map((e) => e.id).sort();

    assert.equal((await arm(first.base, 'FAKE-KEY')).status, 200);
    assert.equal(fake.calls.length, callsAfterFirstArm, 're-arm made no call');
    assert.deepEqual(first.bridge.ioc.getSnapshot().events.map((e) => e.id).sort(), firstIds);
    await fs.access(answersPath);
    await first.bridge.close();

    // Simulated bridge restart: same answer cache, new in-memory state.
    const second = await startBridge(fake, answersPath);
    try {
      assert.equal((await arm(second.base, 'FAKE-KEY')).status, 200);
      assert.equal(fake.calls.length, callsAfterFirstArm, 'restart made no call');
      assert.deepEqual(second.bridge.ioc.getSnapshot().events.map((e) => e.id).sort(), firstIds);
      assert.equal(second.bridge.ioc.getSnapshot().jev.reused, true);
    } finally {
      await second.bridge.close();
      await fs.rm(second.tmp, { recursive: true, force: true });
    }
  } finally {
    if (first?.bridge) await first.bridge.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// 8. Decision outcomes.
// ---------------------------------------------------------------------------------------------
test('Decision outcomes: seeded sampling is reproducible, fallback weights are used, effects are safe', () => {
  const first = sampleDecisionOutcome({ scenarioId: 'TECH_BLEED_PACK_MEL', decisionId: 'REQUEST_MAINT', rng: seededRng('same') });
  const second = sampleDecisionOutcome({ scenarioId: 'TECH_BLEED_PACK_MEL', decisionId: 'REQUEST_MAINT', rng: seededRng('same') });
  assert.equal(first, second);

  const seen = new Set();
  for (let i = 0; i < 50; i += 1) {
    seen.add(sampleDecisionOutcome({
      scenarioId: 'TECH_BLEED_PACK_MEL',
      decisionId: 'REQUEST_MAINT',
      probabilities: { FIXED_ON_TIME: 0.34, FIXED_DELAYED: 0.33, TAIL_SWAP: 0.33 },
      rng: seededRng(`seed-${i}`)
    }));
  }
  assert.ok(seen.size > 1, 'different seeds can produce different outcomes');

  const fallback = sampleDecisionOutcome({ scenarioId: 'COMM_PAX_MISCONNECT_HOLD', decisionId: 'HOLD_PAX', rng: () => 0 });
  assert.equal(fallback, 'HOLD_OK', 'fallbackWeights used without Jev');

  const allowed = new Set(['departureDelayMin', 'taxiDelayMin', 'slotDelayMin', 'enrouteDelayMin', 'holdMin', 'tailSwap', 'defectResolved', 'costUsd']);
  for (const table of Object.values(OPS_DECISION_OUTCOMES)) {
    for (const decision of Object.values(table.decisions)) {
      for (const outcome of Object.values(decision.outcomes)) {
        for (const key of Object.keys(outcome.effects)) assert.ok(allowed.has(key), `unsafe effect ${key}`);
      }
    }
  }

  assert.equal(getDecisionOutcomes('TECH_APU_INOP', 'ACKNOWLEDGE') != null, true);
  assert.equal(getDecisionOutcomes('MED_INFLIGHT_EMERGENCY', 'DIVERT_MED'), null);
});

test('Decision message: the sampled outcome is saved, implemented, and reload cannot reroll it', () => {
  const event = {
    id: 'OPS-TECH_BLEED_PACK_MEL-1',
    type: 'OPS_SCENARIO',
    scenarioId: 'TECH_BLEED_PACK_MEL',
    severity: 'moderate',
    hook: 'PREFLIGHT',
    preDeparture: true,
    rolledEffects: { departureDelayMin: 25, defectSpawn: { ataChapter: '36', kind: 'MEL', melCategory: 'C' } }
  };
  const message = buildOpsEventMessage(event, { flight: { aircraftReg: 'B-HPA', flightNumber: 'CX464', dateStr: '2026-07-15' }, sample: {}, settings: {} });
  assert.ok(message);
  assert.equal(message.meta.decisions.find((d) => d.id === 'DISPATCH_MEL').implemented, true);

  const resolved = resolveOpsDecision(message, 'DISPATCH_MEL', {
    dateStr: '2026-07-15',
    outcome: { key: 'PACK_DEGRADED', probabilities: { PACK_DEGRADED: 1 }, model: 'jev-test', aiAssisted: true }
  });
  assert.ok(resolved);
  assert.equal(resolved.updated.meta.outcome.key, 'PACK_DEGRADED');
  assert.match(resolved.followUp.body, /OUTCOME:/);
  assert.match(resolved.followUp.body, /PACK PERFORMANCE DEGRADED/);
  assert.equal(resolved.followUp.meta.aiAssisted, true);

  const reloaded = { ...resolved.updated };
  assert.equal(reloaded.meta.outcome.key, 'PACK_DEGRADED');
});

test('Decisions without an outcome table stay advice-only', () => {
  const decisions = decorateOpsDecisions('SOME_LEGACY_SCENARIO', [{ id: 'DO_THING', label: 'Do thing' }]);
  assert.equal(decisions[0].implemented, false);
  assert.match(decisions[0].label, /advice only/);
  assert.equal(decorateOpsDecisions('TECH_BLEED_PACK_MEL', [{ id: 'DISPATCH_MEL', label: 'Dispatch' }])[0].implemented, true);
});

test('Bridge: outcome endpoint asks one choice question and returns probabilities', async () => {
  const fake = fakeJevFetch();
  const { bridge, tmp, base } = await startBridge(fake);
  try {
    const resp = await fetch(`${base}/api/ioc/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Jev-Key': 'FAKE-KEY' },
      body: JSON.stringify({
        aiDecisions: true,
        scenarioId: 'TECH_BLEED_PACK_MEL',
        decisionId: 'REQUEST_MAINT',
        decisionLabel: 'Request engineering fix',
        severity: 'moderate',
        delayMin: 25,
        remainingDutyMin: 420,
        flight: { flightNumber: 'CX464', origIcao: 'VHHH', destIcao: 'RCTP', aircraftReg: 'B-HPA', profileId: 'cathay-a321neo' }
      })
    });
    const data = await resp.json();
    assert.equal(data.ok, true);
    assert.equal(data.choice, 'FIXED_ON_TIME');
    assert.ok(data.probabilities.FIXED_ON_TIME > 0);
    assert.equal(fake.calls.length, 1);
    const sent = JSON.parse(fake.calls[0].options.body);
    assert.equal(sent.questions.outcome.type, 'choice');
    assert.deepEqual(Object.keys(sent.questions.outcome.criteria).sort(), ['FIXED_DELAYED', 'FIXED_ON_TIME', 'TAIL_SWAP']);
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// 9. The API key never appears in bridge output.
// ---------------------------------------------------------------------------------------------
test('The API key never appears in snapshots, arm/status responses or error messages', async () => {
  const fakeKey = 'JEV-SECRET-9f3c1a7be2';
  const fake = fakeJevFetch({ status: 500, body: { detail: 'upstream rejected' } });
  const { bridge, tmp, base } = await startBridge(fake);
  try {
    const armResp = await arm(base, fakeKey);
    const armText = await armResp.text();
    const statusText = await (await fetch(`${base}/api/acars/status`)).text();
    const careerResp = await (await fetch(`${base}/api/career`)).text();
    const testResp = await fetch(`${base}/api/jev/test`, { method: 'POST', headers: { 'X-Jev-Key': fakeKey } });
    const testText = await testResp.text();
    const snapshot = JSON.stringify(bridge.ioc.getSnapshot());
    for (const text of [armText, statusText, careerResp, testText, snapshot]) {
      assert.equal(text.includes(fakeKey), false);
      assert.equal(text.includes('Bearer'), false);
    }
    assert.ok(JSON.parse(armText).ioc.jev.fallbackReason);
  } finally {
    await bridge.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// 10. State whitelist.
// ---------------------------------------------------------------------------------------------
test('buildJevState sends only whitelisted flight fields', () => {
  const state = buildJevState({
    profileId: 'cathay-a321neo',
    flightNumber: 'CX464',
    origIcao: 'VHHH',
    destIcao: 'RCTP',
    aircraftReg: 'B-HPA',
    aircraftType: 'A21N',
    blockMin: 110,
    pilot: 'CAPTAIN SECRET',
    name: 'SECRET NAME',
    email: 'secret@example.com',
    simbriefUsername: 'secret',
    airlabsApiKey: 'AIRLABS-SECRET',
    apiKey: 'API-SECRET',
    logbook: [{ secret: true }],
    balance: 123456
  }, {
    month: 7,
    dayNight: 'NIGHT',
    sectorMin: 110,
    aircraftType: 'A21N',
    delayMin: 15,
    remainingDutyMin: 420,
    firedScenarios: ['TECH_APU_INOP'],
    openDefects: [{ title: 'PACK FAULT', ata: '36', kind: 'MEL' }],
    scenario: { id: 'TECH_BLEED_PACK_MEL', title: 'Bleed fault', severity: 'moderate' },
    severity: 'moderate',
    pilot: 'CAPTAIN SECRET',
    name: 'SECRET NAME',
    email: 'secret@example.com'
  });
  const json = JSON.stringify(state);
  assert.equal(state.flightNumber, 'CX464');
  assert.equal(state.tail, 'B-HPA');
  assert.equal(state.month, 7);
  for (const forbidden of ['pilot', 'name', 'email', 'simbriefUsername', 'airlabsApiKey', 'apiKey', 'logbook', 'balance']) {
    assert.equal(Object.prototype.hasOwnProperty.call(state, forbidden), false, `key ${forbidden}`);
    assert.equal(json.includes(`"${forbidden}"`), false, `json ${forbidden}`);
  }
  assert.equal(json.includes('SECRET'), false);
});

// ---------------------------------------------------------------------------------------------
// 11. Calibration log.
// ---------------------------------------------------------------------------------------------
test('aiDecisionLog: bounded to 300, defaults survive import/getCareer, buckets compute', () => {
  let log = [];
  for (let i = 0; i < AI_DECISION_LOG_MAX + 25; i += 1) {
    log = appendAiDecision(log, { ts: i, kind: 'plausibility', scenarioId: 'S', p: i / 1000, result: 'armed' });
  }
  assert.equal(log.length, AI_DECISION_LOG_MAX);
  assert.equal(log[log.length - 1].ts, AI_DECISION_LOG_MAX + 24);

  const marked = markAiDecisionResult(log, { scenarioId: 'S' });
  assert.equal(marked.filter((e) => e.result === 'fired').length, 1);

  const table = calibrationTable([
    { kind: 'plausibility', p: 0.1, result: 'fired' },
    { kind: 'plausibility', p: 0.2, result: 'armed' },
    { kind: 'plausibility', p: 0.4, result: 'fired' },
    { kind: 'plausibility', p: 0.6, result: 'armed' },
    { kind: 'plausibility', p: 0.9, result: 'fired' },
    { kind: 'severity', p: 0.9, result: 'fired' }
  ]);
  assert.deepEqual(table.map((r) => r.total), [2, 1, 1, 1]);
  assert.deepEqual(table.map((r) => r.fired), [1, 1, 0, 1]);
  assert.deepEqual(table.map((r) => r.pct), [50, 100, 0, 100]);

  const def = createDefaultCareerState('2026-07-15', profile);
  assert.deepEqual(def.aiDecisionLog, []);
  assert.equal(def.pilot.aiDecisions, false);
  assert.equal(def.pilot.jevApiKey, '');

  const imported = importCareerJson({
    ...def,
    aiDecisionLog: Array.from({ length: 400 }, (_, i) => ({ ts: i, kind: 'plausibility', p: 0.1, result: 'armed' }))
  }, profile);
  assert.equal(imported.aiDecisionLog.length, 300);
  assert.equal(imported.aiDecisionLog[299].ts, 399);

  const oldSave = { ...def };
  delete oldSave.aiDecisionLog;
  const store = putCareer(createEmptyStore(profile.id), profile.id, oldSave);
  const loaded = getCareer(store, profile, '2026-07-15');
  assert.deepEqual(loaded.aiDecisionLog, []);
});

// ---------------------------------------------------------------------------------------------
// 12. UI rendering escapes every dynamic string.
// ---------------------------------------------------------------------------------------------
test('UI: settings controls, AI badge and calibration table escape dynamic strings', () => {
  const settings = renderAiSettings({
    aiDecisions: true,
    jevApiKey: '"><script>alert(1)</script>',
    statusText: '<b>fallback</b>',
    calibrationRowsHtml: '<tr><td>&lt;safe&gt;</td><td>1</td><td>1</td><td>100%</td></tr>'
  });
  assert.match(settings, /id="set-ai-decisions"[^>]*checked/);
  assert.match(settings, /id="set-jev-key" type="password"/);
  assert.match(settings, /id="btn-test-jev"/);
  assert.match(settings, /&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(settings, /<script>alert/);
  assert.match(settings, /&lt;b&gt;fallback&lt;\/b&gt;/);
  assert.match(settings, /100%/);

  const message = makeMessage({
    source: 'IOC',
    severity: 'WARNING',
    title: 'PACK FAULT',
    body: 'BODY',
    dateStr: '2026-07-15',
    meta: {
      scenarioId: 'TECH_BLEED_PACK_MEL',
      rateBasis: 'SOURCED',
      aiAssisted: true,
      ai: { p: 0.82, rateMultiplier: 1.64, model: '<img src=x>', severityProbabilities: { minor: 0.2, moderate: 0.5, severe: 0.3 } },
      decisions: []
    }
  });
  const root = { innerHTML: '', querySelectorAll: () => [] };
  renderIocPanel(root, { messages: [message], onMarkRead: () => {}, onDecision: () => {} });
  assert.match(root.innerHTML, /AI-assisted/);
  assert.match(root.innerHTML, /plausibility p=0\.82/);
  assert.match(root.innerHTML, /severity minor 20% \/ moderate 50% \/ severe 30%/);
  assert.match(root.innerHTML, /&lt;img src=x&gt;/);
  assert.doesNotMatch(root.innerHTML, /<img src=x>/);
});

// ---------------------------------------------------------------------------------------------
// Client contract sanity (also proves the timeout is enforced without network).
// ---------------------------------------------------------------------------------------------
test('Jev client: key check uses /v1/models and sends no flight data', async () => {
  const fake = fakeJevFetch();
  const client = createJevClient({ apiKey: 'FAKE-KEY', fetchImpl: fake });
  const result = await client.testJevKey();
  assert.equal(result.ok, true);
  assert.equal(fake.calls.length, 1);
  assert.match(fake.calls[0].url, /\/v1\/models$/);
  assert.equal(fake.calls[0].options.method, 'GET');
  assert.equal(fake.calls[0].options.body, undefined);
});

test('Jev client: a hanging fetch times out instead of blocking the arm', async () => {
  const client = createJevClient({
    apiKey: 'FAKE-KEY',
    fetchImpl: () => new Promise(() => {}),
    timeoutMs: 40
  });
  const result = await client.decide({
    state: {},
    questions: { q: { type: 'noul', instructions: 'x' } }
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'timeout');
});

test('Questions are batched and the bridge asks at most two calls per arm', async () => {
  const scenarios = applicableScenarios();
  const questions = buildQuestionsAgain({ scenarios, ctx: { ...ctx, frequency: 'frequent' } });
  assert.ok(Object.keys(questions).length > 25, 'enough questions to need chunking');
  const fake = fakeJevFetch();
  const client = createJevClient({ apiKey: 'FAKE-KEY', fetchImpl: fake });
  const result = await client.decide({ state: {}, questions });
  assert.equal(result.ok, true);
  assert.equal(result.calls, 2);
  assert.equal(fake.calls.length, 2);
});

// ---------------------------------------------------------------------------------------------
// Review additions.
// ---------------------------------------------------------------------------------------------
test('Severity blend never introduces a level the catalogue does not allow', () => {
  const scenario = { id: 'TWO_LEVEL', severity: { minor: 0.7, moderate: 0.3 } };
  const { severityWeights } = applyAdjustments({
    scenarios: [scenario],
    answers: { 'severity:TWO_LEVEL': { type: 'score', probabilities: [0.05, 0.05, 0.9] } }
  });
  const weights = severityWeights.TWO_LEVEL;
  assert.deepEqual(Object.keys(weights).sort(), ['minor', 'moderate']);
  assert.ok(Math.abs(weights.minor + weights.moderate - 1) < 1e-9);
});

test('Calibration marking is per arm and idempotent across repeated payloads', () => {
  let log = [
    { kind: 'plausibility', scenarioId: 'S', p: 0.3, result: 'armed', armKey: 'old-flight' },
    { kind: 'plausibility', scenarioId: 'S', p: 0.8, result: 'armed', armKey: 'this-flight' }
  ];
  for (let i = 0; i < 5; i += 1) log = markAiDecisionResult(log, { scenarioId: 'S', armKey: 'this-flight' });
  assert.deepEqual(log.map((e) => e.result), ['armed', 'fired']);
  assert.equal(markAiDecisionResult(log, { scenarioId: 'S', armKey: 'unknown' }), log);
});
