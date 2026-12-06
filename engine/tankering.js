/**
 * Fuel tankering model (IOC).
 *
 * Carrying X kg of extra fuel for T hours burns X·p·T kg more on the sector. The rest,
 * X·(1 − p·T), replaces fuel which would otherwise be bought at the destination, so the net saving is
 *   net = X·(1 − p·T)·Pdest − X·Porig.
 * Tankering only makes sense when Pdest/Porig > 1/(1 − p·T) and the saving clears the minimum.
 *
 * Pure and deterministic: prices, hours and caps are explicit inputs.
 */

export const DEFAULT_TANKER_BURN_PENALTY_PER_HOUR = 0.03;
export const DEFAULT_TANKER_MIN_SAVING_USD = 0;
export const TANKER_STEP_KG = 50;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function finiteNonNegative(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Evaluate whether to tanker fuel at the origin for the destination price.
 * Extra fuel is rounded DOWN to 50 kg steps. Every structural cap that limits the recommendation is
 * reported in `reasons`.
 */
export function evaluateTankering({
  origPriceUsdPerKg,
  destPriceUsdPerKg,
  flightHours = 0,
  nextSectorFuelNeedKg = null,
  maxExtraKg = null,
  burnPenaltyPerHour = DEFAULT_TANKER_BURN_PENALTY_PER_HOUR,
  minSavingUsd = DEFAULT_TANKER_MIN_SAVING_USD,
  carryFraction = 1,
  tankCapacityKg = null,
  mtowHeadroomKg = null,
  mlwHeadroomKg = null
} = {}) {
  const reasons = [];
  const porig = Number(origPriceUsdPerKg);
  const pdest = Number(destPriceUsdPerKg);
  const hours = finiteNonNegative(flightHours) ?? 0;
  const p = finiteNonNegative(burnPenaltyPerHour) ?? DEFAULT_TANKER_BURN_PENALTY_PER_HOUR;
  const fraction = Math.max(0, Math.min(1, Number.isFinite(Number(carryFraction)) ? Number(carryFraction) : 1));
  const minimum = Number.isFinite(Number(minSavingUsd)) ? Number(minSavingUsd) : DEFAULT_TANKER_MIN_SAVING_USD;
  const empty = {
    recommended: false,
    extraFuelKg: 0,
    candidateExtraKg: 0,
    netSavingUsd: 0,
    breakEvenRatio: null,
    reasons
  };

  if (!Number.isFinite(porig) || porig <= 0 || !Number.isFinite(pdest) || pdest <= 0) {
    reasons.push('Missing or invalid fuel price at origin or destination.');
    return empty;
  }

  const carryForward = 1 - p * hours;
  const breakEvenRatio = carryForward > 0 ? 1 / carryForward : Infinity;
  const ratio = pdest / porig;
  const netPerKg = carryForward * pdest - porig;

  const caps = [];
  const addCap = (label, value) => {
    const n = finiteNonNegative(value);
    if (n != null) caps.push({ label, value: n });
  };
  if (nextSectorFuelNeedKg != null) addCap('Next-sector fuel need', Number(nextSectorFuelNeedKg) * fraction);
  addCap('Maximum extra fuel', maxExtraKg);
  addCap('Remaining tank capacity', tankCapacityKg);
  addCap('MTOW headroom', mtowHeadroomKg);
  addCap('MLW headroom', mlwHeadroomKg);

  const capMin = caps.length > 0 ? Math.min(...caps.map((c) => c.value)) : Infinity;
  const rawExtra = Number.isFinite(capMin) ? capMin : 0;
  const candidateExtraKg = Math.max(0, Math.floor(rawExtra / TANKER_STEP_KG) * TANKER_STEP_KG);
  const netSavingUsd = round2(candidateExtraKg * netPerKg);

  if (carryForward <= 0) {
    reasons.push(`Burn penalty ${(p * 100).toFixed(1)}%/h over ${hours.toFixed(1)} h consumes all carried fuel.`);
  } else if (ratio <= breakEvenRatio) {
    reasons.push(`Price ratio ${ratio.toFixed(3)} does not beat the break-even ratio ${breakEvenRatio.toFixed(3)}.`);
  }
  if (nextSectorFuelNeedKg != null && fraction <= 0) {
    reasons.push('Carry fraction is zero: no fuel may be carried for the next sector.');
  }

  const binding = caps.filter((c) => c.value <= capMin + 1e-9 && Number.isFinite(capMin));
  for (const cap of binding) reasons.push(`${cap.label} limit (${Math.round(cap.value)} kg) binds.`);
  if (Number.isFinite(capMin) && capMin < 50) reasons.push('No 50 kg increment fits within the available cap.');

  const recommended = carryForward > 0
    && ratio > breakEvenRatio
    && candidateExtraKg > 0
    && netSavingUsd >= minimum;

  if (recommended) {
    reasons.unshift(`Tankering ${candidateExtraKg} kg saves ${netSavingUsd.toFixed(2)} USD (ratio ${ratio.toFixed(3)} vs break-even ${breakEvenRatio.toFixed(3)}).`);
  } else if (carryForward > 0 && ratio > breakEvenRatio && netSavingUsd < minimum) {
    reasons.push(`Net saving ${netSavingUsd.toFixed(2)} USD is below the minimum ${minimum.toFixed(2)} USD.`);
  }

  return {
    recommended,
    extraFuelKg: recommended ? candidateExtraKg : 0,
    candidateExtraKg,
    netSavingUsd,
    breakEvenRatio: Number.isFinite(breakEvenRatio) ? round2(breakEvenRatio) : Infinity,
    netPerKg: round2(netPerKg),
    priceRatio: round2(ratio),
    reasons
  };
}
