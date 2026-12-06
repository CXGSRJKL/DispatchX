/**
 * Cathay Pacific Fleet Registry & Extensible Aircraft Specifications
 *
 * Adding a new fleet pack:
 * 1. Set `active: true` on the target fleet entry below.
 * 2. Create `data/routes-<type>.js` exporting rotations matching `fleet: '<ICAO>'`.
 * 3. Register the route pack in the roster/network loaders.
 */

export const FLEET_REGISTRY = {
  A21N: {
    code: 'A21N',
    name: 'Airbus A321neo',
    icaoModel: 'A321-251NX',
    engine: 'CFM LEAP-1A32',
    active: true,
    unlockRank: 'SO',
    unlockHours: 0,
    simbriefDefaultType: 'A21N',
    cat: 'M',
    equip: 'SDE2E3FGHIJ1RWXY',
    transponder: 'LB1',
    pbn: 'PBN/A1B1C1D1L1O1S2',
    cruiseMach: 0.78,
    baseCI: 25,
    burnKgPerHr: 2350,
    climbBiasKg: 420,
    finalReserveKg: 1150,
    serviceCeilingFt: 39800,
    rangeNm: 3500,
    variants: {
      '32Q': {
        code: '32Q',
        label: '32Q · Regional 202 (12J / 190Y)',
        businessSeats: 12,
        economySeats: 190,
        seats: 202,
        oewKg: 48900,
        mzfwKg: 75600,
        mtowKg: 93500,
        mlwKg: 79200,
        maxFuelKg: 18860,
        maxCargoHoldKg: 4800
      },
      '32P': {
        code: '32P',
        label: '32P · 2026 Cabin 195 (12J / 183Y)',
        businessSeats: 12,
        economySeats: 183,
        seats: 195,
        oewKg: 49150,
        mzfwKg: 75600,
        mtowKg: 93500,
        mlwKg: 79200,
        maxFuelKg: 18860,
        maxCargoHoldKg: 4800
      }
    },
    aircraft: [
      { reg: 'B-HPB', fin: 'HPB', selcal: 'ABCD', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2020, initialHours: 6840 },
      { reg: 'B-HPD', fin: 'HPD', selcal: 'ABEF', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2021, initialHours: 6410 },
      { reg: 'B-HPE', fin: 'HPE', selcal: 'ACEG', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2021, initialHours: 6290 },
      { reg: 'B-HPF', fin: 'HPF', selcal: 'ADFH', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2021, initialHours: 6150 },
      { reg: 'B-HPG', fin: 'HPG', selcal: 'AEGJ', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2021, initialHours: 5980 },
      { reg: 'B-HPH', fin: 'HPH', selcal: 'AFHK', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2022, initialHours: 5520 },
      { reg: 'B-HPI', fin: 'HPI', selcal: 'AGJL', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2022, initialHours: 5340 },
      { reg: 'B-HPJ', fin: 'HPJ', selcal: 'AHKM', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2022, initialHours: 5110 },
      { reg: 'B-HPK', fin: 'HPK', selcal: 'AJLP', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2022, initialHours: 4960 },
      { reg: 'B-HPN', fin: 'HPN', selcal: 'AKMQ', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2023, initialHours: 4480 },
      { reg: 'B-HPO', fin: 'HPO', selcal: 'ALPR', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2023, initialHours: 4210 },
      { reg: 'B-HPP', fin: 'HPP', selcal: 'AMQS', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2023, initialHours: 4030 },
      { reg: 'B-HPQ', fin: 'HPQ', selcal: 'BCEP', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2024, initialHours: 3190 },
      { reg: 'B-HPR', fin: 'HPR', selcal: 'BDFQ', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2024, initialHours: 2940 },
      { reg: 'B-HPS', fin: 'HPS', selcal: 'BEGR', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2024, initialHours: 2780 },
      { reg: 'B-HPT', fin: 'HPT', selcal: 'BFHS', variant: '32Q', homeBase: 'VHHH', deliveredYear: 2025, initialHours: 2140 },
      { reg: 'B-HQD', fin: 'HQD', selcal: 'CDGP', variant: '32P', homeBase: 'VHHH', deliveredYear: 2026, initialHours: 640 },
      { reg: 'B-HQE', fin: 'HQE', selcal: 'CFHR', variant: '32P', homeBase: 'VHHH', deliveredYear: 2026, initialHours: 520 }
    ]
  },

  A333: {
    code: 'A333',
    name: 'Airbus A330-300',
    icaoModel: 'A330-343 / -342',
    engine: 'RR Trent 772B-60',
    active: false,
    unlockRank: 'SFO',
    unlockHours: 85,
    simbriefDefaultType: 'A333',
    cat: 'H',
    cruiseMach: 0.82,
    baseCI: 35,
    rangeNm: 5600,
    variants: {
      '33K': { code: '33K', label: '33K · Long-Haul 262 (39J / 21W / 191Y)', seats: 251, oewKg: 125400, mzfwKg: 175000, mtowKg: 242000, mlwKg: 187000, maxFuelKg: 109185, maxCargoHoldKg: 22000 },
      '33E': { code: '33E', label: '33E · Regional 309 (24J / 293Y)', seats: 317, oewKg: 124100, mzfwKg: 175000, mtowKg: 233000, mlwKg: 187000, maxFuelKg: 109185, maxCargoHoldKg: 20000 }
    },
    aircraft: [],
    note: 'Regional & medium-haul Asia/Australia trunk pack — ready for route integration at Senior First Officer (85h).'
  },

  A359: {
    code: 'A359',
    name: 'Airbus A350-900',
    icaoModel: 'A350-941',
    engine: 'RR Trent XWB-84',
    active: false,
    unlockRank: 'CAPT',
    unlockHours: 150,
    simbriefDefaultType: 'A359',
    cat: 'H',
    cruiseMach: 0.85,
    baseCI: 40,
    rangeNm: 8100,
    variants: {
      '35G': { code: '35G', label: '35G · Long-Haul 280 (38J / 28W / 214Y)', seats: 280, oewKg: 142400, mzfwKg: 195700, mtowKg: 280000, mlwKg: 207000, maxFuelKg: 112000, maxCargoHoldKg: 26000 }
    },
    aircraft: [],
    note: 'Europe, Transpacific & Australasia fleet pack — unlocks at Captain (150h).'
  },

  A35K: {
    code: 'A35K',
    name: 'Airbus A350-1000',
    icaoModel: 'A350-1041',
    engine: 'RR Trent XWB-97',
    active: false,
    unlockRank: 'CAPT',
    unlockHours: 150,
    simbriefDefaultType: 'A35K',
    cat: 'H',
    cruiseMach: 0.85,
    baseCI: 45,
    rangeNm: 8700,
    variants: {
      '351': { code: '351', label: '351 · Ultra-Long-Haul 334 (46J / 32W / 256Y)', seats: 334, oewKg: 155400, mzfwKg: 223000, mtowKg: 319000, mlwKg: 236000, maxFuelKg: 127000, maxCargoHoldKg: 30000 }
    },
    aircraft: [],
    note: 'Flagship A350-1000 ultra-long-haul fleet pack — unlocks at Captain (150h).'
  },

  B77W: {
    code: 'B77W',
    name: 'Boeing 777-300ER',
    icaoModel: '777-367ER',
    engine: 'GE90-115B',
    active: false,
    unlockRank: 'STC',
    unlockHours: 250,
    simbriefDefaultType: 'B77W',
    cat: 'H',
    cruiseMach: 0.84,
    baseCI: 50,
    rangeNm: 7370,
    variants: {
      '77A': { code: '77A', label: '77A · Aria / First 294 (6F / 53J / 34W / 201Y)', seats: 294, oewKg: 168900, mzfwKg: 237680, mtowKg: 351530, mlwKg: 251290, maxFuelKg: 145538, maxCargoHoldKg: 36000 }
    },
    aircraft: [],
    note: 'Flagship LHR / JFK / LAX / SFO trunk widebody pack — unlocks at Senior Training Captain (250h).'
  }
};

export function getActiveFleet() {
  return FLEET_REGISTRY.A21N;
}

export function getAircraftByReg(reg, fleetCode = 'A21N') {
  const fleet = FLEET_REGISTRY[fleetCode] || FLEET_REGISTRY.A21N;
  return fleet.aircraft.find((ac) => ac.reg === reg) || fleet.aircraft[0];
}

export function getVariantSpec(variantCode, fleetCode = 'A21N') {
  const fleet = FLEET_REGISTRY[fleetCode] || FLEET_REGISTRY.A21N;
  return fleet.variants[variantCode] || Object.values(fleet.variants)[0];
}
