/**
 * Decision outcomes for the small set of ops-scenario pilot decisions whose consequences are simulated.
 *
 * This table is deliberately tiny and hand-written: every effect uses an existing, safe application path
 * (delay minutes -> ops delay record, `tailSwap` -> Maintenance Control replacement-tail search,
 * `defectResolved` -> maintenance attempt-fix helper). `costUsd` and the `ioc` line are display only.
 *
 * Without Jev the decision is sampled from `fallbackWeights`; with Jev the vendor returns a probability per
 * outcome key and the engine samples from that (see engine/decision-provider.js). Decisions that have no
 * entry here stay advice-only, exactly as before.
 */

function freezeDecision(decision) {
  return Object.freeze({
    ...decision,
    fallbackWeights: Object.freeze({ ...decision.fallbackWeights }),
    outcomes: Object.freeze(
      Object.fromEntries(Object.entries(decision.outcomes).map(([key, outcome]) => [key, Object.freeze({
        ...outcome,
        effects: Object.freeze({ ...outcome.effects })
      })]))
    )
  });
}

function freezeEntry(entry) {
  return Object.freeze({
    decisions: Object.freeze(
      Object.fromEntries(Object.entries(entry.decisions).map(([decisionId, decision]) => [decisionId, freezeDecision(decision)]))
    )
  });
}

