/**
 * Airport operations data used by IOC diversion ranking (runway length, surface, ARFF category).
 *
 * Source: docs/research/airport-ops.seed.json (OurAirports), converted to
 * data/generated/airport-ops.seed.js. arffCategory and open24h are not published there and stay null
 * (treated as unknown); airports with no runway data are only used when "allow unknown ops" is on.
 */
import { AIRPORT_OPS_SEED } from './generated/airport-ops.seed.js';

export const AIRPORT_OPS = AIRPORT_OPS_SEED;

export function getAirportOps(icao, { dataset = AIRPORT_OPS } = {}) {
  const code = String(icao || '').toUpperCase();
  if (!code) return null;
  return dataset?.[code] || null;
}
