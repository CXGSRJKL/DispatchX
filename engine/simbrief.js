/**
 * SimBrief Dispatch Redirect URL Builder & MCDU / EFB Scratchpad Formatter
 */

const KG_TO_KLBS = 2.20462262 / 1000;

function toKlbs(kg) {
  return Number((kg * KG_TO_KLBS).toFixed(3));
}

/**
 * Build a pre-filled SimBrief custom dispatch redirect URL.
 * All weights inside `acdata` MUST be in thousands of pounds (klbs),
 * and `cargo` is sent in metric tonnes when `units=KGS`.
 */
export function buildSimBriefUrl(release, settings = {}) {
  const fleet = release.fleetSpec;
  const params = new URLSearchParams();

  params.set('airline', release.simbriefAirline);
  params.set('fltnum', String(release.fltNumDigits));
  params.set('callsign', release.callsign);
  params.set('orig', release.origIcao);
  params.set('dest', release.destIcao);
  params.set('altn', release.altnIcao);
  params.set('date', release.simbriefDate);
  params.set('deph', release.utcHour);
  params.set('depm', release.utcMin);
  params.set('steh', String(release.steh));
  params.set('stem', String(release.stem));
  params.set('reg', release.aircraft.reg);
  params.set('fin', release.aircraft.fin);
  params.set('selcal', release.aircraft.selcal);
  params.set('pax', String(release.demand.totalPax));

  // Metric tonnes for units=KGS (e.g. 2400 kg -> 2.40)
  const cargoTonnes = (release.weights.freightKg / 1000).toFixed(2);
  params.set('cargo', cargoTonnes);

  params.set('fl', String(release.cruise.fl * 100));
  params.set('cruise', 'CI');
  params.set('civalue', String(release.costIndex));
  params.set('units', 'KGS');
  params.set('planformat', 'LIDO');
  params.set('contpct', '0.05');
  params.set('resvrule', '30');
  params.set('taxiout', String(release.taxiOutMin));
  params.set('taxiin', String(release.taxiInMin));
  params.set('navlog', '1');
  params.set('tlr', '1');
  params.set('find_sidstar', 'R');
  params.set('maps', 'detail');

  // SimBrief documents no tankering input, so tankering travels in Extra fuel to keep block fuel right.
  const tankerFuelKg = Number(release.fuel.tankerFuelKg) || 0;
  const addedFuelKg = (Number(release.fuel.extraFuelKg) || 0) + tankerFuelKg;
  if (addedFuelKg > 0) {
    params.set('addedfuel', (addedFuelKg / 1000).toFixed(2));
    params.set('addedfuel_units', 'wgt');
  }

  if (settings.pilotName || release.pilotProfile?.name) {
    params.set('cpt', (settings.pilotName || release.pilotProfile.name).toUpperCase());
  }
  if (settings.simbriefPilotId) {
    params.set('pid', String(settings.simbriefPilotId).trim());
  }

  const remarks = [
    `${release.airlineName.toUpperCase()} DISPATCH ${release.releaseId}`,
    `CFG ${release.variant.code} (${release.demand.paxJ}J/${release.demand.paxY}Y LF ${release.demand.loadFactorPct}%)`,
    `DEMAND ${release.demand.demandTier} (EST Y ${release.currencyCode}${release.demand.estEconomyFare})`,
    `FREIGHT ${release.weights.freightKg}KG (${release.demand.cargoCommodity})`,
    ...(tankerFuelKg > 0 ? [`EXTRA FUEL INCLUDES TANKERING ${tankerFuelKg}KG`] : []),
    ...(release.maintenance?.deferred?.length ? [`MEL ${release.maintenance.deferred.map((d) => d.title.toUpperCase()).join('; ')}`] : [])
  ].join(' | ');
  params.set('manualrmk', remarks);

  const customAirframeId = (settings.customSimbriefAirframeId || '').trim();
  if (customAirframeId) {
    params.set('type', customAirframeId);
  } else {
    params.set('type', fleet.simbriefDefaultType);
    // All 3 of cat, equip, transponder must be present or SimBrief ignores them.
    // All weights in acdata (except paxwgt/bagwgt) MUST be in thousands of pounds.
    const acdata = {
      cat: fleet.cat,
      equip: fleet.equip,
      transponder: fleet.transponder,
      pbn: fleet.pbn,
      extrarmk: `OPR/${release.operatorName} REG/${release.aircraft.reg.replace('-', '')} SEL/${release.aircraft.selcal}`,
      maxpax: String(release.variant.seats),
      oew: toKlbs(release.variant.oewKg),
      mzfw: toKlbs(release.variant.mzfwKg),
      mtow: toKlbs(release.variant.mtowKg),
      mlw: toKlbs(release.variant.mlwKg),
      maxfuel: toKlbs(release.variant.maxFuelKg),
      per: 'C',
      paxwgt: 185,
      bagwgt: Math.round(release.demand.avgBagKg * 2.20462)
    };
    params.set('acdata', JSON.stringify(acdata));
  }

  return `https://dispatch.simbrief.com/options/custom?${params.toString()}`;
}

