import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { unsuppliedFunctionReason, type CelEnvironmentShape } from "../src/cel-environment-document.js";
import { delegatedBindingOf, delegatedFields, delegatedProblems, withDelegatedBindings } from "../src/delegated-binding.js";
import { celEvalSites } from "../src/eval-paths.js";

/** What a delegated field is handed over as, and the judgement its host makes. */

const cel = (source: string) => makeTaggedSentinel("cel", source);
const text = (source: string) => makeTaggedSentinel("interpolate", source);

const PAINTER: CelEnvironmentShape = { name: "Acme.Painter", libraries: { json: 1 }, context: { clock: {} } };

const sites = celEvalSites({
  type: "object",
  properties: {
    cell: {
      "x-telo-eval": { mode: "delegated", environment: "Acme.Painter" },
      "x-telo-context": {
        type: "object",
        properties: { row: { "x-telo-context-eval": "delegated" }, inputs: {}, stamp: { "x-telo-context-eval": "compile" } },
      },
    },
  },
});

const problems = (value: unknown, writing = {}) =>
  delegatedProblems(delegatedFields({ kind: "Acme.Cell", cell: value }, sites)[0]!, PAINTER, writing).map((p) => [p.code, p.path]);

describe("the delivered shape", () => {
  it("is an expression in canonical source with its chain, variables written in, or the value whole", () => {
    const writing = { variables: { max: 3n, label: "a" }, locate: (path: string) => ({ module: "App", file: "telo.yaml", line: 1, column: path.length }) };
    expect(delegatedBindingOf(cel("row.id"), "cell", writing)).toEqual({
      expression: "row.id",
      location: { module: "App", file: "telo.yaml", line: 1, column: 4 },
      chain: { root: "row", path: ["id"] },
    });
    expect(delegatedBindingOf(cel("row.n<variables.max"), "cell", { variables: { max: 3n } })).toEqual({ expression: "row.n < 3" });
    expect(delegatedBindingOf(cel("1 + 1"), "cell")).toEqual({ expression: "1 + 1" });
    expect(delegatedBindingOf(cel("variables.max"), "cell", { variables: { max: 3n } })).toEqual({ expression: "3" });
    expect(delegatedBindingOf({ root: "row", path: [] }, "cell")).toEqual({ value: { root: "row", path: [] } });
    expect(delegatedBindingOf(null, "cell")).toEqual({ value: null });
  });

  it("writes an interpolation as the CEL it means", () => {
    expect(delegatedBindingOf(text("Hi ${{ row.name }}!"), "cell")).toEqual({ expression: '"Hi " + string(row.name) + "!"' });
    expect(delegatedBindingOf(text("${{ row.name }}"), "cell")).toEqual({ expression: "string(row.name)" });
  });

  it("opens a map or a list only where it holds an expression", () => {
    expect(delegatedBindingOf({ a: [cel("row.id"), 1], b: { c: 2 } }, "cell")).toEqual({
      map: {
        a: { list: [{ expression: "row.id", chain: { root: "row", path: ["id"] } }, { value: 1 }] },
        b: { value: { c: 2 } },
      },
    });
  });

  it("replaces the field alone, leaving what the author wrote", () => {
    const resource = { kind: "Acme.Cell", cell: cel("row.id"), other: 1 };
    const out = withDelegatedBindings(resource, delegatedFields(resource, sites));
    expect(out).toEqual({ kind: "Acme.Cell", cell: { expression: "row.id", chain: { root: "row", path: ["id"] } }, other: 1 });
    expect(resource.cell).toEqual(cel("row.id"));
  });
});

describe("the judgement at creation", () => {
  it("accepts what the field's regions, its environment and variables hold", () => {
    expect(problems(cel("row.items.exists(x, x == clock) && json(row) != variables.a"), { variables: { a: "b" } })).toEqual([]);
  });

  it("refuses kernel state, a binding of another mode and a variable with no literal, at the leaf", () => {
    expect(problems({ a: [cel("inputs.x + stamp")], b: cel("secrets.k") })).toEqual([
      ["CEL_UNKNOWN_IDENTIFIER", "cell.a[0]"],
      ["CEL_UNKNOWN_IDENTIFIER", "cell.a[0]"],
      ["CEL_UNKNOWN_IDENTIFIER", "cell.b"],
    ]);
    expect(problems(cel("variables.handle"), { variables: { handle: Symbol("x") } })).toEqual([["CEL_UNKNOWN_IDENTIFIER", "cell"]]);
  });

  it("reads a variable by the path it names, refusing the whole and a name the module does not declare", () => {
    const variables = { o: { a: 1n, b: "secret" } };
    const declaredVariables = new Set(["o", "x"]);
    expect(problems(cel("variables.o.a + 1"), { variables, declaredVariables })).toEqual([]);
    expect(problems(cel("has(variables.x) ? variables.x : 'd'"), { variables, declaredVariables })).toEqual([]);
    expect(problems(cel("variables.y"), { variables, declaredVariables })).toEqual([["CEL_UNKNOWN_IDENTIFIER", "cell"]]);
    for (const whole of ["variables", "variables[row.k]", "size(variables)"]) {
      expect(problems(cel(whole), { variables, declaredVariables }), whole).toEqual([["CEL_UNKNOWN_IDENTIFIER", "cell"]]);
    }
    expect(delegatedBindingOf(cel("variables.o[row.k]"), "cell", { variables, declaredVariables })).toEqual({
      expression: '{"a": 1, "b": "secret"}[row.k]',
    });
  });

  it("refuses a module's function and one its environment does not supply", () => {
    expect(problems(cel("Self.check(row)"), { moduleNames: new Set(["Self"]) })).toEqual([["FUNCTION_CALL_UNBOUND", "cell"]]);
    expect(problems(text("${{ sha256(row.id) }}"))).toEqual([["FUNCTION_CALL_UNBOUND", "cell"]]);
  });
});

describe("a function added to a library later", () => {
  const entries = [
    { name: "sha256", deterministic: true, hostBacked: true, library: { name: "hashing", version: 1 } },
    { name: "sha384", deterministic: true, hostBacked: true, library: { name: "hashing", version: 2 } },
  ];
  it("is not supplied by an earlier version, which the refusal names", () => {
    const at = (version: number) => ({ ...PAINTER, libraries: { hashing: version } });
    expect(unsuppliedFunctionReason("sha384", at(2), entries)).toBeUndefined();
    expect(unsuppliedFunctionReason("sha384", at(1), entries)).toBe(
      "`sha384` belongs to the `hashing` library from version 2, and `Acme.Painter` supplies version 1",
    );
  });
});
