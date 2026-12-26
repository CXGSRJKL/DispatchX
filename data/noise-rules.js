/**
 * Noise abatement rules for the airports DispatchX can check, taken from the official publications
 * named in `source`. Read by engine/noise-monitor.js. Not for real-world flying.
 *
 * `track` is the approximate true direction of a runway. `line` is a point on its centreline, needed
 * only where parallel runways have different rules.
 */

export const NOISE_LIMITS = Object.freeze({
  // Heathrow: AD 2.21 paragraphs 3(1) and 3(7), and note 7.
  gateM: 6500,
  gateFt: 1000,
  gradient: 0.04,
  gradientToFt: 4000,
  // Our own allowance for the climb line, so that a gust is not a missed rule.
  gradientToleranceFt: 50,
  cdaBelowFt: 6800,
  cdaLevelBandFt: 50,
  cdaLevelNm: 2.5,
  // Hong Kong: noise departures reduce power at 800 ft or above. The tolerances are our own.
  nadpFt: 800,
  nadpToleranceFt: 50,
  n1DropPct: 4,
  n1DropMs: 2000,
  // Our own signs of reverse thrust above idle.
  reverseOpenPct: 10,
  reverseN1Pct: 45,
  reverseMs: 2000
});

export const NOISE_AIRPORTS = Object.freeze({
  VHHH: {
    name: 'Hong Kong',
    lat: 22.308,
    lon: 113.9185,
    timeZone: 'Asia/Hong_Kong',
    runways: [{ id: '07', track: 73 }, { id: '25', track: 253 }],
    source: 'AIP Hong Kong, VHHH AD 2.21, 24 Dec 2026',
    departure: [
      'Runway 07: fly noise abatement departure NADP 1 or NADP 2, at any hour. Keep take-off power and take-off flaps until at least 800 ft above the airport.',
      '2300 to 0700 local: runway 07 is preferred up to 5 kt tailwind. Expect a departure via RAMEN.'
    ],
    arrival: ['2300 to 0700 local: runway 07 is preferred up to 5 kt tailwind. On runway 25, expect a continuous descent from 8,000 ft or higher.']
  },
  EGLL: {
    name: 'London Heathrow',
    lat: 51.4775,
    lon: -0.4614,
    timeZone: 'Europe/London',
    runways: [{ id: '09', track: 90 }, { id: '27', track: 270 }],
    source: 'UK AIP, EGLL AD 2.21, 24 Dec 2026',
    departure: [
      'Be at least 1,000 ft above the airport 6.5 km after the start of the take-off roll.',
      'Jets: then climb at 4 % or more until 4,000 ft. Follow the noise preferential route.'
    ],
    arrival: [
      'Use a continuous descent as far as ATC allows: no level part longer than 2.5 NM below 6,800 ft.',
      'Do not descend below 2,500 ft before you are on the localizer. At night (runway 27: 2330 to 0600, runway 09: 2300 to 0700 local) that is 3,000 ft and at least 10 NM out.',
      '2330 to 0600 local: avoid reverse thrust when it is safe to do so.'
    ]
  },
  YSSY: {
    name: 'Sydney',
    lat: -33.9461,
    lon: 151.177,
    timeZone: 'Australia/Sydney',
    // Centreline points and directions follow from flight corridors A and C on NAP pages 7 and 8.
    runways: [
      { id: '16R', track: 168, line: { lat: -33.96585, lon: 151.17947 } },
      { id: '34L', track: 348, line: { lat: -33.96585, lon: 151.17947 } },
      { id: '16L', track: 168, line: { lat: -33.97268, lon: 151.19272 } },
      { id: '34R', track: 348, line: { lat: -33.97268, lon: 151.19272 } },
      { id: '07', track: 75 },
      { id: '25', track: 255 }
    ],
    source: 'Airservices Noise Abatement Procedures for YSSY, 12 Jun 2025, and Sydney Airport Curfew Act 1995',
    departure: [
      'Curfew 2300 to 0600 local: most airline jets may not take off. Runway 16R only, for flights with taxi clearance before 2300 or a permission.',
      '2245 to 2300 daily: runway 16L or 16R only. Saturday and Sunday 0600 to 0700 and 2200 to 2245: 16L or 16R unless ATC names another.'
    ],
    arrival: [
      'Curfew 2300 to 0600 local: most airline jets may not land. Runway 34L only, for flights with a permission.',
      'Saturday and Sunday 0600 to 0700 and 2200 to 2300: runway 34L unless ATC names another.',
      'During the curfew use no more reverse thrust than safety needs.'
    ]
  }
});

/** What each check is called in the report. Only `scored` ones cost a point when missed. */
export const NOISE_CHECKS = Object.freeze({
  NOISE_1000FT: { label: 'Noise: 1,000 ft at 6.5 km', scored: true },
  NOISE_CLIMB: { label: 'Noise: 4 % climb to 4,000 ft', scored: true },
  NOISE_THRUST: { label: 'Noise: take-off power kept to 800 ft', scored: true },
  NOISE_FLAPS: { label: 'Noise: take-off flaps kept to 800 ft', scored: true },
  NOISE_CURFEW_DEP: { label: 'Noise: take-off time and runway', scored: true },
  NOISE_CURFEW_ARR: { label: 'Noise: landing time and runway', scored: true },
  // Depends on ATC, or is a request rather than a limit.
  NOISE_CDA: { label: 'Noise: continuous descent', scored: false },
  NOISE_REVERSE: { label: 'Noise: reverse thrust at night', scored: false }
});
