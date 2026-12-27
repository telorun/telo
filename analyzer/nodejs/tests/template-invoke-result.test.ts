import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { DiagnosticSeverity } from "../src/types.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

// A concrete invocable kind whose outputType narrows what `result` CEL can read.
const echoKind: ResourceManifest = {
  kind: "Telo.Definition",
  metadata: { name: "Echo", module: "echo" },
  extends: "Telo.Operation",
  outputType: {
    type: "object",
    additionalProperties: false,
    properties: { raw: { type: "string" } },
    required: ["raw"],
  },
  schema: { type: "object", additionalProperties: true },
} as unknown as ResourceManifest;

// An abstract whose outputType the wrapping definition must satisfy via `result:`.
const reshaperAbstract: ResourceManifest = {
  kind: "Telo.Abstract",
  metadata: { name: "Token", module: "auth" },
  outputType: {
    type: "object",
    additionalProperties: false,
    required: ["token"],
    properties: { token: { type: "string" } },
  },
} as unknown as ResourceManifest;

const authImport: ResourceManifest = {
  kind: "Telo.Import",
  metadata: { name: "Auth", resolvedModule: "auth" },
  source: "auth",
} as unknown as ResourceManifest;

function makeInvokeReshaper(result: Record<string, unknown>): ResourceManifest {
  return {
    kind: "Telo.Definition",
    metadata: { name: "Wrap", module: "wrap" },
    extends: "Auth.Token",
    schema: { type: "object", additionalProperties: true },
    resources: [{ kind: "echo.Echo", metadata: { name: "src" } }],
    invoke: { __tagged: true, engine: "ref", source: "src" },
    inputs: {},
    result,
  } as unknown as ResourceManifest;
}

/** A kind handing on its entry's answer, each side's output written per case. */
function handsOn(slot: "invoke" | "provide", contract: Record<string, unknown>, answer: Record<string, unknown>) {
  const role = slot === "invoke" ? "Telo.Operation" : "Telo.Provider";
  const documents = [
    { kind: "Telo.Import", metadata: { name: "Auth", resolvedModule: "auth" }, source: "auth" },
    { kind: "Telo.Abstract", metadata: { name: "Token", module: "auth" }, extends: role, outputType: contract },
    {
      kind: "Telo.Definition",
      metadata: { name: "Echo", module: "echo" },
      extends: "Telo.Operation",
      outputType: answer,
      schema: { type: "object", additionalProperties: true },
    },
    {
      kind: "Telo.Definition",
      metadata: { name: "Wrap" },
      extends: "Auth.Token",
      schema: { type: "object" },
      resources: [{ kind: "echo.Echo", metadata: { name: "src" } }],
      [slot]: { __tagged: true, engine: "ref", source: "src" },
    },
  ] as unknown as ResourceManifest[];
  return new StaticAnalyzer()
    .analyze(withSyntheticPositions(documents))
    .filter((d) => d.code === "TEMPLATE_TARGET_MISMATCH")
    .map((d) => ({ path: (d.data as { path?: string }).path, message: d.message }));
}

