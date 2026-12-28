import { InvokeError, type Logger } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { askGuarded } from "../src/guarded-ask.js";

const UNAVAILABLE = { code: "ERR_STORE_UNAVAILABLE", message: "The store failed." };

/** What asking comes to where it throws, and what is logged. */
async function failed(thrown: unknown): Promise<{ error: unknown; logged: unknown[][] }> {
  const logged: unknown[][] = [];
  const log = { warn: (...record: unknown[]) => logged.push(record) } as unknown as Logger;
  const ask = askGuarded(() => Promise.reject(thrown), UNAVAILABLE, log);
  return { error: await ask.catch((error: unknown) => error), logged };
}

describe("a guarded ask", () => {
  it.each(["ERR_INVOKE_CANCELLED", "ERR_DURABLE_SUSPENDED"])("lets %s pass as it is", async (code) => {
    const thrown = new InvokeError(code, "Stopped.");
    expect(await failed(thrown)).toEqual({ error: thrown, logged: [] });
  });

  it("answers any other failure with its own code, the failure kept in the cause and one record", async () => {
    const thrown = new InvokeError("ERR_INPUT_INVALID", "db.internal refused the connection");
    const { error, logged } = await failed(thrown);
    expect(error).toMatchObject({ ...UNAVAILABLE, cause: thrown });
    expect(logged).toEqual([[UNAVAILABLE.message, {}, { error: thrown }]]);
  });
});
