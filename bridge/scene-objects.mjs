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

/** `sim` needs createObject(title, position) -> { id } | { refused } | null. */
export function createObjectPlacer(sim) {
  const refused = new Set();

  async function create(object) {
    // An object may bring its own models, best first.
    for (const title of object.titles || SCENE_MODELS[object.role] || []) {
      if (refused.has(title)) continue;
      const result = await sim.createObject(title, object);
      if (result?.id !== undefined) return result.id;
      if (!result?.refused) return null;
      refused.add(title);
    }
    return null;
  }

  return {
    /** Ids of everything the sim created. */
    async createAll(objects) {
      return (await Promise.all(objects.map(create))).filter((id) => id !== null);
    },
    missing: () => [...refused],
    reset: () => refused.clear()
  };
}
