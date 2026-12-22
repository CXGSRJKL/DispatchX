/**
 * Optional Jev (TypeSafe AI "System One") decision layer — pure helpers and the provider contract.
 *
 * The engine proposes, Jev only weights, the engine validates: nothing in this module can change a
 * scenario's applicability, the per-flight event budget, mutual exclusions, the severe cap, or any
 * fuel / diversion / FTL / MEL number. With the feature off (the default) none of this runner is used.
 *
 * No network here. The bridge owns the HTTP client (bridge/jev-client.mjs).
 */

import { OPS_NON_EVENT_IDS, scenarioApplies } from '../data/ops-scenarios.js';
import { getDecisionOutcomes } from '../data/ops-decision-outcomes.js';

export const JEV_DEFAULT_MODEL = 'jev-latest';
export const JEV_DEFAULT_BASE_URL = 'https://api.typesafe.ai/v1/systemone';
export const JEV_MAX_QUESTION_OPTIONS = 10;
export const AI_DECISION_LOG_MAX = 300;
export const SEVERITY_LEVELS = Object.freeze(['minor', 'moderate', 'severe']);

/** Probability of 0.5 is neutral: it must leave the catalogue rate unchanged. */
export const JEV_NEUTRAL_P = 0.5;
export const JEV_MIN_MULTIPLIER = 0.25;
export const JEV_MAX_MULTIPLIER = 3;

const round6 = (n) => Number(Number(n).toFixed(6));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFiniteIn = (n, lo, hi) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;

function severityLevels(scenario) {
  const weights = scenario?.severity || {};
  return SEVERITY_LEVELS.filter((level) => Number(weights[level]) > 0);
}

function isCandidateScenario(scenario, ctx) {
  if (!scenario || !scenario.id) return false;
  if (scenario.implementationTier !== 1) return false;
  if (OPS_NON_EVENT_IDS.includes(scenario.id)) return false;
  if (!scenarioApplies(scenario, ctx)) return false;
  if (ctx?.frequency) {
    const rate = Number(scenario.gameRate?.[ctx.frequency]) || 0;
    if (rate <= 0) return false;
  }
  return true;
}

/**
 * Build the batched question set for one armed flight.
 * @param {{scenarios?: Array<object>, ctx?: object}} input
 * @returns {Record<string, object>} question name -> TypeSafe question
 */
export function buildQuestions({ scenarios = [], ctx = {} } = {}) {
  const questions = {};
  for (const scenario of Array.isArray(scenarios) ? scenarios : []) {
    if (!isCandidateScenario(scenario, ctx)) continue;
    const title = scenario.title || scenario.id;
    questions[`plausibility:${scenario.id}`] = {
      type: 'noul',
      instructions: `Given this flight situation, is it realistic for ${title} to occur on this flight?`
    };
    if (severityLevels(scenario).length > 1) {
      questions[`severity:${scenario.id}`] = {
        type: 'score',
        instructions: `How severe would ${title} be on this flight, from minor to severe?`,
        criteria: [...SEVERITY_LEVELS]
      };
    }
  }
  return questions;
}

function parseNoul(value) {
  if (!isObject(value) || value.type !== 'noul') return null;
  if (!isFiniteIn(value.noul, 0, 1)) return null;
  return { type: 'noul', p: Number(value.noul) };
}

function parseChoice(value, criteria) {
  if (!isObject(value) || value.type !== 'choice') return null;
  const keys = Object.keys(criteria || {});
  if (keys.length === 0 || !keys.includes(value.choice)) return null;
  if (!isObject(value.probabilities)) return null;
  const probabilities = {};
  let total = 0;
  for (const [key, p] of Object.entries(value.probabilities)) {
    if (!keys.includes(key)) return null;
    if (!isFiniteIn(p, 0, 1)) return null;
    probabilities[key] = Number(p);
    total += Number(p);
  }
  if (Math.abs(total - 1) > 0.02) return null;
  const confidence = isFiniteIn(value.confidence, 0, 1)
    ? Number(value.confidence)
    : Number(probabilities[value.choice] ?? 0);
  return { type: 'choice', choice: value.choice, confidence, probabilities };
}

