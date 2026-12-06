/**
 * Airport operations data used by IOC diversion ranking (runway length, surface, ARFF category).
 *
 * STUB: the research seed has not been imported yet, so this module exports an empty table.
 * When `AIRPORT_OPS` is empty, diversion ranking excludes every candidate unless the caller
 * explicitly allows airports with unknown ops data (a setting in the UI).
 *
 * Generate the real module with:
 *   node tools/seed-to-module.mjs docs/research/airport-ops.seed.json data/airport-ops.js AIRPORT_OPS
 */

export const AIRPORT_OPS = {};

export function getAirportOps(icao, { dataset = AIRPORT_OPS } = {}) {
  const code = String(icao || '').toUpperCase();
  if (!code) return null;
  return dataset?.[code] || null;
}