describe("Telo.Definition: a dispatch target's answer handed on with no `result:`", () => {
  const contract = {
    type: "object",
    additionalProperties: false,
    required: ["token"],
    properties: { token: { type: "string" }, ttl: { type: "integer" }, scope: { type: "string", default: "all" } },
  };
  const answering = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required });
  const refused = (conflict: string, slot = "invoke") => [
    {
      path: slot,
      message:
        `Telo.Definition/Wrap: ${slot} hands on the answer of echo.Echo 'src', which does not satisfy Auth.Token (auth.Token)'s contract: ` +
        `${conflict}. Write 'result:' to map it onto the contract.`,
    },
  ];

  it.each([
    ["a member the contract requires that the target never declares", answering({ raw: { type: "string" } }, []), "/token: required by the contract but missing from the answer of 'src'"],
    ["a member always present that the contract does not allow", answering({ token: { type: "string" }, more: {} }, ["token", "more"]), "/more: always present in the answer of 'src' but not allowed by the contract"],
  ])("refuses %s", (_case, answer, conflict) => {
    expect(handsOn("invoke", contract, answer)).toEqual(refused(conflict));
  });

  it("reports nothing for what the target only may answer, nor for a target declaring no members", () => {
    expect(handsOn("invoke", contract, answering({ token: { type: "string" }, more: {}, ttl: { type: "string" } }, []))).toEqual([]);
    expect(handsOn("invoke", contract, { type: "object" })).toEqual([]);
  });

  it("does not ask the target for a required member the contract gives a default", () => {
    const defaulted = { ...contract, required: ["token", "scope"] };
    expect(handsOn("invoke", defaulted, answering({ token: { type: "string" } }, ["token"]))).toEqual([]);
  });

  it("holds a provider's target at `provide`", () => {
    expect(handsOn("provide", contract, answering({}, []))).toEqual(
      refused("/token: required by the contract but missing from the answer of 'src'", "provide"),
    );
  });
});

/** A kind over an entry of kind `echo.Echo`, each side's inputs written per
 *  case, with the fields `written` beside its `invoke:`. */
function handsInputsOn(contract: Record<string, unknown> | undefined, taken: Record<string, unknown>, written: Record<string, unknown> = {}) {
  const documents = [
    { kind: "Telo.Import", metadata: { name: "Auth", resolvedModule: "auth" }, source: "auth" },
    { kind: "Telo.Abstract", metadata: { name: "Pane", module: "auth" }, extends: "Telo.Operation", ...(contract ? { inputType: contract } : {}), outputType: { type: "object", required: ["text"], properties: { text: {} } } },
    { kind: "Telo.Definition", metadata: { name: "Echo", module: "echo" }, extends: "Telo.Operation", inputType: taken, schema: { type: "object", additionalProperties: true } },
    {
      kind: "Telo.Definition",
      metadata: { name: "Wrap" },
      extends: "Auth.Pane",
      schema: { type: "object" },
      resources: [{ kind: "echo.Echo", metadata: { name: "src" } }],
      invoke: { __tagged: true, engine: "ref", source: "src" },
      ...written,
    },
  ] as unknown as ResourceManifest[];
  return new StaticAnalyzer()
    .analyze(withSyntheticPositions(documents))
    .filter((d) => d.code === "TEMPLATE_TARGET_MISMATCH")
    .map((d) => ({ path: (d.data as { path?: string }).path, message: d.message }));
}

