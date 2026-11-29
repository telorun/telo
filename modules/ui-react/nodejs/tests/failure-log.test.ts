import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failuresLogged, LOCATIONS_WAIT_MS, reportFailure } from "../src/browser/failure-log.js";
import type { DocumentRef } from "../src/browser/scope.js";

const logged = vi.spyOn(console, "error");
beforeEach(() => {
  vi.useFakeTimers();
  logged.mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  logged.mockReset();
});

describe("the log of a failing expression", () => {
  it("asks a document for its locations once, on its first failure, and logs each distinct expression and message once", async () => {
    const locate = vi.fn(async () => [{ expression: "a / 0", location: { module: "App", file: "telo.yaml", line: 3, column: 5 } }]);
    const document: DocumentRef = { locate };
    for (const [expression, message] of [["a / 0", "division by zero"], ["a / 0", "division by zero"], ["a / 0", "another cause"], ["b / 0", "division by zero"]]) {
      reportFailure(document, expression, message);
    }
    await failuresLogged();
    expect([locate.mock.calls.length, logged.mock.calls.length]).toEqual([1, 3]);
    expect(String(logged.mock.calls[0][0])).toContain("telo.yaml:3:5");
    expect(String(logged.mock.calls[2][0])).toMatch(/unavailable/);
  });

  it("is logged without a location, saying so, where the locations resource gives no answer in five seconds", async () => {
    reportFailure({ locate: () => new Promise(() => undefined) }, "c / 0", "division by zero");
    await vi.advanceTimersByTimeAsync(LOCATIONS_WAIT_MS);
    await failuresLogged();
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([expect.stringMatching(/"c \/ 0" failed: division by zero\n.*unavailable/)]);
  });
});
