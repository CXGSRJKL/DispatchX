/**
 * Fuel price index used by IOC tankering.
 *
 * IMPORTANT: these are *dated index values* (USD per kg of Jet A-1), not live prices and not a
 * quote. The runtime never fetches prices over the network. Replace this module with the output of
 * `node tools/seed-to-module.mjs docs/research/fuel-prices.seed.json data/fuel-prices.js FUEL_PRICES`
 * when the research seed is available.
 *
 * The data below is an explicit STUB: a uniform baseline for the Cathay profile's airports. It is
 * flagged `stub: true` so the UI posts a one-time warning that fuel planning is using placeholder data.
 */

const STUB_BASELINE_USD_PER_KG = 0.85;
const STUB_AS_OF = '2026-11-01';

const STUB_AIRPORTS = {
  VHHH: { iata: 'HKG', indexVsBaseline: 1.0, confidence: 'STUB' },
  RCTP: { iata: 'TPE', indexVsBaseline: 1.0, confidence: 'STUB' },
  RCKH: { iata: 'KHH', indexVsBaseline: 1.0, confidence: 'STUB' },
  RJFF: { iata: 'FUK', indexVsBaseline: 1.0, confidence: 'STUB' },
  RJBB: { iata: 'KIX', indexVsBaseline: 1.0, confidence: 'STUB' },
  RJGG: { iata: 'NGO', indexVsBaseline: 1.0, confidence: 'STUB' },
  RKSI: { iata: 'ICN', indexVsBaseline: 1.0, confidence: 'STUB' },
  VTBS: { iata: 'BKK', indexVsBaseline: 1.0, confidence: 'STUB' },
  VTSP: { iata: 'HKT', indexVsBaseline: 1.0, confidence: 'STUB' },
  WSSS: { iata: 'SIN', indexVsBaseline: 1.0, confidence: 'STUB' },
  WMKK: { iata: 'KUL', indexVsBaseline: 1.0, confidence: 'STUB' },
  WMKP: { iata: 'PEN', indexVsBaseline: 1.0, confidence: 'STUB' },
  VVNB: { iata: 'HAN', indexVsBaseline: 1.0, confidence: 'STUB' },
  VVTS: { iata: 'SGN', indexVsBaseline: 1.0, confidence: 'STUB' },
  VDTI: { iata: 'KTI', indexVsBaseline: 1.0, confidence: 'STUB' },
  RPLL: { iata: 'MNL', indexVsBaseline: 1.0, confidence: 'STUB' },
  RPVM: { iata: 'CEB', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZGGG: { iata: 'CAN', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSAM: { iata: 'XMN', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSFZ: { iata: 'FOC', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZJHK: { iata: 'HAK', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSWZ: { iata: 'WNZ', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSHC: { iata: 'HGH', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSNB: { iata: 'NGB', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZGHA: { iata: 'CSX', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZHHH: { iata: 'WUH', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSNJ: { iata: 'NKG', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSPD: { iata: 'PVG', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZUCK: { iata: 'CKG', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZUTF: { iata: 'TFU', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZHCC: { iata: 'CGO', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZLXY: { iata: 'XIY', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSQD: { iata: 'TAO', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZBAA: { iata: 'PEK', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZYHB: { iata: 'HRB', indexVsBaseline: 1.0, confidence: 'STUB' },
  ZSSS: { iata: 'SHA', indexVsBaseline: 1.0, confidence: 'STUB' },
  RJAA: { iata: 'NRT', indexVsBaseline: 1.0, confidence: 'STUB' },
  RJTT: { iata: 'HND', indexVsBaseline: 1.0, confidence: 'STUB' },
  RJCC: { iata: 'CTS', indexVsBaseline: 1.0, confidence: 'STUB' },
  WADD: { iata: 'DPS', indexVsBaseline: 1.0, confidence: 'STUB' },
  WIII: { iata: 'CGK', indexVsBaseline: 1.0, confidence: 'STUB' },
  WARR: { iata: 'SUB', indexVsBaseline: 1.0, confidence: 'STUB' }
};

function buildAirports() {
  const out = {};
  for (const [icao, rec] of Object.entries(STUB_AIRPORTS)) {
    out[icao] = {
      iata: rec.iata,
      usdPerKg: Number((STUB_BASELINE_USD_PER_KG * rec.indexVsBaseline).toFixed(4)),
      indexVsBaseline: rec.indexVsBaseline,
      basis: 'STUB_UNIFORM_BASELINE',
      confidence: rec.confidence
    };
  }
  return out;
}

export const FUEL_PRICES = {
  asOf: STUB_AS_OF,
  unit: 'USD_per_kg',
  stub: true,
  baseline: { usdPerKg: STUB_BASELINE_USD_PER_KG, note: 'Placeholder uniform baseline until the research seed is imported.' },
  staleDays: 90,
  airports: buildAirports()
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
