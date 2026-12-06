/**
 * Fuel price index used by IOC tankering.
 *
 * IMPORTANT: these are *dated index values* (USD per kg of Jet A-1), not live prices and not a quote.
 * The runtime never fetches prices over the network. The data comes from the research seed
 * (docs/research/fuel-prices.seed.json) converted to data/generated/fuel-prices.seed.js with
 *   node tools/seed-to-module.mjs docs/research/fuel-prices.seed.json data/generated/fuel-prices.seed.js FUEL_PRICES_SEED
 * Airport figures are ESTIMATE indices over a derived US Gulf Coast spot baseline (airline contract
 * prices are confidential), so treat them as plausible relative differences, not real quotes.
 */
import { FUEL_PRICES_SEED } from './generated/fuel-prices.seed.js';

function buildAirports(seed) {
  const out = {};
  for (const [icao, rec] of Object.entries(seed?.airports || {})) {
    out[icao] = {
      ...rec,
      basis: String(rec.basis || 'estimate').toUpperCase(),
      confidence: String(rec.confidence || 'medium').toUpperCase()
    };
  }
  return out;
}

export const FUEL_PRICES = {
  asOf: FUEL_PRICES_SEED.asOf,
  unit: FUEL_PRICES_SEED.unit || 'USD_per_kg',
  stub: false,
  baseline: FUEL_PRICES_SEED.baseline,
  notes: FUEL_PRICES_SEED.notes || [],
  staleDays: 90,
  airports: buildAirports(FUEL_PRICES_SEED)
};

/**
 * Price lookup with the documented fallback order:
 *   profile override -> dated dataset -> null.
 * Never returns NaN: a missing or malformed record is reported as null.
 */
export function getFuelPrice(icao, { profile = null, dataset = FUEL_PRICES } = {}) {
  const code = String(icao || '').toUpperCase();
  if (!code) return null;

  const override = profile?.fuelPrices?.[code] ?? profile?.fuelPrices?.[icao];
  if (override != null) {
    const usdPerKg = typeof override === 'number' ? override : Number(override.usdPerKg);
    if (Number.isFinite(usdPerKg) && usdPerKg > 0) {
      return {
        icao: code,
        iata: typeof override === 'object' ? override.iata || null : null,
        usdPerKg,
        indexVsBaseline: typeof override === 'object' && Number.isFinite(override.indexVsBaseline) ? override.indexVsBaseline : null,
        basis: 'PROFILE_OVERRIDE',
        confidence: 'HIGH',
        source: 'profile'
      };
    }
    return null;
  }

  const rec = dataset?.airports?.[code];
  if (!rec) return null;
  const usdPerKg = Number(rec.usdPerKg);
  if (!Number.isFinite(usdPerKg) || usdPerKg <= 0) return null;
  return {
    icao: code,
    iata: rec.iata || null,
    usdPerKg,
    indexVsBaseline: Number.isFinite(rec.indexVsBaseline) ? rec.indexVsBaseline : null,
    basis: rec.basis || 'DATASET',
    confidence: rec.confidence || 'MEDIUM',
    source: 'dataset'
  };
}

/** True when the price index is older than `staleDays` (default 90) or undated. */
export function isFuelPriceDataStale(asOf, todayStr, staleDays = 90) {
  const parse = (s) => {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };
  const from = parse(asOf);
  const to = parse(todayStr);
  if (from == null || to == null) return true;
  const days = Math.max(0, Math.round((to - from) / 86400000));
  return days > (Number.isFinite(staleDays) ? staleDays : 90);
}
