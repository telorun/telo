import type { ResourceDefinition } from "@telorun/sdk";
import { AnalysisRegistry, roleDescription } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { buildHover } from "../src/hover/build-hover.js";

/** Drives `buildHover` end-to-end: kind values render module/role/desc,
 *  field keys render the schema field's description, and structural root keys
 *  fall back to built-in docs. */

function buildRegistry(): AnalysisRegistry {
  const registry = new AnalysisRegistry();
  registry.registerModuleIdentity("std", "test-module");
  registry.registerImport("Test", "test-module", ["Sequence"]);

  const sequenceDef: ResourceDefinition = {
    kind: "Telo.Definition",
    metadata: { name: "Sequence", module: "test-module" },
    extends: "Telo.Task",
    schema: {
      type: "object",
      title: "An ordered run of steps.",
      properties: {
        host: { type: "string", description: "Hostname to bind." },
        mode: { type: "string", enum: ["fast", "safe"], default: "safe" },
        target: {
          description: "The body to dispatch.",
          // Structured x-telo-ref with a kind LIST — the shape that replaced
          // the anyOf-of-branches spelling.
          "x-telo-ref": { kind: ["Telo.Operation", "Telo.Task"], use: "call" },
        },
        legacy: {
          description: "A slot still on the bare-string form.",
          "x-telo-ref": "Telo.Operation",
        },
      },
    },
  } as unknown as ResourceDefinition;

  registry.registerDefinition(sequenceDef);
  return registry;
}

/** Line/character at the middle of the first occurrence of `needle` — a
 *  realistic hover position (inside the token, not on its boundary). */
function at(text: string, needle: string): { line: number; character: number } {
  const idx = text.indexOf(needle) + Math.floor(needle.length / 2);
  const before = text.slice(0, idx);
  const line = before.split("\n").length - 1;
  const character = idx - (before.lastIndexOf("\n") + 1);
  return { line, character };
}

