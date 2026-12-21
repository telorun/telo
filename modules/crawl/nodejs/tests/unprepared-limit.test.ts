import { celTimestampFromMillis, type CelTimestamp } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { UNPREPARED_LIMIT_MS, unpreparedTooLong } from "../src/site-runs.js";
import type { StoredSite } from "../src/site-store-contract.js";

// The limit is judged on the store's clock, which a manifest test cannot move
// past ten minutes, so the decision is held here against literal instants.

const at = (ms: number) => celTimestampFromMillis(ms) as CelTimestamp;
const site = (unpreparedAt: number | null, observedAt: number) =>
  ({ run: { unpreparedAt: unpreparedAt === null ? null : at(unpreparedAt) }, observedAt: at(observedAt) }) as unknown as StoredSite;

describe("a run no replica could prepare", () => {
  it("is abandoned only once it has been unprepared for longer than the limit", () => {
    expect(unpreparedTooLong(site(null, 10 * UNPREPARED_LIMIT_MS))).toBe(false);
    expect(unpreparedTooLong(site(1_000, 1_000 + UNPREPARED_LIMIT_MS))).toBe(false);
    expect(unpreparedTooLong(site(1_000, 1_001 + UNPREPARED_LIMIT_MS))).toBe(true);
  });
});