function parseScore(value, criteria) {
  if (!isObject(value) || value.type !== 'score') return null;
  const levels = Array.isArray(criteria) ? criteria.length : 0;
  if (levels < 2) return null;
  if (typeof value.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > levels - 1) return null;
  if (!isObject(value.probabilities)) return null;
  const probabilities = new Array(levels).fill(null);
  let total = 0;
  for (const [key, p] of Object.entries(value.probabilities)) {
    if (!/^\d+$/.test(key)) return null;
    const index = Number(key);
    if (index < 0 || index >= levels) return null;
    if (!isFiniteIn(p, 0, 1)) return null;
    probabilities[index] = Number(p);
    total += Number(p);
  }
  if (probabilities.some((p) => p == null)) return null;
  if (Math.abs(total - 1) > 0.02) return null;
  const confidence = isFiniteIn(value.confidence, 0, 1) ? Number(value.confidence) : null;
  return { type: 'score', score: Number(value.score), confidence, probabilities };
}

/**
 * Validate and normalise the answers for the questions we asked.
 * Never throws. A malformed answer becomes `null` for that question and does not affect the others.
 * @returns {Record<string, object|null>|null} null when the payload itself is unusable.
 */
export function parseAnswers(raw, questions = {}) {
  try {
    if (!isObject(raw)) return null;
    const answers = isObject(raw.answers) ? raw.answers : raw;
    const out = {};
    for (const [key, question] of Object.entries(questions || {})) {
      if (!(key in answers)) continue;
      const value = answers[key];
      let parsed = null;
      if (question?.type === 'noul') parsed = parseNoul(value);
      else if (question?.type === 'choice') parsed = parseChoice(value, question.criteria);
      else if (question?.type === 'score') parsed = parseScore(value, question.criteria);
      out[key] = parsed;
    }
    return out;
  } catch {
    return null;
  }
}

function normaliseCatalogueSeverity(scenario) {
  const levels = severityLevels(scenario);
  if (levels.length === 0) return null;
  const raw = levels.map((level) => Math.max(0, Number(scenario.severity[level]) || 0));
  const total = raw.reduce((sum, w) => sum + w, 0);
  if (!(total > 0)) return null;
  return Object.fromEntries(levels.map((level, i) => [level, raw[i] / total]));
}

/**
 * Turn validated answers into bounded engine weights.
 * @returns {{rateMultipliers: Record<string, number>, severityWeights: Record<string, object>, assisted: boolean, plausibility: Record<string, number>}}
 */
export function applyAdjustments({ scenarios = [], answers = {} } = {}) {
  const rateMultipliers = {};
  const severityWeights = {};
  const plausibility = {};
  let assisted = false;

  for (const scenario of Array.isArray(scenarios) ? scenarios : []) {
    if (!scenario || !scenario.id) continue;
    const pAnswer = answers?.[`plausibility:${scenario.id}`];
    if (pAnswer?.type === 'noul') {
      const p = clamp(pAnswer.p, 0, 1);
      plausibility[scenario.id] = p;
      // p is plausibility ("could this happen here?"), not frequency, so the effect is deliberately
      // bounded: even a confident yes only triples the catalogue rate, a confident no quarters it.
      rateMultipliers[scenario.id] = round6(clamp(p / JEV_NEUTRAL_P, JEV_MIN_MULTIPLIER, JEV_MAX_MULTIPLIER));
      assisted = true;
    }

    const sAnswer = answers?.[`severity:${scenario.id}`];
    const catalogue = normaliseCatalogueSeverity(scenario);
    if (sAnswer?.type === 'score' && catalogue) {
      // Blend only over the levels the catalogue allows: Jev may reweight them but can never introduce
      // a severity the scenario has no effects for (which would also trip the one-severe cap).
      const levels = Object.keys(catalogue);
      const blended = {};
      for (const level of levels) {
        const jev = sAnswer.probabilities[SEVERITY_LEVELS.indexOf(level)] ?? 0;
        blended[level] = 0.5 * catalogue[level] + 0.5 * jev;
      }
      const total = levels.reduce((sum, level) => sum + blended[level], 0);
      if (total > 0) {
        const normalised = {};
        for (const level of levels) normalised[level] = round6(blended[level] / total);
        // Correct any rounding drift so the weights sum to exactly 1.
        const last = levels[levels.length - 1];
        const drift = round6(1 - levels.reduce((sum, level) => sum + normalised[level], 0));
        if (drift !== 0) normalised[last] = round6(normalised[last] + drift);
        severityWeights[scenario.id] = normalised;
        assisted = true;
      }
    }
  }

  return { rateMultipliers, severityWeights, assisted, plausibility };
}