const TABLE = {
  TECH_BLEED_PACK_MEL: freezeEntry({
    decisions: {
      DISPATCH_MEL: {
        fallbackWeights: { DISPATCH_OK: 0.55, PACK_DEGRADED: 0.3, RETURN_TO_GATE: 0.15 },
        outcomes: {
          DISPATCH_OK: {
            label: 'Dispatched under MEL without further trouble',
            effects: { departureDelayMin: [10, 25] },
            ioc: 'MEL DISPATCH ACCEPTED. SINGLE PACK OPERATION WITH FL CAP; NO FURTHER PACK DEFECT.'
          },
          PACK_DEGRADED: {
            label: 'Pack performance degrades after dispatch',
            effects: { departureDelayMin: [20, 45] },
            ioc: 'PACK PERFORMANCE DEGRADED AFTER DISPATCH; FL CAP LOWERED AND EXTRA TRIP FUEL CARRIED.'
          },
          RETURN_TO_GATE: {
            label: 'Return to gate with pack fault',
            effects: { departureDelayMin: [45, 90] },
            ioc: 'RETURNED TO GATE WITH PACK FAULT; ENGINEERING ATTENDING BEFORE REDISPATCH.'
          }
        }
      },
      REQUEST_MAINT: {
        fallbackWeights: { FIXED_ON_TIME: 0.45, FIXED_DELAYED: 0.4, TAIL_SWAP: 0.15 },
        outcomes: {
          FIXED_ON_TIME: {
            label: 'Rectified without a meaningful delay',
            effects: { departureDelayMin: [0, 15], defectResolved: true },
            ioc: 'PACK RECTIFIED AND TESTED SERVICEABLE. AIRCRAFT DISPATCHED.'
          },
          FIXED_DELAYED: {
            label: 'Rectified after an engineering delay',
            effects: { departureDelayMin: [45, 120], defectResolved: true, costUsd: 8500 },
            ioc: 'PACK RECTIFIED AFTER AN ENGINEERING DELAY. AIRCRAFT DISPATCHED.'
          },
          TAIL_SWAP: {
            label: 'Fault not quickly rectifiable; tail swap',
            effects: { departureDelayMin: [60, 150], tailSwap: true, costUsd: 12000 },
            ioc: 'PACK FAULT NOT QUICKLY RECTIFIABLE; TAIL SWAP REQUIRED.'
          }
        }
      }
    }
  }),
  TECH_APU_INOP: freezeEntry({
    decisions: {
      ACKNOWLEDGE: {
        fallbackWeights: { ACCEPTED_AS_IS: 0.7, EXTRA_FUEL_REQUIRED: 0.3 },
        outcomes: {
          ACCEPTED_AS_IS: {
            label: 'APU inoperative; dispatch accepted',
            effects: { departureDelayMin: [0, 10] },
            ioc: 'APU INOP ACCEPTED UNDER MEL 49. NO ADDITIONAL FUEL REQUIRED.'
          },
          EXTRA_FUEL_REQUIRED: {
            label: 'APU inoperative; extra fuel required',
            effects: { departureDelayMin: [10, 30], costUsd: 900 },
            ioc: 'APU INOP ACCEPTED UNDER MEL 49 WITH EXTRA FUEL FOR THE ALTERNATE START.'
          }
        }
      }
    }
  }),
  COMM_PAX_MISCONNECT_HOLD: freezeEntry({
    decisions: {
      HOLD_PAX: {
        fallbackWeights: { HOLD_OK: 0.6, HOLD_OVERLONG: 0.4 },
        outcomes: {
          HOLD_OK: {
            label: 'Connecting passengers board; short hold',
            effects: { departureDelayMin: [10, 25] },
            ioc: 'CONNECTING PASSENGERS BOARDED. SHORT HOLD ABSORBED IN THE TURNAROUND.'
          },
          HOLD_OVERLONG: {
            label: 'Hold runs longer than planned',
            effects: { departureDelayMin: [30, 60], costUsd: 2000 },
            ioc: 'HOLD RAN LONGER THAN PLANNED; SLOT AND CONNECTION COSTS INCURRED.'
          }
        }
      },
      DEPART_OTP: {
        fallbackWeights: { OTP_PROTECTED: 0.7, REBOOK_COST: 0.3 },
        outcomes: {
          OTP_PROTECTED: {
            label: 'On-time departure protected',
            effects: { departureDelayMin: [0, 5] },
            ioc: 'DEPARTED ON SCHEDULE; MISCONNECTED PASSENGERS REBOOKED.'
          },
          REBOOK_COST: {
            label: 'Rebooking and compensation cost',
            effects: { departureDelayMin: [0, 10], costUsd: 3500 },
            ioc: 'DEPARTED ON SCHEDULE; REBOOKING AND COMPENSATION COSTS RECORDED.'
          }
        }
      }
    }
  }),
  CREW_FDP_EXCEEDED: freezeEntry({
    decisions: {
      USE_DISCRETION: {
        fallbackWeights: { DISCRETION_OK: 0.65, DISCRETION_REFUSED: 0.35 },
        outcomes: {
          DISCRETION_OK: {
            label: 'Discretion exercised within limits; depart',
            effects: { departureDelayMin: [0, 15] },
            ioc: 'CAPTAIN\'S DISCRETION EXERCISED WITHIN LEGAL LIMITS. DEPARTED.'
          },
          DISCRETION_REFUSED: {
            label: 'Discretion declined; replacement crew required',
            effects: { departureDelayMin: [60, 180], costUsd: 4500 },
            ioc: 'DISCRETION NOT AVAILABLE; REPLACEMENT CREW CALLED OUT.'
          }
        }
      },
      REQUEST_RELIEF: {
        fallbackWeights: { RELIEF_OK: 0.6, RELIEF_CANCEL: 0.4 },
        outcomes: {
          RELIEF_OK: {
            label: 'Relief crew positioned; delayed departure',
            effects: { departureDelayMin: [120, 240], costUsd: 6000 },
            ioc: 'RELIEF CREW POSITIONED. FLIGHT DEPARTED WITH A REDUCED MARGIN.'
          },
          RELIEF_CANCEL: {
            label: 'No relief crew; flight cancelled',
            effects: { departureDelayMin: [180, 300], costUsd: 12000 },
            ioc: 'NO RELIEF CREW AVAILABLE; FLIGHT CANCELLED PENDING A NEW DUTY.'
          }
        }
      }
    }
  })
};

export const OPS_DECISION_OUTCOMES = Object.freeze(
  Object.fromEntries(Object.entries(TABLE).map(([scenarioId, entry]) => [scenarioId, freezeEntry(entry)]))
);

export function getDecisionOutcomeTable(scenarioId) {
  return OPS_DECISION_OUTCOMES[scenarioId] || null;
}

/** The table entry for one pilot decision, or null when that decision is not simulated. */
export function getDecisionOutcomes(scenarioId, decisionId) {
  return getDecisionOutcomeTable(scenarioId)?.decisions?.[decisionId] || null;
}

/** True when clicking this decision produces a sampled outcome (so it is no longer advice-only). */
export function hasDecisionOutcomes(scenarioId, decisionId) {
  return Boolean(getDecisionOutcomes(scenarioId, decisionId));
}

/** All decision ids in a scenario that have outcome tables. */
export function implementedDecisionIds(scenarioId) {
  const table = getDecisionOutcomeTable(scenarioId);
  return table ? Object.keys(table.decisions) : [];
}