describe("Telo.Definition: a caller's inputs handed on with no `inputs:`", () => {
  const contract = {
    type: "object",
    required: ["roots"],
    properties: { roots: { type: "string" }, request: { type: "object" }, label: { type: "string", default: "none" } },
  };
  const taking = (properties: Record<string, unknown>, closed: boolean, required: string[] = []) => ({
    type: "object",
    required,
    properties,
    ...(closed ? { additionalProperties: false } : {}),
  });
  const refusal = (conflicts: string) =>
    "invoke hands the inputs Auth.Pane (auth.Pane)'s contract admits on to echo.Echo 'src', which does not take them all: " +
    `${conflicts}. Write 'inputs:' with the members 'src' takes, or dispatch to a target that takes them.`;
  const refused = (message: string) => [{ path: "invoke", message: `Telo.Definition/Wrap: ${message}` }];

  it("refuses an optional member the kind names that a closed target does not", () => {
    expect(handsInputsOn(contract, taking({ roots: {}, label: {} }, true))).toEqual(
      refused(refusal("/request: named in what the kind takes but not allowed by 'src'")),
    );
  });

  it("names every other conflict beside it: a member the target requires that a caller may leave out or cannot pass, and another type", () => {
    const taken = taking({ roots: { type: "string" }, request: {}, label: { type: "integer" }, page: {}, size: { default: 10 } }, true, ["request", "label", "page", "size"]);
    expect(handsInputsOn(contract, taken)).toEqual(
      refused(
        refusal(
          "/request: required by 'src' but optional in what the kind takes; " +
            "/label: type mismatch — what the kind takes is 'string', 'src' expects 'integer'; " +
            "/page: required by 'src' but missing from what the kind takes",
        ),
      ),
    );
  });

  it("reports nothing for an open target, for written `inputs:`, nor for a kind whose contract names no inputs", () => {
    const closed = taking({ roots: {} }, true);
    expect(handsInputsOn(contract, taking({ roots: {} }, false))).toEqual([]);
    expect(handsInputsOn(contract, closed, { inputs: { roots: { __tagged: true, engine: "cel", source: "inputs.roots" } } })).toEqual([]);
    expect(handsInputsOn(undefined, closed)).toEqual([]);
  });

  it("reports nothing where a union target's alternatives take every input between them", () => {
    const given = { type: "object", properties: { roots: { type: "string" } } };
    const union = { type: "object", anyOf: [{ required: ["roots"] }, { properties: { roots: false } }] };
    expect(handsInputsOn(given, union)).toEqual([]);
    expect(handsInputsOn(given, { ...union, anyOf: [{ required: ["roots"] }, { required: ["page"] }] })).toHaveLength(1);
  });

  it("joins the answer's conflict in the one finding of the `invoke`", () => {
    const documents = handsInputsOn(contract, { ...taking({ roots: {}, label: {} }, true) }, {
      resources: [{ kind: "echo.Echo", metadata: { name: "src" }, outputType: { type: "object", properties: { raw: {} } } }],
    });
    expect(documents).toEqual(
      refused(
        "invoke hands on the answer of echo.Echo 'src', which does not satisfy Auth.Pane (auth.Pane)'s contract: " +
          "/text: required by the contract but missing from the answer of 'src'. Write 'result:' to map it onto the contract. " +
          refusal("/request: named in what the kind takes but not allowed by 'src'"),
      ),
    );
  });
});

describe("Telo.Definition: top-level `result:` on `invoke:` template targets", () => {
  it("accepts a result that satisfies the abstract's outputType", () => {
    const def = makeInvokeReshaper({ token: { __tagged: true, engine: "interpolate", source: "bearer ${{ result.raw }}" } });
    const diagnostics = new StaticAnalyzer().analyze(withSyntheticPositions([
      authImport,
      reshaperAbstract,
      echoKind,
      def,
    ]));
    const violations = diagnostics.filter(
      (d) => d.code === "TEMPLATE_TARGET_MISMATCH" || d.code === "CEL_UNKNOWN_FIELD",
    );
    expect(violations).toEqual([]);
  });

  it("rejects CEL access to fields not on the invoke target's outputType", () => {
    const def = makeInvokeReshaper({ token: { __tagged: true, engine: "interpolate", source: "bearer ${{ result.bogus }}" } });
    const diagnostics = new StaticAnalyzer().analyze(withSyntheticPositions([
      authImport,
      reshaperAbstract,
      echoKind,
      def,
    ]));
    const unknown = diagnostics.filter((d) => d.code === "CEL_UNKNOWN_FIELD");
    expect(unknown.length).toBeGreaterThanOrEqual(1);
    expect(unknown[0].severity).toBe(DiagnosticSeverity.Error);
    expect(unknown[0].message).toContain("result.bogus");
  });

  it("rejects a result missing a required property of the abstract's outputType", () => {
    const def = makeInvokeReshaper({ other: { __tagged: true, engine: "cel", source: "result.raw" } });
    const diagnostics = new StaticAnalyzer().analyze(withSyntheticPositions([
      authImport,
      reshaperAbstract,
      echoKind,
      def,
    ]));
    const violations = diagnostics.filter((d) => d.code === "TEMPLATE_TARGET_MISMATCH");
    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations[0].message).toContain("Auth.Token");
  });
});
