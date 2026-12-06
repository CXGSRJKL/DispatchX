/**
 * Cathay Pacific CrewLink Roster & Preferential Bidding (PBS) Engine
 * Generates realistic multi-day crew pairings (Turns, Double Turns, Overnight Layovers, RDOs)
 * enforcing HKCAD CAD 371 Flight Duty Period (FDP) limits and aircraft tail continuity.
 */

import { AIRPORTS } from '../data/airports.js';
import { FLEET_REGISTRY } from '../data/fleets.js';
import { A321NEO_ROTATIONS } from '../data/routes-a321neo.js';
import { seededFloat } from './demand-model.js';

function addDays(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function getIsoDow(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 ? 7 : dow; // 1=Mon..7=Sun
}

function hhmmToMin(hhmm) {
  const [hh, mm] = hhmm.split(':').map(Number);
  return hh * 60 + mm;
}

function minToHHMM(totalMin) {
  const wrapped = ((totalMin % 1440) + 1440) % 1440;
  const hh = Math.floor(wrapped / 60);
  const mm = wrapped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * HKCAD CAD 371 Acclimatized Max FDP lookup (conservative table).
 */
export function getMaxFdpMinutes(signOnMin, sectorCount) {
  const norm = ((signOnMin % 1440) + 1440) % 1440;
  const isPrimeDay = norm >= 360 && norm < 840; // 06:00 - 13:59
  const isAfternoon = norm >= 840 && norm < 1320; // 14:00 - 21:59

  if (sectorCount <= 2) {
    if (isPrimeDay) return 780; // 13:00
    if (isAfternoon) return 720; // 12:00
    return 660; // 11:00
  }
  if (sectorCount <= 4) {
    if (isPrimeDay) return 690; // 11:30
    if (isAfternoon) return 630; // 10:30
    return 585; // 09:45
  }
  return 540; // 09:00
}

function matchesTimeOfDay(depHkgLocal, pref) {
  if (!pref || pref === 'any') return true;
  const mins = hhmmToMin(depHkgLocal);
  if (pref === 'morning') return mins >= 360 && mins < 720;
  if (pref === 'afternoon') return mins >= 720 && mins < 1020;
  if (pref === 'evening') return mins >= 1020;
  return true;
}

function matchesLengthPref(blockMin, pref) {
  if (!pref || pref === 'any') return true;
  if (pref === 'short') return blockMin <= 120;
  if (pref === 'medium') return blockMin > 120 && blockMin <= 190;
  if (pref === 'long') return blockMin > 190;
  return true;
}

function pickTailForRotation(rotation, usedRegsToday, allAircraft, seedStr) {
  const prefer32P = Boolean(rotation.prefer32P);
  const candidates32P = allAircraft.filter((ac) => ac.variant === '32P' && !usedRegsToday.has(ac.reg));
  const candidatesAny = allAircraft.filter((ac) => !usedRegsToday.has(ac.reg));
  const pool = prefer32P && candidates32P.length > 0 && seededFloat(seedStr) < 0.72
    ? candidates32P
    : (candidatesAny.length > 0 ? candidatesAny : allAircraft);
  const idx = Math.floor(seededFloat(`${seedStr}|tail`) * pool.length);
  return pool[idx];
}

function extractLiveMeta(rotation) {
  return {
    scheduleSource: rotation.scheduleSource || 'VERIFIED_NW26',
    observedDateStr: rotation.observedDateStr || null,
    liveGate: rotation.outGate || null,
    liveStand: rotation.inStand || null,
    liveStatus: rotation.liveStatus || null,
    inLiveStatus: rotation.inLiveStatus || null,
    aircraftIcao: rotation.aircraftIcao || 'A21N'
  };
}

function buildTurnLegs(rotation, dateStr, aircraft) {
  const destAirport = AIRPORTS[rotation.dest];
  const tzDiffMin = (destAirport.utcOffset - 8) * 60;
  const liveMeta = extractLiveMeta(rotation);

  const outDepHkgMin = hhmmToMin(rotation.depHkgLocal);
  const outArrHkgAbs = outDepHkgMin + rotation.outBlockMin;
  const outArrDestAbs = outArrHkgAbs + tzDiffMin;
  const outArrDayDelta = Math.floor(outArrDestAbs / 1440);

  const inDepDestAbs = outArrDestAbs + rotation.turnMin;
  const inDepDayDelta = Math.floor(inDepDestAbs / 1440);
  const inArrHkgAbs = outArrHkgAbs + rotation.turnMin + rotation.inBlockMin;
  const inArrDayDelta = Math.floor(inArrHkgAbs / 1440);

  const leg1 = {
    legId: `${dateStr}-CX${rotation.outFlt}`,
    rotationId: rotation.id,
    fltNumDigits: rotation.outFlt,
    flightNumber: `CX${rotation.outFlt}`,
    orig: 'HKG',
    dest: rotation.dest,
    direction: 'outbound',
    dateStr,
    arrDateStr: addDays(dateStr, outArrDayDelta),
    stdLocal: minToHHMM(outDepHkgMin),
    staLocal: minToHHMM(outArrDestAbs),
    blockMin: rotation.outBlockMin,
    aircraftReg: aircraft.reg,
    aircraftVariant: aircraft.variant,
    hkgStartMin: outDepHkgMin,
    hkgEndMin: outArrHkgAbs,
    depGate: liveMeta.liveGate || undefined,
    ...liveMeta,
    status: 'SCHEDULED'
  };

  const leg2 = {
    legId: `${addDays(dateStr, inDepDayDelta)}-CX${rotation.inFlt}`,
    rotationId: rotation.id,
    fltNumDigits: rotation.inFlt,
    flightNumber: `CX${rotation.inFlt}`,
    orig: rotation.dest,
    dest: 'HKG',
    direction: 'inbound',
    dateStr: addDays(dateStr, inDepDayDelta),
    arrDateStr: addDays(dateStr, inArrDayDelta),
    stdLocal: minToHHMM(inDepDestAbs),
    staLocal: minToHHMM(inArrHkgAbs),
    blockMin: rotation.inBlockMin,
    aircraftReg: aircraft.reg,
    aircraftVariant: aircraft.variant,
    hkgStartMin: outArrHkgAbs + rotation.turnMin,
    hkgEndMin: inArrHkgAbs,
    ...liveMeta,
    liveStatus: liveMeta.inLiveStatus || null,
    status: 'SCHEDULED'
  };

  return [leg1, leg2];
}

function buildLayoverLegs(rotation, dateStr, outAircraft, inAircraft) {
  const destAirport = AIRPORTS[rotation.dest];
  const tzDiffMin = (destAirport.utcOffset - 8) * 60;
  const liveMeta = extractLiveMeta(rotation);

  const outDepHkgMin = hhmmToMin(rotation.depHkgLocal);
  const outArrHkgAbs = outDepHkgMin + rotation.outBlockMin;
  const outArrDestAbs = outArrHkgAbs + tzDiffMin;
  const outArrDayDelta = Math.floor(outArrDestAbs / 1440);

  const day2Date = addDays(dateStr, 1);
  const inDepLocalStr = rotation.layoverDepLocal || '09:30';
  const inDepDestMin = hhmmToMin(inDepLocalStr);
  const inArrHkgAbs = inDepDestMin - tzDiffMin + rotation.inBlockMin;
  const inArrDayDelta = Math.floor(inArrHkgAbs / 1440);

  // Layover rest duration between Day 1 arrival (dest local) and Day 2 departure (dest local)
  const day1DestMin = outArrDestAbs - outArrDayDelta * 1440;
  const restHoursNum = Number((((24 - outArrDayDelta * 24) * 60 + inDepDestMin - day1DestMin) / 60).toFixed(1));

  const leg1 = {
    legId: `${dateStr}-CX${rotation.outFlt}`,
    rotationId: rotation.id,
    fltNumDigits: rotation.outFlt,
    flightNumber: `CX${rotation.outFlt}`,
    orig: 'HKG',
    dest: rotation.dest,
    direction: 'outbound',
    dateStr,
    arrDateStr: addDays(dateStr, outArrDayDelta),
    stdLocal: minToHHMM(outDepHkgMin),
    staLocal: minToHHMM(outArrDestAbs),
    blockMin: rotation.outBlockMin,
    aircraftReg: outAircraft.reg,
    aircraftVariant: outAircraft.variant,
    hkgStartMin: outDepHkgMin,
    hkgEndMin: outArrHkgAbs,
    depGate: liveMeta.liveGate || undefined,
    ...liveMeta,
    status: 'SCHEDULED'
  };

  const leg2 = {
    legId: `${day2Date}-CX${rotation.inFlt}`,
    rotationId: rotation.id,
    fltNumDigits: rotation.inFlt,
    flightNumber: `CX${rotation.inFlt}`,
    orig: rotation.dest,
    dest: 'HKG',
    direction: 'inbound',
    dateStr: day2Date,
    arrDateStr: addDays(day2Date, inArrDayDelta),
    stdLocal: inDepLocalStr,
    staLocal: minToHHMM(inArrHkgAbs),
    blockMin: rotation.inBlockMin,
    aircraftReg: inAircraft.reg,
    aircraftVariant: inAircraft.variant,
    hkgStartMin: inDepDestMin - tzDiffMin,
    hkgEndMin: inArrHkgAbs,
    ...liveMeta,
    liveStatus: liveMeta.inLiveStatus || null,
    status: 'SCHEDULED'
  };

  return { leg1, leg2, restHoursNum };
}

function buildPairingSummary({ id, type, startDate, endDate, days, legs, bidMatched, bidReason, hotelInfo, scheduleSource }) {
  const totalBlockMin = legs.reduce((s, l) => s + l.blockMin, 0);
  const fdpLegal = days.every((d) => d.ftlLegal);
  return {
    id,
    type, // 'TURN-2' | 'DOUBLE-4' | 'LAYOVER-2D' | 'RDO'
    startDate,
    endDate,
    days,
    legs,
    totalBlockMin,
    sectorCount: legs.length,
    ftlLegal: fdpLegal,
    bidMatched,
    bidReason,
    scheduleSource: scheduleSource || legs[0]?.scheduleSource || 'VERIFIED_NW26',
    hotelInfo: hotelInfo || null
  };
}

function scoreRotationForBids(rotation, bids, recentDests) {
  const airport = AIRPORTS[rotation.dest];
  let score = 10;
  const reasons = [];

  if (bids.pinnedDestinations && bids.pinnedDestinations.includes(rotation.dest)) {
    score += 48;
    reasons.push(`Pinned dest ${rotation.dest}`);
  }
  if (bids.regions && bids.regions.length > 0) {
    if (bids.regions.includes(airport.region)) {
      score += 24;
      reasons.push(`Region ${airport.region}`);
    } else {
      score -= 10;
    }
  }
  if (matchesTimeOfDay(rotation.depHkgLocal, bids.timeOfDay)) {
    score += 10;
  } else {
    score -= 6;
  }
  if (matchesLengthPref(rotation.outBlockMin, bids.lengthPref)) {
    score += 12;
  } else {
    score -= 8;
  }
  if (recentDests.has(rotation.dest)) {
    score -= 14; // Prefer network variety across the week
  }

  return { score, reasons };
}

/**
 * Generate a multi-day Cathay Pacific A321neo Crew Roster with PBS bidding & CAD 371 FTL legality.
 */
export function generateCrewRoster({
  startDateStr,
  lengthDays = 7,
  bids = {},
  fleetState = null,
  seed = 1,
  liveScheduleByDate = null
}) {
  const allAircraft = fleetState && fleetState.length > 0
    ? fleetState
    : FLEET_REGISTRY.A21N.aircraft;

  const normalizedBids = {
    regions: Array.isArray(bids.regions) ? bids.regions : ['TW', 'JP_KR', 'SEA', 'CN'],
    pinnedDestinations: Array.isArray(bids.pinnedDestinations) ? bids.pinnedDestinations.slice(0, 3) : [],
    dutyStyle: bids.dutyStyle || 'balanced', // balanced | turns_only | layovers_preferred | high_sector
    lengthPref: bids.lengthPref || 'any',
    timeOfDay: bids.timeOfDay || 'any'
  };

  const pairings = [];
  const recentDests = new Set();
  let dayIdx = 0;
  let consecutiveWorkDays = 0;
  let bidHits = 0;
  let workingPairings = 0;
  let liveDays = 0;
  let rollingDays = 0;
  let staticDays = 0;
  let hasAirlabs = false;

  while (dayIdx < lengthDays) {
    const dateStr = addDays(startDateStr, dayIdx);
    const isoDow = getIsoDow(dateStr);
    const daysRemaining = lengthDays - dayIdx;

    // Insert mandatory RDO after 3 consecutive flying days (or after a heavy 2-day layover sequence)
    const needMandatoryRest = consecutiveWorkDays >= 3;
    const prevWasLayover = pairings.length > 0 && pairings[pairings.length - 1].type === 'LAYOVER-2D';
    const wantBreather = prevWasLayover && consecutiveWorkDays >= 2 && seededFloat(`rest|${dateStr}|${seed}`) < 0.7;

    if (needMandatoryRest || wantBreather) {
      pairings.push(buildPairingSummary({
        id: `RDO-${dateStr}`,
        type: 'RDO',
        startDate: dateStr,
        endDate: dateStr,
        days: [{
          dateStr,
          label: 'Rest Day Off (HKG)',
          signOnLocal: '--:--',
          offDutyLocal: '--:--',
          fdpMinutes: 0,
          maxFdpMinutes: 780,
          blockMinutes: 0,
          ftlLegal: true
        }],
        legs: [],
        bidMatched: true,
        bidReason: 'CAD 371 Crew Rest Day Off',
        scheduleSource: 'VERIFIED_NW26'
      }));
      consecutiveWorkDays = 0;
      dayIdx += 1;
      continue;
    }

    // Decide pairing pattern for this block
    const canLayover = daysRemaining >= 2 && normalizedBids.dutyStyle !== 'turns_only';
    const wantLayover = canLayover && (
      normalizedBids.dutyStyle === 'layovers_preferred'
        ? seededFloat(`pat|${dateStr}|${seed}`) < 0.78
        : normalizedBids.dutyStyle === 'balanced'
          ? seededFloat(`pat|${dateStr}|${seed}`) < 0.38
          : false
    );

    const wantDoubleTurn = !wantLayover && (
      normalizedBids.dutyStyle === 'high_sector'
        ? seededFloat(`dbl|${dateStr}|${seed}`) < 0.85
        : normalizedBids.dutyStyle !== 'layovers_preferred' && seededFloat(`dbl|${dateStr}|${seed}`) < 0.25
    );

    const liveDay = liveScheduleByDate && Array.isArray(liveScheduleByDate[dateStr])
      ? liveScheduleByDate[dateStr].filter((r) => r && !r.isCancelled && AIRPORTS[r.dest])
      : [];

    const dayRotations = liveDay.length > 0
      ? liveDay
      : A321NEO_ROTATIONS.filter((r) => r.daysOfWeek.includes(isoDow));

    const daySource = liveDay.length > 0
      ? (liveDay[0].scheduleSource || 'HKIA_LIVE')
      : 'VERIFIED_NW26';

    const recordDaySource = (src) => {
      if (src === 'AIRLABS_LIVE') {
        liveDays += 1;
        hasAirlabs = true;
      } else if (src === 'HKIA_LIVE') {
        liveDays += 1;
      } else if (src === 'HKIA_ROLLING_DOW') {
        rollingDays += 1;
      } else {
        staticDays += 1;
      }
    };

    const usedRegsToday = new Set();

    if (wantLayover) {
      const layoverPool = dayRotations
        .filter((r) => r.patternType === 'layover' || r.patternType === 'either')
        .map((r) => {
          const { score, reasons } = scoreRotationForBids(r, normalizedBids, recentDests);
          const jitter = seededFloat(`jit|${dateStr}|${r.id}|${seed}`) * 12;
          return { r, score: score + jitter, reasons };
        })
        .sort((a, b) => b.score - a.score);

      const chosen = layoverPool[0];
      if (chosen) {
        const r = chosen.r;
        const outAc = pickTailForRotation(r, usedRegsToday, allAircraft, `ac1|${dateStr}|${r.id}|${seed}`);
        usedRegsToday.add(outAc.reg);
        const inAc = pickTailForRotation(r, usedRegsToday, allAircraft, `ac2|${addDays(dateStr, 1)}|${r.id}|${seed}`);

        const { leg1, leg2, restHoursNum } = buildLayoverLegs(r, dateStr, outAc, inAc);
        const destAirport = AIRPORTS[r.dest];

        const d1SignOn = leg1.hkgStartMin - 45;
        const d1Fdp = leg1.hkgEndMin - d1SignOn;
        const d1Max = getMaxFdpMinutes(d1SignOn, 1);

        const d2SignOn = leg2.hkgStartMin - 45;
        const d2Fdp = leg2.hkgEndMin - d2SignOn;
        const d2Max = getMaxFdpMinutes(d2SignOn, 1);

        const day2Str = addDays(dateStr, 1);
        const bidMatched = chosen.reasons.length > 0;
        if (bidMatched) bidHits += 1;
        workingPairings += 1;
        recordDaySource(daySource);
        recentDests.add(r.dest);

        pairings.push(buildPairingSummary({
          id: `CX-${r.outFlt}/${r.inFlt}-${dateStr}`,
          type: 'LAYOVER-2D',
          startDate: dateStr,
          endDate: day2Str,
          days: [
            {
              dateStr,
              label: `Day 1 · HKG → ${r.dest}`,
              signOnLocal: minToHHMM(d1SignOn),
              offDutyLocal: minToHHMM(hhmmToMin(leg1.staLocal) + 30),
              fdpMinutes: d1Fdp,
              maxFdpMinutes: d1Max,
              blockMinutes: leg1.blockMin,
              ftlLegal: d1Fdp <= d1Max
            },
            {
              dateStr: day2Str,
              label: `Day 2 · ${r.dest} → HKG`,
              signOnLocal: minToHHMM(hhmmToMin(leg2.stdLocal) - 45),
              offDutyLocal: minToHHMM(leg2.hkgEndMin + 30),
              fdpMinutes: d2Fdp,
              maxFdpMinutes: d2Max,
              blockMinutes: leg2.blockMin,
              ftlLegal: d2Fdp <= d2Max
            }
          ],
          legs: [leg1, leg2],
          bidMatched,
          bidReason: chosen.reasons.join(' · ') || `${destAirport.city} Overnight Pairing`,
          scheduleSource: r.scheduleSource || daySource,
          hotelInfo: {
            airport: r.dest,
            city: destAirport.city,
            hotelArea: destAirport.hotelArea,
            restHours: restHoursNum
          }
        }));
        consecutiveWorkDays += 2;
        dayIdx += 2;
        continue;
      }
    }

    if (wantDoubleTurn) {
      // Find two short-haul morning + afternoon turns that satisfy CAD 371 4-sector FDP <= maxFdpMinutes
      const shortMorning = dayRotations
        .filter((r) => r.outBlockMin <= 135 && hhmmToMin(r.depHkgLocal) <= 640 && r.patternType !== 'layover')
        .map((r) => ({
          r,
          ...scoreRotationForBids(r, normalizedBids, recentDests),
          jitter: seededFloat(`d1|${dateStr}|${r.id}|${seed}`) * 10
        }))
        .sort((a, b) => (b.score + b.jitter) - (a.score + a.jitter));

      let paired = null;
      for (const first of shortMorning.slice(0, 5)) {
        const legs1 = buildTurnLegs(first.r, dateStr, allAircraft[0]);
        const endTurn1Hkg = legs1[1].hkgEndMin;
        const signOnMin = legs1[0].hkgStartMin - 45;
        const max4Fdp = getMaxFdpMinutes(signOnMin, 4);

        // Pick a second short-haul rotation shifted into afternoon wave if needed
        const secondCandidates = dayRotations
          .filter((r2) => r2.id !== first.r.id && r2.dest !== first.r.dest && r2.outBlockMin <= 130 && r2.patternType !== 'layover')
          .map((r2) => {
            const minDep2 = endTurn1Hkg + 75; // 75 min HKG crew aircraft swap / turnaround buffer
            const scheduledDep2 = hhmmToMin(r2.depHkgLocal);
            const actualDep2 = Math.max(minDep2, scheduledDep2);
            const totalFdp = (actualDep2 + r2.outBlockMin + r2.turnMin + r2.inBlockMin) - signOnMin;
            return {
              r2,
              actualDep2,
              totalFdp,
              ...scoreRotationForBids(r2, normalizedBids, recentDests)
            };
          })
          .filter((c) => c.totalFdp <= max4Fdp && c.actualDep2 <= 1050)
          .sort((a, b) => b.score - a.score);

        if (secondCandidates.length > 0) {
          paired = { first, second: secondCandidates[0], signOnMin, max4Fdp };
          break;
        }
      }

      if (paired) {
        const { first, second, signOnMin, max4Fdp } = paired;
        const ac1 = pickTailForRotation(first.r, usedRegsToday, allAircraft, `da1|${dateStr}|${first.r.id}|${seed}`);
        usedRegsToday.add(ac1.reg);
        const ac2 = pickTailForRotation(second.r2, usedRegsToday, allAircraft, `da2|${dateStr}|${second.r2.id}|${seed}`);

        const legs1 = buildTurnLegs(first.r, dateStr, ac1);
        const shiftedRot2 = { ...second.r2, depHkgLocal: minToHHMM(second.actualDep2) };
        const legs2 = buildTurnLegs(shiftedRot2, dateStr, ac2);
        const allLegs = [...legs1, ...legs2];
        const totalBlock = allLegs.reduce((s, l) => s + l.blockMin, 0);
        const fdpMinutes = legs2[1].hkgEndMin - signOnMin;
        const reasons = [...new Set([...first.reasons, ...second.reasons])];
        const bidMatched = reasons.length > 0;
        if (bidMatched) bidHits += 1;
        workingPairings += 1;
        recordDaySource(daySource);
        recentDests.add(first.r.dest);
        recentDests.add(second.r2.dest);

        pairings.push(buildPairingSummary({
          id: `CX-DBL-${first.r.dest}-${second.r2.dest}-${dateStr}`,
          type: 'DOUBLE-4',
          startDate: dateStr,
          endDate: dateStr,
          days: [{
            dateStr,
            label: `4-Sector Double Turn · ${first.r.dest} + ${second.r2.dest}`,
            signOnLocal: minToHHMM(signOnMin),
            offDutyLocal: minToHHMM(legs2[1].hkgEndMin + 30),
            fdpMinutes,
            maxFdpMinutes: max4Fdp,
            blockMinutes: totalBlock,
            ftlLegal: fdpMinutes <= max4Fdp
          }],
          legs: allLegs,
          bidMatched,
          bidReason: reasons.join(' · ') || `High-Efficiency Double Turn (${first.r.dest}/${second.r2.dest})`,
          scheduleSource: first.r.scheduleSource || daySource
        }));
        consecutiveWorkDays += 1;
        dayIdx += 1;
        continue;
      }
    }

    // Standard single HKG out-and-back TURN-2
    const turnPool = dayRotations
      .filter((r) => r.patternType !== 'layover')
      .map((r) => {
        const { score, reasons } = scoreRotationForBids(r, normalizedBids, recentDests);
        const jitter = seededFloat(`trn|${dateStr}|${r.id}|${seed}`) * 12;
        return { r, score: score + jitter, reasons };
      })
      .sort((a, b) => b.score - a.score);

    const chosenTurn = turnPool[0] || { r: dayRotations[0] || A321NEO_ROTATIONS[0], reasons: [] };
    const rot = chosenTurn.r;
    const ac = pickTailForRotation(rot, usedRegsToday, allAircraft, `ta|${dateStr}|${rot.id}|${seed}`);
    const legs = buildTurnLegs(rot, dateStr, ac);
    const signOnMin = legs[0].hkgStartMin - 45;
    const fdpMinutes = legs[1].hkgEndMin - signOnMin;
    const maxFdpMinutes = getMaxFdpMinutes(signOnMin, 2);

    const bidMatched = chosenTurn.reasons.length > 0;
    if (bidMatched) bidHits += 1;
    workingPairings += 1;
    recordDaySource(rot.scheduleSource || daySource);
    recentDests.add(rot.dest);

    pairings.push(buildPairingSummary({
      id: `CX-${rot.outFlt}/${rot.inFlt}-${dateStr}`,
      type: 'TURN-2',
      startDate: dateStr,
      endDate: legs[1].arrDateStr,
      days: [{
        dateStr,
        label: `Turnaround · HKG ↔ ${rot.dest}`,
        signOnLocal: minToHHMM(signOnMin),
        offDutyLocal: minToHHMM(legs[1].hkgEndMin + 30),
        fdpMinutes,
        maxFdpMinutes,
        blockMinutes: legs[0].blockMin + legs[1].blockMin,
        ftlLegal: fdpMinutes <= maxFdpMinutes
      }],
      legs,
      bidMatched,
      bidReason: chosenTurn.reasons.join(' · ') || `${AIRPORTS[rot.dest].city} Regional Turnaround`,
      scheduleSource: rot.scheduleSource || daySource
    }));

    consecutiveWorkDays += 1;
    dayIdx += 1;
  }

  const totalBlockMin = pairings.reduce((s, p) => s + p.totalBlockMin, 0);
  const totalSectors = pairings.reduce((s, p) => s + p.sectorCount, 0);
  const bidSatisfactionPct = workingPairings > 0
    ? Math.round((bidHits / workingPairings) * 100)
    : 100;

  let primarySource = 'VERIFIED_NW26';
  if (hasAirlabs) primarySource = 'AIRLABS_LIVE';
  else if (liveDays > 0) primarySource = 'HKIA_LIVE';
  else if (rollingDays > 0) primarySource = 'HKIA_ROLLING_DOW';

  return {
    rosterId: `ROSTER-${startDateStr}-${lengthDays}D-S${seed}`,
    startDateStr,
    lengthDays,
    bids: normalizedBids,
    pairings,
    scheduleSummary: {
      liveDays,
      rollingDays,
      staticDays,
      primarySource
    },
    summary: {
      totalBlockMin,
      totalBlockHours: Number((totalBlockMin / 60).toFixed(1)),
      totalSectors,
      workingDays: pairings.filter((p) => p.type !== 'RDO').length,
      rdoDays: pairings.filter((p) => p.type === 'RDO').length,
      bidSatisfactionPct
    }
  };
}

/**
 * Create an ad-hoc Open Time pairing from any A321neo network rotation.
 */
export function createAdHocPairing({
  rotation,
  dateStr,
  isLayover = false,
  fleetState = null,
  seed = 1
}) {
  const allAircraft = fleetState && fleetState.length > 0
    ? fleetState
    : FLEET_REGISTRY.A21N.aircraft;

  const ac1 = pickTailForRotation(rotation, new Set(), allAircraft, `adhoc1|${dateStr}|${rotation.id}|${seed}`);
  const destAirport = AIRPORTS[rotation.dest];

  if (isLayover && rotation.patternType !== 'turn') {
    const ac2 = pickTailForRotation(rotation, new Set([ac1.reg]), allAircraft, `adhoc2|${dateStr}|${rotation.id}|${seed}`);
    const { leg1, leg2, restHoursNum } = buildLayoverLegs(rotation, dateStr, ac1, ac2);
    const d1SignOn = leg1.hkgStartMin - 45;
    const d1Fdp = leg1.hkgEndMin - d1SignOn;
    const d1Max = getMaxFdpMinutes(d1SignOn, 1);

    const d2SignOn = leg2.hkgStartMin - 45;
    const d2Fdp = leg2.hkgEndMin - d2SignOn;
    const d2Max = getMaxFdpMinutes(d2SignOn, 1);
    const day2Str = addDays(dateStr, 1);

    return buildPairingSummary({
      id: `OT-${rotation.outFlt}/${rotation.inFlt}-${dateStr}`,
      type: 'LAYOVER-2D',
      startDate: dateStr,
      endDate: day2Str,
      days: [
        {
          dateStr,
          label: `Open Time Day 1 · HKG → ${rotation.dest}`,
          signOnLocal: minToHHMM(d1SignOn),
          offDutyLocal: minToHHMM(hhmmToMin(leg1.staLocal) + 30),
          fdpMinutes: d1Fdp,
          maxFdpMinutes: d1Max,
          blockMinutes: leg1.blockMin,
          ftlLegal: d1Fdp <= d1Max
        },
        {
          dateStr: day2Str,
          label: `Open Time Day 2 · ${rotation.dest} → HKG`,
          signOnLocal: minToHHMM(hhmmToMin(leg2.stdLocal) - 45),
          offDutyLocal: minToHHMM(leg2.hkgEndMin + 30),
          fdpMinutes: d2Fdp,
          maxFdpMinutes: d2Max,
          blockMinutes: leg2.blockMin,
          ftlLegal: d2Fdp <= d2Max
        }
      ],
      legs: [leg1, leg2],
      bidMatched: true,
      bidReason: `Open Time Pickup · ${destAirport.city} Layover`,
      hotelInfo: {
        airport: rotation.dest,
        city: destAirport.city,
        hotelArea: destAirport.hotelArea,
        restHours: restHoursNum
      }
    });
  }

  const legs = buildTurnLegs(rotation, dateStr, ac1);
  const signOnMin = legs[0].hkgStartMin - 45;
  const fdpMinutes = legs[1].hkgEndMin - signOnMin;
  const maxFdpMinutes = getMaxFdpMinutes(signOnMin, 2);

  return buildPairingSummary({
    id: `OT-${rotation.outFlt}/${rotation.inFlt}-${dateStr}`,
    type: 'TURN-2',
    startDate: dateStr,
    endDate: legs[1].arrDateStr,
    days: [{
      dateStr,
      label: `Open Time Turn · HKG ↔ ${rotation.dest}`,
      signOnLocal: minToHHMM(signOnMin),
      offDutyLocal: minToHHMM(legs[1].hkgEndMin + 30),
      fdpMinutes,
      maxFdpMinutes,
      blockMinutes: legs[0].blockMin + legs[1].blockMin,
      ftlLegal: fdpMinutes <= maxFdpMinutes
    }],
    legs,
    bidMatched: true,
    bidReason: `Open Time Pickup · ${destAirport.city} Turn`
  });
}