const WHITELIST_KEYS = Object.freeze([
  'profileId',
  'flightNumber',
  'origIcao',
  'destIcao',
  'month',
  'dayNight',
  'sectorMin',
  'aircraftType',
  'tail',
  'openDefects',
  'delayMin',
  'remainingDutyMin',
  'firedScenarios',
  'scenario',
  'severity'
]);

function defectSummary(defect) {
  if (!defect || typeof defect !== 'object') return null;
  return {
    title: String(defect.title || defect.code || '').slice(0, 120),
    ataChapter: String(defect.ata || defect.ataChapter || '').slice(0, 8),
    kind: String(defect.kind || '').slice(0, 12)
  };
}

/**
 * The only flight/career data ever sent to a third party. Built from an explicit whitelist: no pilot
 * name, e-mail, SimBrief username, API keys, logbook, money or save-file content can leak in.
 */
export function buildJevState(flight = {}, ctx = {}) {
  const state = {
    profileId: String(flight.profileId || ''),
    flightNumber: String(flight.flightNumber || ''),
    origIcao: String(flight.origIcao || flight.orig || ''),
    destIcao: String(flight.destIcao || flight.dest || ''),
    month: Number.isFinite(Number(ctx.month)) ? Number(ctx.month) : null,
    dayNight: String(ctx.dayNight || 'DAY').toUpperCase() === 'NIGHT' ? 'NIGHT' : 'DAY',
    sectorMin: Number(ctx.sectorMin ?? flight.sectorMin ?? flight.blockMin) || 0,
    aircraftType: String(ctx.aircraftType || flight.aircraftType || ''),
    tail: String(flight.aircraftReg || ''),
    openDefects: (Array.isArray(ctx.openDefects) ? ctx.openDefects : [])
      .slice(0, 10)
      .map(defectSummary)
      .filter(Boolean),
    delayMin: Math.max(0, Number(ctx.delayMin) || 0),
    remainingDutyMin: Number.isFinite(Number(ctx.remainingDutyMin)) ? Number(ctx.remainingDutyMin) : null,
    firedScenarios: (Array.isArray(ctx.firedScenarios) ? ctx.firedScenarios : [])
      .slice(0, 20)
      .map((id) => String(id)),
    scenario: ctx.scenario && typeof ctx.scenario === 'object'
      ? {
          id: String(ctx.scenario.id || ''),
          title: String(ctx.scenario.title || ''),
          severity: String(ctx.scenario.severity || '')
        }
      : null,
    severity: ctx.severity ? String(ctx.severity) : null
  };
  // Defensive guard: the whitelist is the contract, so assert no forbidden key slips in.
  for (const key of Object.keys(state)) {
    if (!WHITELIST_KEYS.includes(key)) delete state[key];
  }
  return state;
}

