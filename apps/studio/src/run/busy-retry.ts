import { RunnerRefusal } from "./types";

/** The delays before a request the runner answered `session_busy` is sent
 *  again; the last repeats. */
export const BUSY_RETRY_MS = [250, 500, 1000, 2000, 5000];

/** How long a workspace request keeps being sent again: replacing a workload
 *  may pull an image. */
const BUSY_GIVE_UP_MS = 120_000;

export function isSessionBusy(err: unknown): boolean {
  return err instanceof RunnerRefusal && err.code === "session_busy";
}

/** Send a request again while the runner answers `session_busy`, with a
 *  growing delay. Any other failure, or a session still busy after two
 *  minutes, is thrown as it came. */
export async function withBusyRetry<T>(request: () => Promise<T>): Promise<T> {
  const giveUpAt = Date.now() + BUSY_GIVE_UP_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (err) {
      const delay = BUSY_RETRY_MS[Math.min(attempt, BUSY_RETRY_MS.length - 1)]!;
      if (!isSessionBusy(err) || Date.now() + delay > giveUpAt) throw err;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
