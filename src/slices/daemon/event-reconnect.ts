const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 300_000;
const STABLE_CONNECTION_MS = 60_000;
const MIN_JITTER_RATIO = 0.5;
export const OPEN_TIMEOUT_MS = 15_000;
export const BRIDGE_WATCHDOG_MS = MAX_RETRY_MS + OPEN_TIMEOUT_MS * 2;

/** Keep backing off across short-lived opens. A stable connection resets the delay. */
export function createReconnectBackoff() {
  let ceiling = INITIAL_RETRY_MS;
  let connectedAt: number | undefined;
  return {
    connected() {
      connectedAt ??= Date.now();
    },
    nextDelay() {
      if (connectedAt !== undefined && Date.now() - connectedAt >= STABLE_CONNECTION_MS) {
        ceiling = INITIAL_RETRY_MS;
      }
      connectedAt = undefined;
      const ratio = MIN_JITTER_RATIO + Math.random() * (1 - MIN_JITTER_RATIO);
      const delay = Math.round(ceiling * ratio);
      ceiling = Math.min(ceiling * 2, MAX_RETRY_MS);
      return delay;
    },
  };
}