describe("buildHover", () => {
  const registry = buildRegistry();

  it("renders kind info on a kind value", () => {
    const text = ["kind: Test.Sequence", "metadata:", "  name: seq"].join("\n");
    const pos = at(text, "Test.Sequence");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents).toContain("Test.Sequence");
    expect(hover?.contents).toContain("Telo.Task");
    expect(hover?.contents).toContain("An ordered run of steps.");
  });

  it("renders a field description on a prop key", () => {
    const text = ["kind: Test.Sequence", "metadata:", "  name: seq", "host: example.com"].join("\n");
    const pos = at(text, "host");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents).toContain("Hostname to bind.");
    expect(hover?.contents).toContain("string");
  });

  it("renders enum + default on a field value", () => {
    const text = ["kind: Test.Sequence", "metadata:", "  name: seq", "mode: safe"].join("\n");
    const pos = at(text, "safe");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents).toContain("`fast`");
    expect(hover?.contents).toContain("Default:");
  });

  it("falls back to structural docs for a root key with no schema", () => {
    const text = ["kind: Test.Sequence", "imports:", "  Foo: std/foo@1.0.0"].join("\n");
    const pos = at(text, "imports");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents).toContain("Dependency map");
  });

  it("renders a role named by extends with its roster entry's description", () => {
    const text = ["kind: Telo.Definition", "metadata:", "  name: Thing", "extends: Telo.Service"].join("\n");
    const pos = at(text, "Telo.Service");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents).toContain(roleDescription("Telo.Service")!);
  });

  it("does not describe a role no author may extend as if it were one", () => {
    const text = ["kind: Telo.Definition", "metadata:", "  name: Thing", "extends: Telo.Template"].join("\n");
    const pos = at(text, "Telo.Template");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents ?? "").not.toContain(roleDescription("Telo.Template")!);
  });

  it("renders the reference line for a structured kind-list slot", () => {
    const text = ["kind: Test.Sequence", "metadata:", "  name: seq", "target: !ref x"].join("\n");
    const pos = at(text, "target");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents).toContain("The body to dispatch.");
    expect(hover?.contents).toContain("Telo.Operation");
    expect(hover?.contents).toContain("Telo.Task");
  });

  it("renders the reference line for a legacy bare-string slot", () => {
    const text = ["kind: Test.Sequence", "metadata:", "  name: seq", "legacy: !ref x"].join("\n");
    const pos = at(text, "legacy");
    const hover = buildHover(text, pos.line, pos.character, registry);
    expect(hover?.contents).toContain("Telo.Operation");
  });

  it("returns undefined off any known symbol", () => {
    const text = ["kind: Test.Sequence", "metadata:", "  name: seq"].join("\n");
    const pos = at(text, "seq");
    // `name` under metadata has no schema field and isn't a structural root key.
    expect(buildHover(text, pos.line, pos.character, registry)).toBeUndefined();
  });

  it("lists the codes a step's retry re-attempts, and never does, for the call it makes", () => {
    const sends = new AnalysisRegistry();
    sends.registerModuleIdentity("std", "test-module");
    sends.registerImport("Test", "test-module", ["Send", "Read"]);
    sends.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Send", module: "test-module" },
      extends: "Telo.Operation",
      throws: {
        codes: {
          ERR_SEND_REFUSED: { description: "Refused for good." },
          ERR_SEND_NOT_SENT: { retryable: true, description: "Nothing left." },
        },
      },
      schema: { type: "object", "x-telo-violates-zone": { repeated: "a send cannot be taken back" } },
    } as unknown as ResourceDefinition);
    sends.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Read", module: "test-module" },
      extends: "Telo.Operation",
      throws: { codes: { ERR_READ_AWAY: { description: "No answer." }, ERR_READ_REFUSED: { retryable: false, description: "Never read." } } },
      schema: { type: "object" },
    } as unknown as ResourceDefinition);

    const step = (kind: string) =>
      ["targets:", "  - name: notify", "    invoke:", `      kind: ${kind}`, "    retry: { attempts: 3 }"].join("\n");
    const send = step("Test.Send");
    const sendPos = at(send, "retry");
    const hover = buildHover(send, sendPos.line, sendPos.character, sends);
    expect(hover?.contents).toContain("`ERR_SEND_NOT_SENT`");
    expect(hover?.contents).not.toContain("ERR_SEND_REFUSED");

    const read = step("Test.Read");
    const readPos = at(read, "retry");
    const never = buildHover(read, readPos.line, readPos.character, sends);
    expect(never?.contents).toContain("No retry repeats it");
    expect(never?.contents).toContain("`ERR_READ_REFUSED`");
    expect(never?.contents).not.toContain("ERR_READ_AWAY");
  });

  it("lists the codes a consumer's policy field re-attempts for its slot's target", () => {
    const registry = new AnalysisRegistry();
    registry.registerModuleIdentity("std", "test-module");
    registry.registerImport("Test", "test-module", ["Send", "Worker"]);
    registry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Send", module: "test-module" },
      extends: "Telo.Operation",
      throws: { codes: { ERR_SEND_NOT_SENT: { retryable: true, description: "Nothing left." } } },
      schema: { type: "object", "x-telo-violates-zone": { repeated: "a send cannot be taken back" } },
    } as unknown as ResourceDefinition);
    registry.registerDefinition({
      kind: "Telo.Definition",
      metadata: { name: "Worker", module: "test-module" },
      extends: "Telo.Service",
      schema: {
        type: "object",
        properties: {
          invoke: { "x-telo-ref": { kind: "Telo.Executable", use: "trigger.inbound" } },
          retry: {
            type: "object",
            description: "How a failed call is repeated.",
            "x-telo-retry-for": { slot: "/invoke", honorsRetryable: true },
          },
        },
      },
    } as unknown as ResourceDefinition);

    const worker = ["kind: Test.Worker", "metadata:", "  name: w", "retry: { attempts: 3 }", "invoke:", "  kind: Test.Send"].join("\n");
    const pos = at(worker, "retry");
    const hover = buildHover(worker, pos.line, pos.character, registry);
    expect(hover?.contents).toContain("`ERR_SEND_NOT_SENT`");
    expect(hover?.contents).toContain("`invoke`");
    // The field's own description comes first, then the codes its policy repeats.
    const text = hover?.contents as string;
    expect(text).toContain("How a failed call is repeated.");
    expect(text.indexOf("How a failed call is repeated.")).toBeLessThan(text.indexOf("`ERR_SEND_NOT_SENT`"));
  });
});
