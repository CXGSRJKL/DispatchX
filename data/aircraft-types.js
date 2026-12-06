/**
 * Generic aircraft type catalog used when generating airline profiles from real-world route data.
 *
 * Figures are typical published/approximate values for a common two-class layout, intended for
 * simulation-grade loadsheets — not for operational use. `iataCodes` are the IATA equipment codes
 * used by OpenFlights route data; `aliases` map close variants onto the nearest catalog type.
 */

const NARROW = { cat: 'M', equip: 'SDE2E3FGHIRWY', transponder: 'LB1', pbn: 'PBN/A1B1C1D1O1S2' };
const WIDE = { cat: 'H', equip: 'SDE2E3FGHIJ1J3J4J5M1RWXY', transponder: 'LB1', pbn: 'PBN/A1B1C1D1L1O1S2' };

export const AIRCRAFT_TYPES = {
  A319: {
    code: 'A319', name: 'Airbus A319', icaoModel: 'A319-112', engine: 'CFM56-5B', ...NARROW,
    iataCodes: ['319'], aliases: ['31N'], cruiseMach: 0.78, baseCI: 25, burnKgPerHr: 2250, climbBiasKg: 380,
    finalReserveKg: 1100, serviceCeilingFt: 39800, rangeNm: 3700,
    variant: { code: '319', label: '319 · Two-class 128 (8J / 120Y)', businessSeats: 8, economySeats: 120, oewKg: 40800, mzfwKg: 62500, mtowKg: 75500, mlwKg: 62500, maxFuelKg: 18700, maxCargoHoldKg: 3200 }
  },
  A320: {
    code: 'A320', name: 'Airbus A320ceo', icaoModel: 'A320-214', engine: 'CFM56-5B', ...NARROW,
    iataCodes: ['320'], aliases: ['32S'], cruiseMach: 0.78, baseCI: 25, burnKgPerHr: 2450, climbBiasKg: 400,
    finalReserveKg: 1150, serviceCeilingFt: 39800, rangeNm: 3300,
    variant: { code: '320', label: '320 · Two-class 162 (12J / 150Y)', businessSeats: 12, economySeats: 150, oewKg: 42600, mzfwKg: 62500, mtowKg: 78000, mlwKg: 66000, maxFuelKg: 18700, maxCargoHoldKg: 3800 }
  },
  A20N: {
    code: 'A20N', name: 'Airbus A320neo', icaoModel: 'A320-251N', engine: 'CFM LEAP-1A26', ...NARROW,
    iataCodes: ['32N'], aliases: [], cruiseMach: 0.78, baseCI: 25, burnKgPerHr: 2150, climbBiasKg: 380,
    finalReserveKg: 1150, serviceCeilingFt: 39800, rangeNm: 3400,
    variant: { code: '32N', label: '32N · Two-class 168 (12J / 156Y)', businessSeats: 12, economySeats: 156, oewKg: 44300, mzfwKg: 64300, mtowKg: 79000, mlwKg: 67400, maxFuelKg: 18900, maxCargoHoldKg: 3900 }
  },
  A321: {
    code: 'A321', name: 'Airbus A321ceo', icaoModel: 'A321-231', engine: 'IAE V2533-A5', ...NARROW,
    iataCodes: ['321'], aliases: [], cruiseMach: 0.78, baseCI: 25, burnKgPerHr: 2750, climbBiasKg: 450,
    finalReserveKg: 1200, serviceCeilingFt: 39800, rangeNm: 3200,
    variant: { code: '321', label: '321 · Two-class 200 (16J / 184Y)', businessSeats: 16, economySeats: 184, oewKg: 48500, mzfwKg: 73800, mtowKg: 89000, mlwKg: 75500, maxFuelKg: 19000, maxCargoHoldKg: 4800 }
  },
  A21N: {
    code: 'A21N', name: 'Airbus A321neo', icaoModel: 'A321-251NX', engine: 'CFM LEAP-1A32', ...NARROW,
    iataCodes: ['32Q'], aliases: [], cruiseMach: 0.78, baseCI: 25, burnKgPerHr: 2350, climbBiasKg: 420,
    finalReserveKg: 1150, serviceCeilingFt: 39800, rangeNm: 3500,
    variant: { code: '32Q', label: '32Q · Two-class 202 (12J / 190Y)', businessSeats: 12, economySeats: 190, oewKg: 48900, mzfwKg: 75600, mtowKg: 93500, mlwKg: 79200, maxFuelKg: 18860, maxCargoHoldKg: 4800 }
  },
  A333: {
    code: 'A333', name: 'Airbus A330-300', icaoModel: 'A330-343', engine: 'RR Trent 772B', ...WIDE,
    iataCodes: ['333'], aliases: ['332', '330'], cruiseMach: 0.82, baseCI: 35, burnKgPerHr: 5800, climbBiasKg: 1400,
    finalReserveKg: 2200, serviceCeilingFt: 41000, rangeNm: 5600,
    variant: { code: '333', label: '333 · Two-class 290 (30J / 260Y)', businessSeats: 30, economySeats: 260, oewKg: 125400, mzfwKg: 175000, mtowKg: 242000, mlwKg: 187000, maxFuelKg: 109185, maxCargoHoldKg: 22000 }
  },
  A359: {
    code: 'A359', name: 'Airbus A350-900', icaoModel: 'A350-941', engine: 'RR Trent XWB-84', ...WIDE,
    iataCodes: ['359'], aliases: ['351', '350'], cruiseMach: 0.85, baseCI: 40, burnKgPerHr: 5700, climbBiasKg: 1500,
    finalReserveKg: 2300, serviceCeilingFt: 43100, rangeNm: 8100,
    variant: { code: '359', label: '359 · Two-class 300 (40J / 260Y)', businessSeats: 40, economySeats: 260, oewKg: 142400, mzfwKg: 195700, mtowKg: 280000, mlwKg: 207000, maxFuelKg: 112000, maxCargoHoldKg: 26000 }
  },
  B738: {
    code: 'B738', name: 'Boeing 737-800', icaoModel: '737-8AS', engine: 'CFM56-7B26', ...NARROW,
    iataCodes: ['738'], aliases: ['73H', '73G', '739', '73W', '73J', '737'], cruiseMach: 0.78, baseCI: 25, burnKgPerHr: 2500, climbBiasKg: 400,
    finalReserveKg: 1150, serviceCeilingFt: 41000, rangeNm: 3000,
    variant: { code: '738', label: '738 · Two-class 162 (12J / 150Y)', businessSeats: 12, economySeats: 150, oewKg: 41400, mzfwKg: 62700, mtowKg: 79000, mlwKg: 66300, maxFuelKg: 20800, maxCargoHoldKg: 4500 }
  },
  B38M: {
    code: 'B38M', name: 'Boeing 737 MAX 8', icaoModel: '737-8', engine: 'CFM LEAP-1B27', ...NARROW,
    iataCodes: ['7M8'], aliases: ['7M9', '38M'], cruiseMach: 0.79, baseCI: 25, burnKgPerHr: 2350, climbBiasKg: 400,
    finalReserveKg: 1150, serviceCeilingFt: 41000, rangeNm: 3500,
    variant: { code: '7M8', label: '7M8 · Two-class 172 (16J / 156Y)', businessSeats: 16, economySeats: 156, oewKg: 45100, mzfwKg: 65900, mtowKg: 82200, mlwKg: 69300, maxFuelKg: 20650, maxCargoHoldKg: 4600 }
  },
  B789: {
    code: 'B789', name: 'Boeing 787-9', icaoModel: '787-9', engine: 'GEnx-1B74', ...WIDE,
    iataCodes: ['789'], aliases: ['788', '78X', '787'], cruiseMach: 0.85, baseCI: 40, burnKgPerHr: 5400, climbBiasKg: 1400,
    finalReserveKg: 2200, serviceCeilingFt: 43100, rangeNm: 7600,
    variant: { code: '789', label: '789 · Two-class 290 (30J / 260Y)', businessSeats: 30, economySeats: 260, oewKg: 128850, mzfwKg: 192800, mtowKg: 254000, mlwKg: 192800, maxFuelKg: 101000, maxCargoHoldKg: 22000 }
  },
  B77W: {
    code: 'B77W', name: 'Boeing 777-300ER', icaoModel: '777-300ER', engine: 'GE90-115B', ...WIDE,
    iataCodes: ['77W'], aliases: ['773', '772', '77L', '77E', '777'], cruiseMach: 0.84, baseCI: 50, burnKgPerHr: 7500, climbBiasKg: 1800,
    finalReserveKg: 2800, serviceCeilingFt: 43100, rangeNm: 7370,
    variant: { code: '77W', label: '77W · Two-class 370 (40J / 330Y)', businessSeats: 40, economySeats: 330, oewKg: 167800, mzfwKg: 237680, mtowKg: 351530, mlwKg: 251290, maxFuelKg: 145538, maxCargoHoldKg: 36000 }
  },
  E190: {
    code: 'E190', name: 'Embraer E190', icaoModel: 'E190-100', engine: 'GE CF34-10E', ...NARROW,
    iataCodes: ['E90'], aliases: ['E95', 'E75', 'E70', 'ER4'], cruiseMach: 0.78, baseCI: 20, burnKgPerHr: 1750, climbBiasKg: 280,
    finalReserveKg: 800, serviceCeilingFt: 41000, rangeNm: 2200,
    variant: { code: 'E90', label: 'E90 · Two-class 100 (10J / 90Y)', businessSeats: 10, economySeats: 90, oewKg: 28000, mzfwKg: 43000, mtowKg: 51800, mlwKg: 44000, maxFuelKg: 12800, maxCargoHoldKg: 2200 }
  },
  AT76: {
    code: 'AT76', name: 'ATR 72-600', icaoModel: 'ATR 72-212A', engine: 'PW127M', cat: 'M', equip: 'SDGRWY', transponder: 'LB1', pbn: 'PBN/A1B1C1D1O1S1',
    iataCodes: ['AT7'], aliases: ['72A', '72B', '72F', 'ATR'], cruiseMach: 0.45, baseCI: 15, burnKgPerHr: 650, climbBiasKg: 90,
    finalReserveKg: 350, serviceCeilingFt: 25000, rangeNm: 800,
    variant: { code: 'AT7', label: 'AT7 · Single-class 70 (70Y)', businessSeats: 0, economySeats: 70, oewKg: 13500, mzfwKg: 20800, mtowKg: 23000, mlwKg: 22350, maxFuelKg: 5000, maxCargoHoldKg: 1000 }
  }
};

const CODE_TO_TYPE = new Map();
for (const type of Object.values(AIRCRAFT_TYPES)) {
  for (const code of [...type.iataCodes, ...type.aliases]) CODE_TO_TYPE.set(code, type.code);
}

/** Catalog type id for an IATA equipment code (or null when unknown). */
export function catalogTypeForEquipment(iataCode) {
  return CODE_TO_TYPE.get(String(iataCode || '').toUpperCase()) || null;
}

export function getAircraftType(typeId) {
  return AIRCRAFT_TYPES[typeId] || null;
}

export function listAircraftTypes() {
  return Object.values(AIRCRAFT_TYPES).map((t) => ({
    code: t.code,
    name: t.name,
    seats: t.variant.businessSeats + t.variant.economySeats,
    rangeNm: t.rangeNm,
    iataCodes: [...t.iataCodes, ...t.aliases]
  }));
}