/** Deterministic rng (mulberry32) from a string or number seed, for reproducible outcome sampling. */
export function seededRng(seed) {
  let h = 2166136261;
  const text = String(seed);
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickWeightedKey(weights, rng) {
  const entries = Object.entries(weights || {}).filter(([, weight]) => Number.isFinite(Number(weight)) && Number(weight) > 0);
  if (entries.length === 0) return null;
  const total = entries.reduce((sum, [, weight]) => sum + Number(weight), 0);
  let roll = clamp(Number(rng()) || 0, 0, 0.999999) * total;
  for (const [key, weight] of entries) {
    roll -= Number(weight);
    if (roll < 0) return key;
  }
  return entries[entries.length - 1][0];
}

/**
 * Sample one decision outcome with the seeded rng. Jev probabilities are used only if they cover the
 * table's outcome keys and are finite; otherwise the table's fixed fallback weights are used.
 */
export function sampleDecisionOutcome({ scenarioId, decisionId, probabilities = null, rng = Math.random } = {}) {
  const entry = getDecisionOutcomes(scenarioId, decisionId);
  if (!entry) return null;
  const keys = Object.keys(entry.outcomes || {});
  const usable = isObject(probabilities)
    && keys.length > 0
    && Object.entries(probabilities).every(([key, p]) => keys.includes(key) && isFiniteIn(p, 0, 1))
    && Object.keys(probabilities).length > 0;
  const weights = usable ? probabilities : entry.fallbackWeights;
  return pickWeightedKey(weights, rng);
}

/** The one `choice` question asked when a table-backed decision is clicked. */
export function buildOutcomeQuestion({ scenarioId, decisionId, decisionLabel = null } = {}) {
  const entry = getDecisionOutcomes(scenarioId, decisionId);
  if (!entry) return null;
  const criteria = {};
  for (const [key, outcome] of Object.entries(entry.outcomes)) {
    criteria[key] = outcome.label || key;
  }
  if (Object.keys(criteria).length < 1) return null;
  return {
    type: 'choice',
    instructions: `After the pilot chooses "${decisionLabel || decisionId}", which outcome is most likely for this flight?`,
    criteria
  };
}

/** Sample an outcome key from Jev choice answers (or null). */
export function outcomeFromAnswer(answer) {
  if (answer?.type !== 'choice' || !answer.choice) return null;
  return answer.choice;
}

const BUCKETS = Object.freeze([
  { label: '0–0.25', low: 0, high: 0.25 },
  { label: '0.25–0.5', low: 0.25, high: 0.5 },
  { label: '0.5–0.75', low: 0.5, high: 0.75 },
  { label: '0.75–1', low: 0.75, high: 1 }
]);

/** Bucket a plausibility probability into the calibration table's four bands. */
export function plausibilityBucket(p) {
  const value = clamp(Number(p) || 0, 0, 1);
  if (value < 0.25) return 0;
  if (value < 0.5) return 1;
  if (value < 0.75) return 2;
  return 3;
}

/** Append one calibration entry, keeping only the newest 300. */
export function appendAiDecision(log, entry) {
  const base = Array.isArray(log) ? log : [];
  return [...base, { ...entry }].slice(-AI_DECISION_LOG_MAX);
}

/**
 * Mark the plausibility entry asked for this scenario at this arm as fired. Idempotent: an entry that
 * is already fired, or one from another arm, is never touched, so repeated SSE payloads cannot walk
 * back through older flights' entries.
 */
export function markAiDecisionResult(log, { scenarioId, armKey = null, result = 'fired' } = {}) {
  const base = Array.isArray(log) ? log : [];
  for (let i = base.length - 1; i >= 0; i -= 1) {
    const entry = base[i];
    if (entry && entry.kind === 'plausibility' && entry.scenarioId === scenarioId && (entry.armKey ?? null) === armKey) {
      if (entry.result === result) return base;
      const next = base.slice();
      next[i] = { ...entry, result };
      return next;
    }
  }
  return base;
}

/** Calibration table for the plausibility questions: how often the event actually fired per p bucket. */
export function calibrationTable(log) {
  const total = BUCKETS.map((bucket) => ({ ...bucket, total: 0, fired: 0, pct: null }));
  for (const entry of Array.isArray(log) ? log : []) {
    if (!entry || entry.kind !== 'plausibility') continue;
    const p = Number(entry.p);
    if (!Number.isFinite(p)) continue;
    const row = total[plausibilityBucket(p)];
    row.total += 1;
    if (entry.result === 'fired') row.fired += 1;
  }
  for (const row of total) row.pct = row.total > 0 ? Math.round((row.fired / row.total) * 100) : null;
  return total;
}

/** Build the calibration entry saved after an arm-time plausibility/severity answer. */
export function plausibilityLogEntry({ scenarioId, question, p, result = 'scheduled', armKey = null, ts = null }) {
  return { ts, kind: 'plausibility', scenarioId, question, p, result, armKey };
}