/**
 * Format a clean copyable MCDU / EFB Dispatch Briefing block.
 */
export function formatMcduBriefing(release) {
  const w = release.weights;
  const f = release.fuel;
  return [
    `${release.airlineName.toUpperCase()} FLIGHT DISPATCH RELEASE // ${release.releaseId}`,
    `FLT: ${release.flightNumber} (${release.callsign})   DATE: ${release.simbriefDate}`,
    `ROUTE: ${release.origIcao}/${release.orig} (GATE ${release.origGate}${release.origGateReal === false ? ' EST' : ''}) -> ${release.destIcao}/${release.dest} (GATE ${release.destGate}${release.destGateReal === false ? ' EST' : ''})   ALTN: ${release.altnIcao}`,
    `SCHED: STD ${release.stdUtc}Z (${release.stdLocal}L)  STA ${release.staUtc}Z (${release.staLocal}L)  BLK ${Math.floor(release.blockMin / 60)}:${String(release.blockMin % 60).padStart(2, '0')}`,
    `ACFT: ${release.aircraft.reg} (${release.fleetCode}-${release.variant.code})  FIN: ${release.aircraft.fin}  SEL: ${release.aircraft.selcal}`,
    `INIT: CRZ ${release.cruise.display}  CI ${release.costIndex}  DIST ${release.distanceNm} NM`,
    `LOAD: ${release.demand.paxJ}J + ${release.demand.paxY}Y = ${release.demand.totalPax}/${release.variant.seats} (${release.demand.loadFactorPct}%)  BAGS ${release.demand.checkedBagsCount} (${w.baggageKg} KG)  FREIGHT ${w.freightKg} KG`,
    `MASS: OEW ${w.oewKg}  ZFW ${w.zfwKg}/${w.mzfwKg} (${w.zfwMacPct}% MAC / ${w.stabTrim})  TOW ${w.towKg}/${w.mtowKg}  LW ${w.lwKg}/${w.mlwKg}`,
    `FUEL: TRIP ${f.tripFuelKg}  CONT ${f.contingencyFuelKg}  ALTN ${f.alternateFuelKg}  FINRES ${f.finalReserveKg}  EXTRA ${f.extraFuelKg}  TAXI ${f.taxiFuelKg}  BLOCK ${f.blockFuelKg} KG`,
    ...(release.maintenance?.deferred?.length
      ? [`MEL: ${release.maintenance.deferred.map((d) => `${d.title} (CAT ${d.category}, DUE ${d.dueDate})`).join('; ')}`, ...release.maintenance.restrictions.map((r) => `MEL RESTRICTION: ${r}`)]
      : [])
  ].join('\n');
}
