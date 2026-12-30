import { availableParallelism } from "node:os";
import { within } from "./deadline.js";

const PLACES = availableParallelism();

/** Raised over the default of one wait: a case steps its programs through every
 *  call they make, each a wait with a deadline of its own. */
const CASE_DEADLINE_MS = 300_000;

/** The runner's limit for a test whose cases wait for places: none. It would
 *  count the time spent waiting; {@link inPlaces} limits each from its start. */
export const LIMITED_IN_PLACE = 0;

let free = PLACES;
const waiting: { places: number; start: () => void }[] = [];

function admit(): void {
  while (waiting.length > 0 && waiting[0].places <= free) {
    const { places, start } = waiting.shift()!;
    free -= places;
    start();
  }
}

/** Runs `run`, which has up to `programs` programs going at once, when that keeps
 *  every case together at one program per CPU. The case's deadline starts once it
 *  has its places. */
export async function inPlaces<T>(programs: number, run: () => Promise<T>, what = "a case"): Promise<T> {
  const places = Math.min(programs, PLACES);
  await new Promise<void>((start) => {
    waiting.push({ places, start });
    admit();
  });
  try {
    return await within(what, run(), undefined, CASE_DEADLINE_MS);
  } finally {
    free += places;
    admit();
  }
}

/** Runs `run` for each item, several at a time; the first failure ends it. */
export async function inLanes<T>(
  items: Iterable<T>,
  programs: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  const remaining = items[Symbol.iterator]();
  const failures: unknown[] = [];
  const lane = async () => {
    for (let next = remaining.next(); !next.done && failures.length === 0; next = remaining.next()) {
      const item = next.value;
      await inPlaces(programs, () => run(item), `case ${item}`).catch((err) => failures.push(err));
    }
  };
  await Promise.all(Array.from({ length: PLACES }, lane));
  if (failures.length > 0) throw failures[0];
}
