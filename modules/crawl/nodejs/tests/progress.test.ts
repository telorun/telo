import { describe, expect, it } from "vitest";
import type { ResourceContext } from "@telorun/sdk";
import { create } from "../src/progress-controller.js";

const counts = (handled: number, failed = 0) => ({
  handled,
  unchanged: 0,
  skipped: 0,
  disallowed: 0,
  httpError: 0,
  limited: 0,
  failed,
  redirected: 0,
});

async function progress() {
  const reports: Record<string, unknown>[] = [];
  const ctx = { setStatus: async (status: Record<string, unknown>) => void reports.push(status) } as unknown as ResourceContext;
  return { reports, instance: await create({}, ctx) };
}

describe("Crawl.Progress", () => {
  it("reports every count with the run, replacing the last report", async () => {
    const { reports, instance } = await progress();
    await instance.report("a", counts(2, 1));
    expect(reports).toEqual([{ run: "a", ...counts(2, 1) }]);
  });

  it("drops a report whose counts sum below the last one of the same run", async () => {
    const { reports, instance } = await progress();
    await instance.report("a", counts(3));
    await instance.report("a", counts(2));
    await instance.report("a", counts(3));
    expect(reports.map((report) => report.handled)).toEqual([3, 3]);
  });

  it("starts over for another run", async () => {
    const { reports, instance } = await progress();
    await instance.report("a", counts(3));
    await instance.report("b", counts(0));
    expect(reports.map((report) => [report.run, report.handled])).toEqual([
      ["a", 3],
      ["b", 0],
    ]);
  });
});
