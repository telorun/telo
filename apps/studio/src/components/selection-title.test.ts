import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { selectionTitle } from "./selection-title";

const app = (targets: unknown[]) => ({
  kind: "Telo.Application",
  name: "HelloWorld",
  fields: { targets },
});
const call = makeTaggedSentinel("ref", "Console.writeLine");

describe("selectionTitle", () => {
  it("names a boot step's arguments", () => {
    const r = app([{ invoke: call, inputs: { output: "Hi" } }]);
    expect(selectionTitle(r, "/targets/0/inputs").text).toBe(
      "Boot step 1 · Console.writeLine · arguments",
    );
  });

  it("names the step itself, with a bare reference as its target", () => {
    expect(selectionTitle(app([call, call]), "/targets/1").text).toBe(
      "Boot step 2 · Console.writeLine",
    );
  });

  it("reads a module root's entry as what it is", () => {
    expect(selectionTitle(app([]), "/ports/http")).toEqual({ resource: null, text: "Port · http" });
    expect(selectionTitle(app([]), "/variables/x").text).toBe("Variable · x");
    expect(selectionTitle(app([]), "/secrets/y").text).toBe("Secret · y");
    expect(selectionTitle(app([]), "/ports/http/env").text).toBe("Port · http › env");
    expect(selectionTitle(app([]), "").text).toBe("HelloWorld");
  });

  it("reads a path inside a resource by the schema's titles, under the resource's name", () => {
    const schema = {
      type: "object",
      properties: {
        mounts: {
          title: "Mounts",
          type: "array",
          items: {
            title: "Mount",
            type: "object",
            properties: { options: { title: "Options", type: "object" } },
          },
        },
      },
    };
    const server = { kind: "Acme.Server", name: "server", fields: {} };
    expect(selectionTitle(server, "/mounts/0", schema)).toEqual({
      resource: "server",
      text: "Mount 1",
    });
    expect(selectionTitle(server, "/mounts/1/options", schema).text).toBe("Mount 2 › Options");
    expect(selectionTitle(server, "/mounts", schema).text).toBe("Mounts");
    expect(selectionTitle(server, "/other/0", undefined).text).toBe("other › Item 1");
  });
});
