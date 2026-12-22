/**
 * Flight-data monitoring limits used by engine/flight-data-events.js.
 *
 * Simulation defaults chosen by DispatchX, not any airline's FDM programme. They follow public
 * references: the Flight Safety Foundation stabilised-approach gates (1,000 ft and 500 ft), the common
 * hard-landing inspection trigger of about 10 ft/s (600 fpm) or 2.6 g, and published approximate
 * tail-strike pitch attitudes at touchdown with the main gear compressed. Two levels per event, as in
 * airline FDM: CAUTION (noted, small score) and WARNING (reportable, may need an inspection).
 */

export const FDM_DEFAULT_LIMITS = Object.freeze({
  hardLanding: { cautionFpm: 450, warningFpm: 600, cautionG: 1.8, warningG: 2.6 },
  // Pitch (degrees nose up) at touchdown or rotation; overridden per type below.
  tailStrike: { cautionDeg: 8.5, warningDeg: 10.5 },
  stableApproach: { maxSinkFpm: 1000 },
  highSinkRate: { belowAglFt: 1000, cautionFpm: 1200, warningFpm: 1500, sustainS: 2 },
  bank: { cautionDeg: 33, warningDeg: 45, sustainS: 2 },
  overspeed: { warningAfterS: 3 },
  stallWarning: { minS: 1 },
  taxi: { turnSpeedKt: 30, turnRateDegS: 3, straightSpeedKt: 35, straightSustainS: 5, afterTouchdownS: 90 },
  goAround: { climbFt: 400, belowAglFt: 1500 }
});

// Approximate tail-strike pitch attitudes (gear compressed) from public type data; caution 2 deg below.
const TAIL_STRIKE_DEG = Object.freeze({
  A319: 13.5,
  A320: 11.2,
  A20N: 11.2,
  A321: 9.7,
  A21N: 9.7,
  A333: 10.0,
  A359: 11.0,
  B738: 8.5,
  B38M: 8.5,
  B789: 9.5,
  B77W: 8.0,
  E190: 10.5,
  AT76: 6.0
});

/** Limits for one aircraft type (falls back to the defaults). */
export function fdmLimitsFor(aircraftType = '') {
  const strike = TAIL_STRIKE_DEG[String(aircraftType || '').toUpperCase()];
  if (!strike) return FDM_DEFAULT_LIMITS;
  return Object.freeze({
    ...FDM_DEFAULT_LIMITS,
    tailStrike: { cautionDeg: Number((strike - 2).toFixed(1)), warningDeg: strike }
  });
}

/** Events, their display names and the inspection defect a WARNING raises (if any). */
export const FDM_EVENT_TYPES = Object.freeze({
  HARD_LANDING: { label: 'Hard landing', inspectionCode: '05-51-01' },
  BOUNCED_LANDING: { label: 'Bounced landing', inspectionCode: null },
  TAIL_STRIKE_RISK: { label: 'Tail-strike risk (pitch)', inspectionCode: '05-51-02' },
  UNSTABLE_APPROACH_1000: { label: 'Unstable at 1,000 ft', inspectionCode: null },
  UNSTABLE_APPROACH_500: { label: 'Continued unstable below 500 ft', inspectionCode: null },
  HIGH_SINK_RATE: { label: 'High sink rate below 1,000 ft', inspectionCode: null },
  OVERSPEED: { label: 'Overspeed', inspectionCode: '05-51-03' },
  STALL_WARNING: { label: 'Stall warning', inspectionCode: null },
  EXCESSIVE_BANK: { label: 'Excessive bank angle', inspectionCode: null },
  TAXI_SPEED: { label: 'Excessive taxi speed', inspectionCode: null },
  GO_AROUND: { label: 'Go-around flown', inspectionCode: null }
});

/** Score points (the generic idea of event weighting; not any airline's scoring manual). */
export const FDM_POINTS = Object.freeze({ INFO: 0, CAUTION: 1, WARNING: 3 });
