/**
 * Creates sim objects by role, using the first model of each list that this sim has.
 */

// Best first. "DispatchX ..." is our own package (msfs/dispatchx-barricades), "FSDT_..." comes with
// GSX Pro, the rest ships with MSFS 2024. A model the sim refuses is not asked for again, and the
// next one in the list is used.
// The sim also accepts many of its own trucks and cars and then drops them 800 ft below the ground without
// any error: the yellow ASO_... trucks, ASO_CarFacillity01, Microsoft_Truck_Crane_Small and others. Check
// the height of a stock vehicle a few seconds after placing it before adding it here.
export const SCENE_MODELS = {
  BARRIER: ['DispatchX Barricade Pair', 'FSDT_Pax_barrier_5m_YELLOW'],
  VEHICLE: ['DispatchX Airside Vehicle', 'FSDT_FollowMe_class_B', 'Microsoft_EUR_Truck'],
  WORKS_VEHICLE: ['Microsoft_Bulldozer', 'Bulldozer', 'DispatchX Airside Vehicle'],
  CRANE: ['DispatchX Mobile Crane', 'Truck Crane Small'],
  LIGHT_TOWER: ['DispatchX Light Tower'],
  EXCAVATOR: ['DispatchX Excavator', 'Microsoft_Bulldozer', 'Bulldozer'],
  MATERIALS: ['DispatchX Work Materials'],
  CREW: ['DispatchX Work Crew'],
  TUG: ['FSDT_TMX_150', 'FSDT_Trepel_280', 'DispatchX Airside Vehicle'],
  FOLLOW_ME: ['FSDT_FollowMe_class_B', 'DispatchX Airside Vehicle']
};

/**
 * `sim` needs createObject(title, position, { onAssigned, stillWanted }) -> { id } | { refused } | { failed } | null. It
 * should call onAssigned(id) in the very event that brings the id: a removal can follow before the promise
 * is heard. `failed` (the sim's exception number) and null (no answer) say nothing about the model.
 */
export function createObjectPlacer(sim) {
  const refused = new Set();
  // Models the sim creates and then drops below the ground. Kept for as long as the bridge runs.
  const buried = new Set();
  // An object may bring its own models, best first.
  const titlesOf = (object) => object.titles || SCENE_MODELS[object.role] || [];

  async function create(object, { onCreated, mayAsk, onNoAnswer }) {
    for (const title of titlesOf(object)) {
      if (refused.has(title) || buried.has(title)) continue;
      // Asked before every request: the answer to the one before may have taken a while.
      if (mayAsk && !mayAsk(object)) return null;
      let reported = false;
      const report = (id) => {
        if (!reported) onCreated?.(id, object, title);
        reported = true;
      };
      // A creation that has to wait in the client asks again before it is sent.
      const result = await sim.createObject(title, object, { onAssigned: report, ...(mayAsk && { stillWanted: () => mayAsk(object) }) });
      if (result?.id !== undefined) {
        report(result.id);
        return result.id;
      }
      if (!result?.refused) {
        onNoAnswer?.(object, result?.failed);
        return null;
      }
      refused.add(title);
    }
    return null;
  }

  return {
    /**
     * Ids of everything the sim created. `onCreated(id, object, title)` hears of each one as soon as the sim
     * answers; `mayAsk(object)` can hold an object back before each model is asked for; `onNoAnswer(object)`
     * hears of one the sim did not answer for or could not create, with the exception number.
     */
    async createAll(objects, options = {}) {
      return (await Promise.all(objects.map((object) => create(object, options)))).filter((id) => id !== null);
    },
    missing: () => [...refused],
    bury: (title) => buried.add(title),
    underground: () => [...buried],
    /** Whether one of this object's models has been found below the ground. */
    isBuried: (object) => titlesOf(object).some((title) => buried.has(title)),
    reset: () => refused.clear()
  };
}
