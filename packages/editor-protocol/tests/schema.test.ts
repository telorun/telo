import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TeloMethod } from "../src/index.js";

const schema = JSON.parse(
  readFileSync(new URL("../editor-protocol-schema.json", import.meta.url), "utf8"),
);

describe("editor-protocol-schema.json", () => {
  // The schema is the contract for a host that cannot read the TypeScript, so it
  // must name every method the TypeScript does and compile as JSON Schema.
  it("covers every method and compiles", () => {
    expect(Object.keys(schema["x-telo-methods"]).sort()).toEqual(Object.values(TeloMethod).sort());
    const ajv = new Ajv({ strict: false });
    ajv.addSchema(schema);
    for (const { params, result } of Object.values(
      schema["x-telo-methods"] as Record<string, { params: string; result?: string }>,
    )) {
      for (const ref of [params, result].filter((r): r is string => r !== undefined)) {
        expect(ajv.getSchema(`${schema.$id}${ref}`), ref).toBeTypeOf("function");
      }
    }
  });

  it("states what a port's write sites are written with", () => {
    const ajv = new Ajv({ strict: false });
    ajv.addSchema(schema);
    const port = ajv.getSchema(`${schema.$id}#/$defs/GraphPort`)!;
    const written = {
      slot: "navigation.items[].page",
      refs: ["Acme.Page"],
      capabilities: ["Telo.Invocable"],
      array: true,
      class: "shape",
      slots: [{ path: "trigger.run", members: [{ path: "trigger.mode", value: "auto" }] }],
      addPath: "navigation.items[2].page",
      addMembers: [{ path: "navigation.items[2].type", value: "page" }],
      addAlternatives: [
        { path: "navigation.items[2].invoke", refs: ["Telo.Executable"], members: [{ path: "navigation.items[2].type", value: "step" }] },
      ],
    };
    expect(port(written), JSON.stringify(port.errors)).toBe(true);
    expect(port({ ...written, addMembers: [{ value: "page" }] })).toBe(false);
    expect(port({ ...written, addAlternatives: [{ path: "navigation.items[2].invoke" }] })).toBe(false);
    expect(port({ ...written, slots: [{ path: "trigger.run", members: [{ path: "trigger.mode" }] }] })).toBe(false);
  });

  it("states where a list's empty entry is written, or that none is valid", () => {
    const ajv = new Ajv({ strict: false });
    ajv.addSchema(schema);
    const node = ajv.getSchema(`${schema.$id}#/$defs/GraphNode`)!;
    const written = { id: "n", kind: "Acme.Menu", name: "menu", ownership: "named", ports: [], rows: [] };
    const entry = { path: "checks[0]", members: [{ path: "checks[0]", value: { level: "warn" } }] };
    const withEntry = { ...written, rowArrays: [{ field: "checks", kind: "entry", addEntry: entry }] };
    expect(node(withEntry), JSON.stringify(node.errors)).toBe(true);
    expect(node({ ...written, rowArrays: [{ field: "steps", kind: "step", addEntry: null }] })).toBe(true);
    expect(node({ ...written, rowArrays: [{ field: "checks", kind: "entry", addEntry: { path: "checks[0]" } }] })).toBe(false);
  });

  it("states a list's new entries, on a row array and on a row's branch list", () => {
    const ajv = new Ajv({ strict: false });
    ajv.addSchema(schema);
    const node = ajv.getSchema(`${schema.$id}#/$defs/GraphNode`)!;
    const entry = {
      path: "steps[1]",
      members: [{ path: "steps[1]", value: { name: "step2", if: null, then: [] } }],
      variant: "if+then",
      variantLabel: "if/then/else",
      unfilled: ["steps[1].if"],
    };
    const row = { id: "r", kind: "step", path: "steps[0]", array: "steps", index: 0, depth: 0 };
    const written = {
      id: "n",
      kind: "Acme.Flow",
      name: "flow",
      ownership: "named",
      ports: [],
      rows: [{ ...row, branches: [{ path: "steps[0].then", empty: true, addEntries: [entry] }] }],
      rowArrays: [{ field: "steps", kind: "step", addEntries: [entry] }],
    };
    expect(node(written), JSON.stringify(node.errors)).toBe(true);
    const withoutUnfilled = { path: entry.path, members: entry.members };
    expect(node({ ...written, rowArrays: [{ field: "steps", kind: "step", addEntries: [withoutUnfilled] }] })).toBe(false);
  });

  it("states what a kind's new declaration is written with, beside its schema", () => {
    const ajv = new Ajv({ strict: false });
    ajv.addSchema(schema);
    const result = ajv.getSchema(`${schema.$id}#/$defs/KindSchemaResult`)!;
    const answer = { kind: "Acme.Flow", digest: "sha256-x", schema: { type: "object" } };
    expect(result(answer), JSON.stringify(result.errors)).toBe(true);
    expect(result({ ...answer, newDeclaration: { steps: [] } }), JSON.stringify(result.errors)).toBe(true);
    expect(result({ ...answer, newDeclaration: [] })).toBe(false);
  });

  it("marks a built-in kind of the module graph", () => {
    const ajv = new Ajv({ strict: false });
    ajv.addSchema(schema);
    const kind = ajv.getSchema(`${schema.$id}#/$defs/GraphKind`)!;
    const sequence = { id: "Telo.Sequence", name: "Sequence", module: "Telo", abstract: false, instances: [], template: false, own: false };
    expect(kind({ ...sequence, builtin: true }), JSON.stringify(kind.errors)).toBe(true);
    expect(kind({ ...sequence, builtin: false })).toBe(false);
  });
});
