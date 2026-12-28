import { InvokeError, type Logger } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { askApplication, partFailure } from "../src/part-failure.js";

// Internal: what the log holds, and what ends a whole answer, show in no part of one.

/** What a viewer is told where something of the application throws, and what is logged. */
async function failed(thrown: unknown): Promise<{ told: unknown; logged: unknown[][] }> {
  const logged: unknown[][] = [];
  const log = { warn: (...record: unknown[]) => logged.push(record) } as unknown as Logger;
  try {
    await askApplication(() => Promise.reject(thrown));
  } catch (error) {
    return { told: partFailure(error, { what: "The panel sales", log }), logged };
  }
  throw new Error("Nothing failed.");
}

describe("the failure of a part", () => {
  it.each(["ERR_UPSTREAM", "ERR_INPUT_INVALID", "ERR_DASHBOARD_FORBIDDEN"])("thrown by the application as %s is named in its log alone", async (code) => {
    const thrown = new InvokeError(code, "https://reporter:hunter2@warehouse.internal refused", { issues: [] });
    const { told, logged } = await failed(thrown);
    expect(told).toMatchObject({ code: "ERR_DASHBOARD_PART_FAILED", message: "This part of the dashboard cannot be shown. The application's log says why.", data: undefined, cause: thrown });
    expect(logged).toEqual([["The panel sales cannot be shown.", {}, { error: thrown }]]);
  });

  it.each(["ERR_INVOKE_CANCELLED", "ERR_DURABLE_SUSPENDED"])("is none where the answer ends as %s", async (code) => {
    const thrown = new InvokeError(code, "Stopped.");
    await expect(failed(thrown)).rejects.toBe(thrown);
  });
});
