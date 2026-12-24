/**
 * Technical defect catalogue used by the maintenance system.
 *
 * Simulation-grade, not an approved MEL: the items, repair intervals and penalties are plausible
 * for a modern jet airliner but do not reproduce any airline's real Minimum Equipment List.
 *
 *  kind        'MEL'   can be deferred (accepted with restrictions) until its repair interval expires
 *              'NO_GO' aircraft is AOG until the defect is rectified
 *  category    MEL repair interval class (A = 1 day, B = 3 days, C = 10 days, D = 120 days in this sim)
 *  weight      relative likelihood of being the defect that occurs
 *  fixMinutes  [min, max] engineering time for one rectification attempt (adds a technical delay)
 *  fixSuccess  chance one attempt rectifies it (rises with each further attempt)
 *  recurrence  chance a "fixed" defect reappears on the next flight
 *  effects     fuelPenaltyPct (of trip fuel), usableFuelPenaltyKg, mlwPenaltyKg, landingDistFactor,
 *              maxFlightLevel, restrictions[] (text shown on the release)
 */

export const DEFECT_CATALOG = [
  {
    code: '78-30-01', ata: '78', system: 'Thrust reverser', title: 'No.1 (left) thrust reverser inoperative',
    kind: 'MEL', category: 'C', weight: 10, jetOnly: true, fixMinutes: [45, 110], fixSuccess: 0.55, recurrence: 0.3,
    effects: { mlwPenaltyKg: 1500, landingDistFactor: 1.15, restrictions: ['No.1 reverser inop: increase landing distance by 15%', 'No dispatch to wet/contaminated runways without performance check'] }
  },
  {
    code: '78-30-02', ata: '78', system: 'Thrust reverser', title: 'No.2 (right) thrust reverser inoperative',
    kind: 'MEL', category: 'C', weight: 10, jetOnly: true, fixMinutes: [45, 110], fixSuccess: 0.55, recurrence: 0.3,
    effects: { mlwPenaltyKg: 1500, landingDistFactor: 1.15, restrictions: ['No.2 reverser inop: increase landing distance by 15%', 'No dispatch to wet/contaminated runways without performance check'] }
  },
  {
    code: '32-42-01', ata: '32', system: 'Brakes', title: 'Autobrake system inoperative',
    kind: 'MEL', category: 'C', weight: 8, fixMinutes: [30, 80], fixSuccess: 0.65, recurrence: 0.2,
    effects: { landingDistFactor: 1.1, restrictions: ['Autobrake inop: manual braking only, landing distance +10%'] }
  },
  {
    code: '32-42-02', ata: '32', system: 'Brakes', title: 'Anti-skid system fault',
    kind: 'NO_GO', category: null, weight: 3, fixMinutes: [90, 200], fixSuccess: 0.5, recurrence: 0.25,
    effects: {}
  },
  {
    code: '49-10-01', ata: '49', system: 'APU', title: 'APU inoperative',
    kind: 'MEL', category: 'C', weight: 9, fixMinutes: [60, 140], fixSuccess: 0.5, recurrence: 0.35,
    effects: { fuelPenaltyPct: 0.02, restrictions: ['APU inop: ground power and air required at every station', 'No APU in-flight start capability'] }
  },
  {
    code: '49-10-02', ata: '49', system: 'APU', title: 'APU fire detection / shutdown fault',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [45, 120], fixSuccess: 0.55, recurrence: 0.2,
    effects: {}
  },
  {
    code: '21-51-01', ata: '21', system: 'Air conditioning', title: 'Air conditioning pack 1 inoperative',
    kind: 'MEL', category: 'C', weight: 8, fixMinutes: [50, 120], fixSuccess: 0.6, recurrence: 0.25,
    effects: { fuelPenaltyPct: 0.04, maxFlightLevel: 310, restrictions: ['Pack 1 inop: maximum FL310', 'Fuel penalty applied'] }
  },
  {
    code: '36-11-01', ata: '36', system: 'Pneumatics', title: 'Engine 2 bleed air system inoperative',
    kind: 'MEL', category: 'C', weight: 6, fixMinutes: [60, 150], fixSuccess: 0.55, recurrence: 0.3,
    effects: { fuelPenaltyPct: 0.03, maxFlightLevel: 310, restrictions: ['Bleed 2 inop: maximum FL310, anti-ice limitations apply'] }
  },
  {
    code: '36-11-02', ata: '36', system: 'Pneumatics', title: 'Bleed air duct leak / overheat',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [60, 180], fixSuccess: 0.5, recurrence: 0.2,
    effects: {}
  },
  {
    code: '34-44-01', ata: '34', system: 'Weather radar', title: 'Weather radar inoperative',
    kind: 'MEL', category: 'C', weight: 7, fixMinutes: [30, 90], fixSuccess: 0.7, recurrence: 0.15,
    effects: { restrictions: ['Weather radar inop: no dispatch into forecast thunderstorm areas', 'Route clear of convective activity'] }
  },
  {
    code: '22-30-01', ata: '22', system: 'Autoflight', title: 'Autoland capability lost (CAT III)',
    kind: 'MEL', category: 'B', weight: 6, fixMinutes: [40, 100], fixSuccess: 0.6, recurrence: 0.25,
    effects: { restrictions: ['Autoland inop: CAT I minima only', 'Check destination and alternate weather against CAT I'] }
  },
  {
    code: '34-12-01', ata: '34', system: 'Air data', title: 'ADIRU 2 inoperative',
    kind: 'MEL', category: 'B', weight: 4, fixMinutes: [45, 110], fixSuccess: 0.6, recurrence: 0.25,
    effects: { fuelPenaltyPct: 0.05, maxFlightLevel: 280, restrictions: ['ADIRU 2 inop: RVSM not available, maximum FL280'] }
  },
  {
    code: '28-22-01', ata: '28', system: 'Fuel', title: 'Centre tank fuel pump inoperative',
    kind: 'MEL', category: 'B', weight: 5, fixMinutes: [40, 100], fixSuccess: 0.65, recurrence: 0.2,
    effects: { usableFuelPenaltyKg: 2500, restrictions: ['Centre tank pump inop: 2,500 kg of fuel unusable'] }
  },
  {
    code: '28-11-01', ata: '28', system: 'Fuel', title: 'Fuel leak at wing/engine pylon',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [60, 180], fixSuccess: 0.45, recurrence: 0.25,
    effects: {}
  },
  {
    code: '32-46-01', ata: '32', system: 'Brakes', title: 'Brake temperature indication inoperative',
    kind: 'MEL', category: 'B', weight: 5, fixMinutes: [20, 60], fixSuccess: 0.75, recurrence: 0.15,
    effects: { restrictions: ['Brake temp indication inop: observe brake cooling time before departure'] }
  },
  {
    code: '23-51-01', ata: '23', system: 'Communications', title: 'HF radio inoperative',
    kind: 'MEL', category: 'C', weight: 4, fixMinutes: [20, 60], fixSuccess: 0.75, recurrence: 0.1,
    effects: { restrictions: ['HF inop: not for oceanic or remote area operation'] }
  },
  {
    code: '44-21-01', ata: '44', system: 'Cabin', title: 'In-flight entertainment system inoperative',
    kind: 'MEL', category: 'D', weight: 8, fixMinutes: [15, 45], fixSuccess: 0.8, recurrence: 0.15,
    effects: { restrictions: ['IFE inop: cabin announcement required, no operational limitation'] }
  },
  {
    code: '38-31-01', ata: '38', system: 'Water/waste', title: 'Forward lavatory inoperative',
    kind: 'MEL', category: 'D', weight: 6, fixMinutes: [15, 40], fixSuccess: 0.85, recurrence: 0.1,
    effects: { restrictions: ['Forward lavatory inop: placard and cabin crew brief'] }
  },
  {
    code: '30-31-01', ata: '30', system: 'Ice protection', title: 'Pitot probe heat failure',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [60, 150], fixSuccess: 0.6, recurrence: 0.2,
    effects: {}
  },
  {
    code: '29-11-01', ata: '29', system: 'Hydraulics', title: 'Green hydraulic system leak',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [90, 220], fixSuccess: 0.5, recurrence: 0.3,
    effects: {}
  },
  {
    code: '27-51-01', ata: '27', system: 'Flight controls', title: 'Slat/flap control computer fault',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [80, 180], fixSuccess: 0.5, recurrence: 0.3,
    effects: {}
  },
  {
    code: '26-16-01', ata: '26', system: 'Fire protection', title: 'Cargo smoke detector fault',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [40, 100], fixSuccess: 0.7, recurrence: 0.15,
    effects: {}
  },
  {
    code: '52-11-01', ata: '52', system: 'Structure', title: 'Bird strike / radome or fan blade damage',
    kind: 'NO_GO', category: null, weight: 2, fixMinutes: [60, 180], fixSuccess: 0.5, recurrence: 0.15,
    effects: {}
  },
  // Flight-data inspections: weight 0, so they are never rolled at random. Raised only when the
  // flight-data monitor records a valid WARNING (engine/flight-data-events.js).
  {
    code: '05-51-01', ata: '05', system: 'Conditional inspection', title: 'Hard landing inspection required',
    kind: 'NO_GO', category: null, weight: 0, inspection: true, fixMinutes: [20, 35], findingsChance: 0.1, repairMinutes: [90, 180], fixSuccess: 0.85, recurrence: 0,
    effects: {}
  },
  {
    code: '05-51-02', ata: '05', system: 'Conditional inspection', title: 'Tail strike inspection required',
    kind: 'NO_GO', category: null, weight: 0, inspection: true, fixMinutes: [20, 35], findingsChance: 0.1, repairMinutes: [90, 180], fixSuccess: 0.85, recurrence: 0,
    effects: {}
  },
  {
    code: '05-51-03', ata: '05', system: 'Conditional inspection', title: 'Overspeed inspection required',
    kind: 'NO_GO', category: null, weight: 0, inspection: true, fixMinutes: [20, 35], findingsChance: 0.1, repairMinutes: [90, 180], fixSuccess: 0.9, recurrence: 0,
    effects: {}
  }
];

export function getDefectDefinition(code) {
  return DEFECT_CATALOG.find((d) => d.code === code) || null;
}
