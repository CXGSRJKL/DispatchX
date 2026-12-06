/**
 * Flight Duty Period (FDP) rule sets selectable per airline profile.
 *
 * These are deliberately simplified lookup approximations for simulation use only —
 * they are NOT a substitute for the actual regulation or an operator's approved FTL scheme.
 * Each rule set maps (sign-on time of day, sector count) -> maximum FDP in minutes.
 */

function normalizeMinutes(signOnMin) {
  return ((Math.round(signOnMin) % 1440) + 1440) % 1440;
}

/** HKCAD CAD 371 acclimatised max FDP (conservative table, as originally shipped). */
function cad371(signOnMin, sectorCount) {
  const norm = normalizeMinutes(signOnMin);
  const isPrimeDay = norm >= 360 && norm < 840; // 06:00 - 13:59
  const isAfternoon = norm >= 840 && norm < 1320; // 14:00 - 21:59

  if (sectorCount <= 2) {
    if (isPrimeDay) return 780;
    if (isAfternoon) return 720;
    return 660;
  }
  if (sectorCount <= 4) {
    if (isPrimeDay) return 690;
    if (isAfternoon) return 630;
    return 585;
  }
  return 540;
}

/** EASA ORO.FTL.205 basic max daily FDP, acclimatised crew (simplified). */
function easa(signOnMin, sectorCount) {
  const norm = normalizeMinutes(signOnMin);
  let base; // minutes, for 1-2 sectors
  if (norm >= 360 && norm < 810) base = 780; // 06:00 - 13:29 -> 13:00
  else if (norm >= 810 && norm < 1020) base = 780 - (Math.floor((norm - 810) / 30) + 1) * 15; // 13:30 - 16:59 steps down 15 min per 30 min
  else if (norm >= 1020 || norm < 300) base = 660; // 17:00 - 04:59 -> 11:00
  else base = 720 + Math.floor((norm - 300) / 15) * 15; // 05:00 - 05:59 ramps 12:00 -> 12:45
  const extra = Math.max(0, sectorCount - 2) * 15;
  return Math.max(540, base - extra);
}

/** US FAR 117 Table B, unaugmented, simplified to 3 sector bands. */
function far117(signOnMin, sectorCount) {
  const norm = normalizeMinutes(signOnMin);
  const h = norm / 60;
  let hours; // for 1-4 sectors
  if (h >= 5 && h < 6) hours = 12;
  else if (h >= 6 && h < 7) hours = 13;
  else if (h >= 7 && h < 12) hours = 14;
  else if (h >= 12 && h < 13) hours = 13;
  else if (h >= 13 && h < 17) hours = 12;
  else if (h >= 17 && h < 22) hours = 12;
  else if (h >= 22 && h < 23) hours = 11;
  else if (h >= 23 || h < 4) hours = 9.5;
  else hours = 10; // 04:00 - 04:59
  const extra = Math.max(0, sectorCount - 4) * 0.5;
  return Math.round(Math.max(7, hours - extra) * 60);
}

export const FTL_RULESETS = {
  CAD371: { id: 'CAD371', label: 'HKCAD CAD 371', legalLabel: 'CAD 371 LEGAL', restLabel: 'CAD 371 Crew Rest Day Off', fn: cad371 },
  EASA: { id: 'EASA', label: 'EASA ORO.FTL (simplified)', legalLabel: 'EASA FTL LEGAL', restLabel: 'EASA FTL Crew Rest Day Off', fn: easa },
  FAR117: { id: 'FAR117', label: 'FAA FAR 117 (simplified)', legalLabel: 'FAR 117 LEGAL', restLabel: 'FAR 117 Crew Rest Day Off', fn: far117 }
};

export function getFtlRuleset(id) {
  return FTL_RULESETS[id] || FTL_RULESETS.CAD371;
}

/**
 * Maximum FDP in minutes. `ruleId` defaults to CAD 371 so existing callers keep working.
 */
export function getMaxFdpMinutes(signOnMin, sectorCount, ruleId = 'CAD371') {
  return getFtlRuleset(ruleId).fn(signOnMin, sectorCount);
}
