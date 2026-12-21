/**
 * Fenix A320 family cargo doors: closed through Fenix's own local GraphQL gateway once GSX reports
 * that boarding (passengers and cargo) is complete. The gateway and its door names are not a
 * documented Fenix API, so a Fenix update can break this; every failure is reported, never thrown.
 */

export const FENIX_GQL_URL = process.env.FENIX_GQL_URL || 'http://127.0.0.1:8083/graphql';
export const CARGO_DOOR_REFS = ['doors.cargo.forward', 'doors.cargo.aft', 'doors.cargo.bulk'];

// GSX service states (community documented): 4 requested, 5 active, 6 completed.
const GSX_REQUESTED = 4;
const GSX_ACTIVE = 5;
const GSX_COMPLETED = 6;

export async function closeFenixCargoDoors({ fetchImpl = fetch, url = FENIX_GQL_URL, timeoutMs = 4000 } = {}) {
  const query = `mutation { dataRef { ${CARGO_DOOR_REFS
    .map((name, i) => `d${i}: writeBool(name: "${name}", value: false)`)
    .join(' ')} } }`;
  try {
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const written = Object.values((await resp.json())?.data?.dataRef || {});
    return written.length === CARGO_DOOR_REFS.length && written.every(Boolean)
      ? { ok: true, message: 'Close command sent to the Fenix cargo doors.' }
      : { ok: false, message: 'The Fenix refused the cargo door command.' };
  } catch {
    return { ok: false, message: 'Could not reach the Fenix (is the aircraft loaded?).' };
  }
}

/**
 * Watches the GSX boarding state and closes the doors once per boarding, after a short delay so
 * the loaders are clear. `isSafe` is checked again at the moment of closing.
 */
export function createCargoDoorController({ close = closeFenixCargoDoors, isSafe, onChange = () => {}, delayMs = 20000 }) {
  let auto = true;
  let boarding = false;
  let timer = null;
  let status = { ok: null, message: '' };

  const report = (next) => {
    status = next;
    onChange();
  };
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  const closeNow = async () => {
    cancel();
    report(isSafe()
      ? await close()
      : { ok: false, message: 'Doors not touched: the aircraft must be on the ground with engines off.' });
    return status;
  };

  return {
    closeNow,
    stop: cancel,
    setAuto(value) {
      auto = Boolean(value);
      if (!auto) cancel();
      onChange();
    },
    onBoardingState(state) {
      if (state === GSX_REQUESTED || state === GSX_ACTIVE) {
        boarding = true;
        cancel();
      } else if (state === GSX_COMPLETED && boarding) {
        boarding = false;
        if (!auto) return;
        timer = setTimeout(closeNow, delayMs);
        report({ ok: null, message: `Boarding complete — closing cargo doors in ${Math.round(delayMs / 1000)} s.` });
      }
    },
    getSnapshot: () => ({ auto, ...status })
  };
}
