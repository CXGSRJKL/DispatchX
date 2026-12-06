/**
 * Seasonality, Regional Event Calendar, and Day-of-Week Pricing/Demand Profiles
 * Models realistic Asia-Pacific airfare and cabin load elasticity around Hong Kong.
 */

// 1-indexed months (0..11 array indices for Jan..Dec)
export const MONTHLY_SEASONALITY = {
  TW:    [1.06, 1.16, 0.96, 1.04, 0.98, 0.94, 1.08, 1.10, 0.92, 1.05, 0.98, 1.14],
  JP_KR: [1.08, 1.14, 1.12, 1.24, 0.96, 0.90, 1.16, 1.19, 0.95, 1.10, 1.17, 1.22],
  SEA:   [1.10, 1.15, 0.97, 1.04, 0.94, 0.95, 1.10, 1.12, 0.91, 0.99, 1.04, 1.24],
  CN:    [1.10, 1.18, 0.96, 1.06, 1.04, 0.93, 1.08, 1.09, 0.95, 1.14, 1.00, 1.06]
};

export const PEAK_EVENTS = [
  {
    id: 'lny',
    name: 'Lunar New Year Peak',
    startMM: 1, startDD: 20,
    endMM: 2, endDD: 16,
    boosts: { TW: 0.24, JP_KR: 0.22, SEA: 0.20, CN: 0.26 }
  },
  {
    id: 'sakura',
    name: 'Japan Sakura & Easter Holiday',
    startMM: 3, startDD: 24,
    endMM: 4, endDD: 18,
    boosts: { TW: 0.08, JP_KR: 0.28, SEA: 0.06, CN: 0.04 }
  },
  {
    id: 'canton_spring',
    name: 'Canton Fair (Spring)',
    startMM: 4, startDD: 15,
    endMM: 5, endDD: 5,
    boosts: { TW: 0.04, JP_KR: 0.02, SEA: 0.06, CN: 0.14 }
  },
  {
    id: 'labour_week',
    name: 'Mainland Labour Day Golden Week',
    startMM: 4, startDD: 30,
    endMM: 5, endDD: 6,
    boosts: { TW: 0.10, JP_KR: 0.14, SEA: 0.12, CN: 0.22 }
  },
  {
    id: 'summer_peak',
    name: 'Summer School Holiday Peak',
    startMM: 7, startDD: 10,
    endMM: 8, endDD: 28,
    boosts: { TW: 0.12, JP_KR: 0.18, SEA: 0.15, CN: 0.12 }
  },
  {
    id: 'national_day',
    name: 'National Day Golden Week',
    startMM: 9, startDD: 29,
    endMM: 10, endDD: 8,
    boosts: { TW: 0.12, JP_KR: 0.16, SEA: 0.14, CN: 0.25 }
  },
  {
    id: 'canton_autumn',
    name: 'Canton Fair (Autumn)',
    startMM: 10, startDD: 15,
    endMM: 11, endDD: 4,
    boosts: { TW: 0.04, JP_KR: 0.02, SEA: 0.06, CN: 0.14 }
  },
  {
    id: 'autumn_foliage',
    name: 'Japan & Korea Autumn Foliage',
    startMM: 11, startDD: 8,
    endMM: 11, endDD: 30,
    boosts: { TW: 0.04, JP_KR: 0.20, SEA: 0.02, CN: 0.02 }
  },
  {
    id: 'christmas_ny',
    name: 'Christmas & New Year Peak',
    startMM: 12, startDD: 15,
    endMM: 1, endDD: 4,
    boosts: { TW: 0.16, JP_KR: 0.24, SEA: 0.24, CN: 0.10 }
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

export function getActiveEventsForDate(dateStr, region) {
  const parts = dateStr.split('-').map(Number);
  const mm = parts[1];
  const dd = parts[2];
  const mmdd = mm * 100 + dd;

  const matched = [];
  for (const evt of PEAK_EVENTS) {
    const start = evt.startMM * 100 + evt.startDD;
    const end = evt.endMM * 100 + evt.endDD;
    const inRange = start <= end
      ? (mmdd >= start && mmdd <= end)
      : (mmdd >= start || mmdd <= end);
    if (inRange) {
      const boost = evt.boosts[region] || 0;
      if (boost > 0) {
        matched.push({ id: evt.id, name: evt.name, boost });
      }
    }
  }
  return matched;
}
