/**
 * Generic (airline-neutral) seasonality defaults and day-of-week demand profiles.
 *
 * Airline profiles may override `seasonality.monthly`, `seasonality.events` and `seasonality.dow`.
 * Region keys that a profile does not define fall back to the `DEFAULT` entry.
 */

// 1-indexed months (0..11 array indices for Jan..Dec)
export const DEFAULT_MONTHLY = {
  DEFAULT: [1.0, 0.97, 1.0, 1.03, 1.0, 1.05, 1.12, 1.12, 1.0, 1.0, 0.98, 1.1]
};

export const DEFAULT_EVENTS = [
  {
    id: 'year_end',
    name: 'Christmas & New Year Peak',
    startMM: 12, startDD: 18,
    endMM: 1, endDD: 3,
    boosts: { DEFAULT: 0.2 }
  },
  {
    id: 'northern_summer',
    name: 'Northern Summer Holiday Peak',
    startMM: 7, startDD: 1,
    endMM: 8, endDD: 20,
    boosts: { DEFAULT: 0.1 }
  }
];

// Day of week: 0 = Sun, 1 = Mon, ..., 6 = Sat
export const DOW_PROFILES = {
  trunk_business: {
    outbound: {
      Y: [1.02, 1.06, 0.93, 0.96, 1.04, 1.12, 0.96],
      J: [0.88, 1.18, 1.08, 1.10, 1.14, 1.10, 0.78]
    },
    inbound: {
      Y: [1.14, 0.98, 0.92, 0.97, 1.08, 1.12, 0.94],
      J: [0.96, 1.05, 1.08, 1.12, 1.16, 1.14, 0.80]
    }
  },
  regional_mixed: {
    outbound: {
      Y: [0.98, 0.96, 0.90, 0.93, 1.02, 1.15, 1.10],
      J: [0.90, 1.06, 1.00, 1.02, 1.06, 1.08, 0.88]
    },
    inbound: {
      Y: [1.18, 1.06, 0.91, 0.94, 0.98, 1.05, 1.00],
      J: [1.04, 1.05, 0.98, 1.00, 1.04, 1.06, 0.90]
    }
  },
  leisure_resort: {
    outbound: {
      Y: [0.92, 0.90, 0.88, 0.94, 1.08, 1.22, 1.18],
      J: [0.90, 0.88, 0.86, 0.92, 1.06, 1.16, 1.14]
    },
    inbound: {
      Y: [1.24, 1.10, 0.90, 0.92, 0.96, 1.02, 1.04],
      J: [1.18, 1.06, 0.88, 0.90, 0.95, 1.02, 1.00]
    }
  },
  secondary_mainland: {
    outbound: {
      Y: [0.96, 0.97, 0.89, 0.92, 0.98, 1.10, 1.04],
      J: [0.85, 1.04, 0.96, 0.98, 1.02, 1.04, 0.82]
    },
    inbound: {
      Y: [1.12, 1.00, 0.89, 0.92, 0.98, 1.06, 0.98],
      J: [0.94, 1.00, 0.96, 0.98, 1.02, 1.04, 0.84]
    }
  }
};
