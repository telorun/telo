import { collectFilePositions } from "../src/diagnostic-location.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { AnalysisDiagnostic, ManifestSource } from "../src/types.js";
import { resolveContractValueSchemas, type ValueSchemaHost } from "../src/value-schema-slot.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/**
 * Caller data typed where it is read: `x-telo-value-schema-from` inside an
 * `inputType`, naming the type field a reader of that data declares. The
 * fixture kinds are the whole mechanism — nothing in the analyzer names them.
 */

const TYPE_FIELD = { "x-telo-ref": { kind: "Telo.Type", use: "schema" } };

/** Declares the type of the caller data it reads. */
const READER = {
  kind: "Telo.Definition",
  metadata: { name: "Reader", module: "test-fx" },
  extends: "Telo.Provider",
  schema: { type: "object", properties: { contextType: TYPE_FIELD } },
} as unknown as ResourceDefinition;

const contextInput = (from: unknown) => ({
  kind: "Telo.JsonSchema",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      context: { type: "object", default: {}, "x-telo-value-schema-from": from },
    },
  },
});

/** Its `context` input is whatever its own `contextType` declares. */
const TYPED = {
  kind: "Telo.Definition",
  metadata: { name: "Typed", module: "test-fx" },
  extends: "Telo.Operation",
  schema: { type: "object", properties: { contextType: TYPE_FIELD } },
  inputType: contextInput("contextType"),
} as unknown as ResourceDefinition;

/** Its `context` input is what every reader it holds declares. */
const CALLER = {
  kind: "Telo.Definition",
  metadata: { name: "Caller", module: "test-fx" },
  extends: "Telo.Operation",
  schema: {
    type: "object",
    properties: {
      readers: {
        type: "array",
        items: { "x-telo-ref": { kind: "test-fx.Reader", use: "dependency" } },
      },
    },
  },
  inputType: contextInput("/readers/*/contextType"),
} as unknown as ResourceDefinition;

const HOST = {
  kind: "Telo.Definition",
  metadata: { name: "Host", module: "test-fx" },
  extends: "Telo.Mount",
  schema: {
    type: "object",
    properties: {
      target: { "x-telo-ref": { kind: "Telo.Executable", use: "trigger.inbound", inputs: "/inputs" } },
      inputs: { type: "object", additionalProperties: true, "x-telo-eval": "runtime" },
    },
  },
} as unknown as ResourceDefinition;

const requires = (key: string) => ({
  kind: "Telo.JsonSchema",
  schema: { type: "object", required: [key], properties: { [key]: { type: "string" } } },
});

const app = (name: string, kind: string, body: Record<string, unknown>): ResourceManifest =>
  ({ kind, metadata: { name, module: "app" }, ...body }) as unknown as ResourceManifest;

/** A `!ref` to the resource `target` names, as an author writes it. */
const refTo = (target: { kind: string; name: string }) => makeTaggedSentinel("ref", target.name);

const call = (target: { kind: string; name: string }, inputs: Record<string, unknown>) =>
  app("host", "Fx.Host", { target: refTo(target), inputs });

function analyze(
  resources: ResourceManifest[],
  definitions: ResourceDefinition[] = [READER, TYPED, CALLER, HOST],
): AnalysisDiagnostic[] {
  const registry = new AnalysisRegistry();
  registry.registerModuleIdentity("std", "test-fx");
  registry.registerModuleIdentity("std", "app");
  registry.registerImport("Fx", "test-fx", definitions.map((d) => d.metadata.name as string));
  for (const definition of definitions) registry.registerDefinition(definition);
  const root = { kind: "Telo.Application", metadata: { name: "App" } } as unknown as ResourceManifest;
  return new StaticAnalyzer().analyze(withSyntheticPositions([root, ...resources]), undefined, registry);
}

const mismatches = (diagnostics: AnalysisDiagnostic[]) =>
  diagnostics.filter((d) => d.code === "CONTRACT_INPUTS_MISMATCH");

describe("x-telo-value-schema-from inside a contract", () => {
  it("holds an omitted input, filled with its default, to the type the target declares", () => {
    const typed = app("typed", "Fx.Typed", { contextType: requires("turnId") });
    const found = mismatches(analyze([typed, call({ kind: "Fx.Typed", name: "typed" }, {})]));
    expect(found.map((d) => d.data?.path)).toEqual(["inputs"]);
    expect(found[0]!.message).toContain("turnId");
  });

  it("combines every type a `*` pointer reaches across references", () => {
    const readers = [
      app("turns", "Fx.Reader", { contextType: requires("turnId") }),
      app("sessions", "Fx.Reader", { contextType: requires("sessionId") }),
      app("untyped", "Fx.Reader", {}),
    ];
    const caller = app("caller", "Fx.Caller", {
      readers: readers.map((r) => makeTaggedSentinel("ref", r.metadata.name as string)),
    });
    const target = { kind: "Fx.Caller", name: "caller" };

    const partial = mismatches(
      analyze([...readers, caller, call(target, { context: { turnId: "t1" } })]),
    );
    expect(partial.map((d) => d.data?.path)).toEqual(["inputs.context"]);
    expect(partial[0]!.message).toContain("sessionId");

    expect(
      mismatches(
        analyze([...readers, caller, call(target, { context: { turnId: "t1", sessionId: "s1" } })]),
      ),
    ).toEqual([]);
  });

  it("combines every type a `*` pointer reaches over a map's values, and an absent map asks for none", () => {
    const mapped = {
      ...CALLER,
      metadata: { name: "Mapped", module: "test-fx" },
      schema: {
        type: "object",
        properties: { named: { type: "object", additionalProperties: CALLER.schema.properties.readers.items } },
      },
      inputType: contextInput("/named/*/contextType"),
    } as unknown as ResourceDefinition;
    const missing = (body: Record<string, unknown>) =>
      mismatches(
        analyze(
          [
            app("turns", "Fx.Reader", { contextType: requires("turnId") }),
            app("mapped", "Fx.Mapped", body),
            call({ kind: "Fx.Mapped", name: "mapped" }, { context: { other: 1 } }),
          ],
          [READER, HOST, mapped],
        ),
      ).map((d) => /required property '(\w+)'/.exec(d.message)?.[1]);

    expect(
      missing({
        named: {
          "by-name": makeTaggedSentinel("ref", "turns"),
          inline: { kind: "Fx.Reader", contextType: requires("sessionId") },
          untyped: { kind: "Fx.Reader" },
        },
      }).sort(),
    ).toEqual(["sessionId", "turnId"]);
    expect(missing({})).toEqual([]);
  });

  it("leaves the node unconstrained when the location reaches no type", () => {
    const caller = app("caller", "Fx.Caller", {
      readers: [makeTaggedSentinel("ref", "untyped")],
    });
    expect(
      mismatches(
        analyze([
          app("untyped", "Fx.Reader", {}),
          caller,
          call({ kind: "Fx.Caller", name: "caller" }, { context: { anything: 1 } }),
        ]),
      ),
    ).toEqual([]);
  });

  it("refuses a location the kind's schema cannot reach", () => {
    const misnamed = {
      ...CALLER,
      metadata: { name: "Misnamed", module: "App" },
      inputType: contextInput("/reader/*/contextType"),
    } as unknown as ResourceDefinition;
    const found = analyze([misnamed as unknown as ResourceManifest]).filter(
      (d) => d.code === "VALUE_SCHEMA_FROM_INVALID",
    );
    expect(found.map((d) => d.data?.path)).toEqual([
      "inputType.schema.properties.context.x-telo-value-schema-from",
    ]);
  });

  it("takes `*` over an object declaring value schemas, never over one of fixed members", () => {
    const over = (name: string, object: Record<string, unknown>) =>
      ({
        ...CALLER,
        metadata: { name, module: "App" },
        schema: { type: "object", properties: { readers: { type: "object", ...object } } },
      }) as unknown as ResourceManifest;
    const entry = { type: "object", properties: { contextType: TYPE_FIELD } };
    const found = analyze([
      over("Named", { additionalProperties: entry }),
      over("Patterned", { additionalProperties: false, patternProperties: { "^x-": entry } }),
      over("Fixed", { additionalProperties: false, properties: { first: entry } }),
      over("Untyped", { additionalProperties: { type: "string" } }),
      // The declaration itself is no map, whatever its root declares.
      {
        ...CALLER,
        metadata: { name: "Rooted", module: "App" },
        schema: { type: "object", patternProperties: { "^x-": entry } },
        inputType: contextInput("/*/contextType"),
      } as unknown as ResourceManifest,
    ]).filter((d) => d.code === "VALUE_SCHEMA_FROM_INVALID");
    expect(found.map((d) => d.data?.resource?.name).sort()).toEqual(["Fixed", "Rooted", "Untyped"]);
  });

  describe("a location asking under conditions", () => {
    const LISTED = {
      type: "object",
      additionalProperties: {
        type: "object",
        properties: {
          reader: { "x-telo-ref": { kind: "test-fx.Group", use: "dependency" } },
          only: { type: "array", items: { type: "string" } },
          open: { type: "boolean", default: true },
        },
      },
    };
    /** Names readers, each with a type of its own and readers below it. */
    const group = (from: unknown, name = "Group") =>
      ({
        kind: "Telo.Definition",
        metadata: { name, module: "test-fx" },
        extends: "Telo.Operation",
        schema: { type: "object", properties: { contextType: TYPE_FIELD, depth: { type: "integer" }, listed: LISTED } },
        inputType: contextInput(from),
      }) as unknown as ResourceDefinition;
    const BELOW = "/listed/*/reader/listed/*/reader/contextType";
    const asks = (key: string, listed?: Record<string, unknown>) => ({
      kind: "Fx.Group",
      contextType: requires(key),
      ...(listed ? { listed } : {}),
    });
    /** What a call of a group holding `body` is refused for, under `when`. */
    const refused = (when: unknown[], body: Record<string, unknown>) =>
      mismatches(
        analyze(
          [
            app("below", "Fx.Group", { contextType: requires("below") }),
            app("group", "Fx.Group", body),
            call({ kind: "Fx.Group", name: "group" }, { context: { other: 1 } }),
          ],
          [READER, HOST, group({ from: BELOW, when })],
        ),
      ).map((d) => d.message);
    const missing = (member: string, ...places: string[]) =>
      `Fx.Host/host: inputs at 'inputs.context' do not satisfy group's declared inputType: /context is missing required ` +
      `property '${member}'. '${member}' is asked for at ${places.map((place) => `'${place}'`).join(", ")} of group.`;
    const place = (...names: string[]) => `${names.map((name) => `listed.${name}.reader`).join(".")}.contextType`;
    const below = { first: { reader: makeTaggedSentinel("ref", "below") } };

    const DEEP = { at: "/depth", matches: { minimum: 2 }, absent: true };
    const GRANTED = { at: "/listed/*/only", matches: { contains: { const: "start" } }, absent: true };

    it("asks where every condition holds, naming each place asking", () => {
      const listed = { one: { reader: asks("own", below) }, two: { reader: asks("own", below), only: ["start"] } };
      const both = [missing("below", place("one", "first"), place("two", "first"))];
      expect(refused([DEEP, GRANTED], { listed })).toEqual(both);
      expect(refused([DEEP, GRANTED], { depth: 2, listed })).toEqual(both);
      expect(refused([DEEP, GRANTED], { depth: 1, listed })).toEqual([]);
    });

    it("reads a shared `*` as the element the location stands on", () => {
      const listed = { one: { reader: asks("own", below), only: ["read"] }, two: { reader: asks("own", below), only: ["start"] } };
      expect(refused([GRANTED], { listed })).toEqual([missing("below", place("two", "first"))]);
    });

    it("reads a condition in what a reference on the way names", () => {
      const granted = { at: "/listed/*/reader/listed/*/only", matches: { contains: { const: "start" } }, absent: false };
      const at = (only: string[]) => ({ one: { reader: asks("own", { first: { ...below.first, only } }) } });
      expect(refused([granted], { listed: at(["start"]) })).toEqual([missing("below", place("one", "first"))]);
      expect(refused([granted], { listed: at(["read"]) })).toEqual([]);
    });

    it("reads the default its kind declares where the value is left out", () => {
      const open = { at: "/listed/*/open", matches: { const: true }, absent: false };
      const listed = { one: { reader: asks("own", below) }, two: { reader: asks("own", below), open: false } };
      expect(refused([open], { listed })).toEqual([missing("below", place("one", "first"))]);
    });

    it("asks for nothing where a value not known yet leaves a condition open", () => {
      const computed = makeTaggedSentinel("cel", "variables.depth");
      const listed = (only?: unknown) => ({ one: { reader: asks("own", below), ...(only ? { only } : {}) } });
      expect(refused([DEEP], { depth: computed, listed: listed() })).toEqual([]);
      expect(refused([GRANTED], { listed: listed([computed]) })).toEqual([]);
      // What is known decides beside it.
      expect(refused([GRANTED], { listed: listed([computed, "start"]) })).toEqual([missing("below", place("one", "first"))]);
    });

    it("refuses a malformed `when`, and a condition reading nothing its kind declares", () => {
      const problem = (when: unknown): string | undefined => {
        const [found] = analyze([{ ...group({ from: BELOW, when }, "Judged"), metadata: { name: "Judged", module: "App" } } as unknown as ResourceManifest], [
          READER,
          group(BELOW),
        ]).filter((d) => d.code === "VALUE_SCHEMA_FROM_INVALID");
        return found?.message.replace(/^.*?x-telo-value-schema-from': /, "");
      };
      const at = (pointer: unknown) => [{ at: pointer, matches: {}, absent: true }];
      expect(problem([DEEP, GRANTED])).toBeUndefined();
      expect(problem([])).toBe("`when` is a list of at least one condition, each '{ at, matches, absent }'.");
      expect(problem([{ at: "/depth" }])).toBe("`when[0]`: 'absent' must be true or false — whether a value missing at 'at' makes the condition hold.");
      expect(problem(at("depth"))).toBe("`when[0]`: 'at' must be a JSON Pointer from the declaration's root ('/options/mode').");
      expect(problem(at("/listed/*/reader/listed/first/only"))).toBeUndefined();
      expect(problem(at("/listed/one/reader/listed/*/only"))).toContain("holds a '*' past the part it shares with `from`");
      expect(problem(at("/dept"))).toContain("`when[0]`: 'at' (`/dept`) names a place its schema declares nothing at");
      expect(problem([{ at: "/depth", matches: { type: "numeric" }, absent: true }])).toContain("must be a JSON Schema that compiles on its own");
    });
  });

  it("refuses an unreachable location on a configuration slot too", () => {
    const misnamed = {
      kind: "Telo.Definition",
      metadata: { name: "MisnamedSlot", module: "App" },
      extends: "Telo.Provider",
      schema: {
        type: "object",
        properties: {
          contextType: TYPE_FIELD,
          context: { type: "object", "x-telo-value-schema-from": "contxtType" },
        },
      },
    } as unknown as ResourceManifest;
    const found = analyze([misnamed]).filter((d) => d.code === "VALUE_SCHEMA_FROM_INVALID");
    expect(found.map((d) => d.data?.path)).toEqual([
      "schema.properties.context.x-telo-value-schema-from",
    ]);
  });

  it("holds the node to every type each listed location reaches", () => {
    const both = {
      ...CALLER,
      metadata: { name: "Both", module: "test-fx" },
      schema: {
        type: "object",
        properties: { ...CALLER.schema.properties, contextType: TYPE_FIELD },
      },
      inputType: contextInput(["/readers/*/contextType", "contextType"]),
    } as unknown as ResourceDefinition;
    const reader = app("turns", "Fx.Reader", { contextType: requires("turnId") });
    const holder = app("both", "Fx.Both", {
      readers: [makeTaggedSentinel("ref", "turns")],
      contextType: requires("sessionId"),
    });
    const target = { kind: "Fx.Both", name: "both" };
    const definitions = [READER, HOST, both];

    const found = mismatches(
      analyze([reader, holder, call(target, { context: { turnId: "t1" } })], definitions),
    );
    expect(found.map((d) => d.data?.path)).toEqual(["inputs.context"]);
    expect(found[0]!.message).toContain("sessionId");
    expect(
      mismatches(
        analyze(
          [reader, holder, call(target, { context: { turnId: "t1", sessionId: "s1" } })],
          definitions,
        ),
      ),
    ).toEqual([]);
  });

  it("refuses an empty list, and a list element that is no location, naming the element", () => {
    const listed = (name: string, from: unknown) =>
      ({
        ...CALLER,
        metadata: { name, module: "App" },
        inputType: contextInput(from),
      }) as unknown as ResourceManifest;
    const found = analyze([
      listed("EmptyList", []),
      listed("BadElement", ["/readers/*/contextType", "/readers//contextType"]),
    ]).filter((d) => d.code === "VALUE_SCHEMA_FROM_INVALID");
    expect(found.map((d) => [d.data?.resource?.name, d.data?.path])).toEqual([
      ["BadElement", "inputType.schema.properties.context.x-telo-value-schema-from"],
      ["EmptyList", "inputType.schema.properties.context.x-telo-value-schema-from"],
    ]);
    expect(found[1]!.message).toContain("names at least one location");
    expect(found[0]!.message).toContain("element 1 of the list (`/readers//contextType`)");
  });

  describe("a type field naming a shape", () => {
    const turn = (type: string) => ({
      type: "object",
      required: ["turnId"],
      properties: { turnId: { type } },
    });
    // Another module's shape of the same name, which `turnId: 42` violates.
    const elsewhere = {
      kind: "Telo.JsonSchema",
      metadata: { name: "Shape", module: "other" },
      schema: turn("string"),
    } as unknown as ResourceManifest;
    const found = (contextType: unknown, turnId: unknown) =>
      mismatches(
        analyze([
          elsewhere,
          app("typed", "Fx.Typed", { contextType }),
          call({ kind: "Fx.Typed", name: "typed" }, { context: { turnId } }),
        ]),
      ).map((d) => d.data?.path);

    it.each([
      ["an unstamped reference", { __ref: true, kind: "Telo.JsonSchema", name: "Shape" }],
      [
        "a module-scoped id whose module is absent",
        { __ref: true, kind: "Telo.JsonSchema", name: "Shape", $ref: "telo:absent/Shape" },
      ],
      ["a bare string", "Shape"],
    ])("contributes nothing for %s the holder's module does not declare", (_spelling, contextType) => {
      expect(found(contextType, "t1")).toEqual([]);
      expect(found(contextType, 42)).toEqual([]);
    });

    it("still types by an inline type, a raw schema and an id whose module is present", () => {
      const typing = {
        inline: { kind: "Telo.JsonSchema", schema: turn("string") },
        raw: turn("string"),
        presentModule: { __ref: true, kind: "Telo.JsonSchema", name: "Shape", $ref: "telo:other/Shape" },
      };
      for (const [form, contextType] of Object.entries(typing)) {
        expect([form, found(contextType, "t1")]).toEqual([form, []]);
        expect([form, found(contextType, 42)]).toEqual([form, ["inputs.context.turnId"]]);
      }
    });
  });

  const invalid = (diagnostics: AnalysisDiagnostic[]) =>
    diagnostics
      .filter((d) => d.code === "VALUE_SCHEMA_FROM_INVALID")
      .map((d) => [d.data?.resource?.name, d.data?.path]);

  it("judges a named shape's annotation against each kind that names the shape", () => {
    const shape = {
      kind: "Telo.JsonSchema",
      metadata: { name: "CallerInput", module: "App" },
      schema: {
        type: "object",
        properties: {
          context: { type: "object", "x-telo-value-schema-from": "/readers/*/contextType" },
        },
      },
    } as unknown as ResourceManifest;
    const naming = (name: string, field: string) =>
      ({
        kind: "Telo.Definition",
        metadata: { name, module: "App" },
        extends: "Telo.Operation",
        schema: { type: "object", properties: { [field]: CALLER.schema!.properties!.readers } },
        inputType: { __ref: true, kind: "Telo.JsonSchema", name: "CallerInput" },
      }) as unknown as ResourceManifest;

    expect(invalid(analyze([shape, naming("Holds", "readers"), naming("Lacks", "reader")]))).toEqual([
      ["Lacks", "inputType"],
    ]);
  });

  it("tells a property named like a data keyword from the keyword's value", () => {
    const kind = (properties: Record<string, unknown>) =>
      ({
        kind: "Telo.Definition",
        metadata: { name: "Named", module: "App" },
        extends: "Telo.Operation",
        schema: { type: "object" },
        inputType: { kind: "Telo.JsonSchema", schema: { type: "object", properties } },
      }) as unknown as ResourceManifest;
    const annotated = { type: "object", "x-telo-value-schema-from": "nowhere" };

    expect(invalid(analyze([kind({ default: annotated })]))).toEqual([
      ["Named", "inputType.schema.properties.default.x-telo-value-schema-from"],
    ]);
    expect(invalid(analyze([kind({ context: { type: "object", default: annotated } })]))).toEqual([]);
  });
});

describe("an expression at an argument a reached type declares", () => {
  const cel = (source: string) => ({ __tagged: true, engine: "cel", source });
  const path = (source: string) => ({ __tagged: true, engine: "path", source });
  const declares = (properties: Record<string, unknown>) => ({
    kind: "Telo.JsonSchema",
    schema: { type: "object", properties },
  });
  const typeErrors = (diagnostics: AnalysisDiagnostic[]) =>
    diagnostics.filter((d) => d.code === "CEL_TYPE_ERROR").map((d) => d.data?.path);

  it("is held to that type", () => {
    const typed = app("typed", "Fx.Typed", { contextType: declares({ turnId: { type: "string" } }) });
    const target = { kind: "Fx.Typed", name: "typed" };
    const calling = (turnId: unknown) => analyze([typed, call(target, { context: { turnId } })]);

    expect(typeErrors(calling(cel("1 + 1")))).toEqual(["inputs.context.turnId"]);
    expect(typeErrors(calling(cel("'a' + 'b'")))).toEqual([]);
  });

  it("is reported once where several reached types declare it and one refuses it", () => {
    const readers = [
      app("texts", "Fx.Reader", { contextType: declares({ id: { type: "string" } }) }),
      app("counts", "Fx.Reader", { contextType: declares({ id: { type: "integer" } }) }),
    ];
    const caller = app("caller", "Fx.Caller", {
      readers: readers.map((r) => makeTaggedSentinel("ref", r.metadata.name as string)),
    });
    const found = analyze([
      ...readers,
      caller,
      call({ kind: "Fx.Caller", name: "caller" }, { context: { id: cel("1 + 1") } }),
    ]);
    expect(typeErrors(found)).toEqual(["inputs.context.id"]);
  });

  it("judges an accessor chain by the schema of what it reads", () => {
    // The whole input is a record of the type the target names.
    const operation = {
      kind: "Telo.Definition",
      metadata: { name: "Operation", module: "test-fx" },
      extends: "Telo.Provider",
      schema: { type: "object", properties: { inputModel: TYPE_FIELD } },
      inputType: { type: "object", "x-telo-value-schema-from": "inputModel" },
    } as unknown as ResourceDefinition;
    const grid = {
      kind: "Telo.Definition",
      metadata: { name: "Grid", module: "test-fx" },
      extends: "Telo.Provider",
      schema: {
        type: "object",
        properties: {
          model: TYPE_FIELD,
          operation: { "x-telo-ref": { kind: "test-fx.Operation", use: "dependency", inputs: "/inputs" } },
          inputs: {
            type: "object",
            "x-telo-context": {
              type: "object",
              properties: { row: { "x-telo-context-from-root": "model" } },
            },
            additionalProperties: { "x-telo-eval": "accessor" },
          },
        },
      },
    } as unknown as ResourceDefinition;
    const archive = app("archive", "Fx.Operation", { inputModel: declares({ id: { type: "integer" } }) });
    const over = (id: unknown) =>
      analyze(
        [
          archive,
          app("grid", "Fx.Grid", {
            model: declares({ id: { type: "integer" }, name: { type: "string" } }),
            operation: makeTaggedSentinel("ref", "archive"),
            inputs: { id },
          }),
        ],
        [operation, grid],
      );

    expect(typeErrors(over(path("row.name")))).toEqual(["inputs.id"]);
    expect(typeErrors(over(path("row.id")))).toEqual([]);
  });
});

describe("an expression at a member only a conjunct's map value declares", () => {
  const cel = (source: string) => ({ __tagged: true, engine: "cel", source });

  it("is typed in the document of the shape that declares the map value", () => {
    const plain = {
      kind: "Telo.Definition",
      metadata: { name: "Plain", module: "test-fx" },
      extends: "Telo.Operation",
      schema: { type: "object", properties: { inputType: TYPE_FIELD } },
    } as unknown as ResourceDefinition;
    // The value of every member is a definition of the shape's own.
    const bag = app("Bag", "Telo.JsonSchema", {
      schema: {
        type: "object",
        $defs: { Id: { type: "string" } },
        additionalProperties: { $ref: "#/$defs/Id" },
      },
    });
    const target = app("plain", "Fx.Plain", {
      inputType: { type: "object", allOf: [{ $ref: "telo:app/Bag" }] },
    });
    const calling = (id: unknown) =>
      analyze([bag, target, call({ kind: "Fx.Plain", name: "plain" }, { id })], [plain, HOST])
        .filter((d) => d.code === "CEL_TYPE_ERROR")
        .map((d) => d.data?.path);

    expect(calling(cel("1 + 1"))).toEqual(["inputs.id"]);
    expect(calling(cel("'a' + 'b'"))).toEqual([]);
  });
});

describe("a contract typed by the declaration it is bound to", () => {
  const host: ValueSchemaHost = {
    scope: {
      resolveDefinition: () => undefined,
      resolveManifest: () => undefined,
      referenceSlots: () => [],
    },
    typeSchemaOf: (value) => (value as { schema?: Record<string, any> }).schema,
  };
  const type = {
    type: "object",
    properties: { turnId: { $ref: "#/$defs/Id" }, parent: { $ref: "#" } },
    $defs: { Id: { type: "string" } },
    default: { $ref: "#/$defs/Id" },
  };
  const declaration = { contextType: { kind: "Telo.JsonSchema", schema: type } };
  const annotated = { type: "object", "x-telo-value-schema-from": "contextType" };

  it("carries a reached type whole, its own references rebased onto its entry", () => {
    const contract = { type: "object", properties: { default: annotated } };
    const entry = "#/$defs/telo:value-schema-from:0";
    expect(resolveContractValueSchemas(contract, declaration, host)).toEqual({
      type: "object",
      properties: { default: { type: "object", allOf: [{ $ref: entry }] } },
      $defs: {
        "telo:value-schema-from:0": {
          type: "object",
          properties: { turnId: { $ref: `${entry}/$defs/Id` }, parent: { $ref: entry } },
          $defs: { Id: { type: "string" } },
          default: { $ref: "#/$defs/Id" },
        },
      },
    });
  });

  it("types a member by its own key: a fixed property, and on a map each key and its value", () => {
    const member = { "x-telo-value-schema-from": { from: "contextType", member: "0#" } };
    const contract = {
      type: "object",
      properties: {
        turnId: { ...member },
        rest: { type: "object", properties: { note: { type: "string" } }, additionalProperties: { ...member } },
      },
    };
    const entry = "#/$defs/telo:value-schema-from:0";
    const resolved = resolveContractValueSchemas(contract, declaration, host) as Record<string, any>;
    expect(resolved.properties.turnId).toEqual({ allOf: [{ $ref: `${entry}/properties/turnId` }] });
    expect(resolved.properties.rest).toEqual({
      type: "object",
      properties: { note: { type: "string" } },
      additionalProperties: { ...member },
      allOf: [
        {
          properties: {
            note: {},
            turnId: { $ref: `${entry}/properties/turnId` },
            parent: { $ref: `${entry}/properties/parent` },
          },
          additionalProperties: false,
        },
      ],
    });
  });

  it("returns a contract no location typed by identity, a keyword's value included", () => {
    const contract = { type: "object", properties: { context: { type: "object", default: annotated } } };
    expect(resolveContractValueSchemas(contract, declaration, host)).toBe(contract);
  });
});

describe("a named type reached across an import", () => {
  const LIBRARY = `kind: Telo.Library
metadata: { name: Readers, version: 0.1.0 }
exports:
  resources: [reader, caller]
---
kind: Telo.JsonSchema
metadata: { name: TurnContext }
schema:
  type: object
  required: [turnId]
  properties:
    turnId: { type: string }
---
kind: Telo.Definition
metadata: { name: Reader }
extends: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    contextType:
      x-telo-ref: { kind: Telo.Type, use: schema }
---
kind: Telo.Definition
metadata: { name: Caller }
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties:
      context:
        type: object
        default: {}
        x-telo-value-schema-from: /readers/*/contextType
schema:
  type: object
  properties:
    readers:
      type: array
      items:
        x-telo-ref: { kind: Self.Reader, use: dependency }
---
kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    reader:
      x-telo-ref: { kind: Self.Reader, use: dependency }
    context:
      type: object
      x-telo-value-schema-from: /reader/contextType
---
kind: Telo.Definition
metadata: { name: Flow }
extends: Telo.Task
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
---
kind: Self.Reader
metadata: { name: reader }
contextType: !ref TurnContext
---
kind: Self.Caller
metadata: { name: caller }
readers:
  - !ref reader
`;

  // The consumer's own shape of the same name means something else.
  const APP = `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports:
  Readers: ../lib/telo.yaml
---
kind: Telo.JsonSchema
metadata: { name: TurnContext }
schema:
  type: object
  required: [turnId]
  properties:
    turnId: { type: integer }
`;

  const source = (files: Record<string, string>): ManifestSource => ({
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  });

  async function errors(body: string) {
    const files = { "/lib/telo.yaml": LIBRARY, "/app/telo.yaml": APP + body };
    const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", {
      desugarImports: true,
    });
    return new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) })
      .filter((d) => d.severity === 1)
      .map((d) => [d.code, d.data?.path, d.message]);
  }

  const call = (turnId: string) => `---
kind: Readers.Flow
metadata: { name: flow }
steps:
  - name: call
    invoke: !ref Readers.caller
    inputs:
      context: { turnId: ${turnId} }
`;

  it("types a call by the shape the holder's module declares, not the consumer's of the same name", async () => {
    expect(await errors(call(`"t1"`))).toEqual([]);
    expect(await errors(call("42"))).toEqual([
      [
        "CONTRACT_INPUTS_MISMATCH",
        "steps[0].inputs.context.turnId",
        expect.stringContaining("/context/turnId must be string"),
      ],
    ]);
  });

  const holder = (turnId: string) => `---
kind: Readers.Holder
metadata: { name: holder }
reader: !ref Readers.reader
context: { turnId: ${turnId} }
`;

  it("holds a configuration slot to a library's own shape its location crosses into", async () => {
    expect(await errors(holder(`"t1"`))).toEqual([]);
    expect(await errors(holder("42"))).toEqual([
      ["SCHEMA_VIOLATION", "context.turnId", expect.stringContaining("/turnId must be string")],
    ]);
  });
});

describe("an annotation in a named shape reached through an import", () => {
  const SHAPES = `kind: Telo.Library
metadata: { name: Shapes, version: 0.1.0 }
exports:
  resources: [CallerInput]
---
kind: Telo.JsonSchema
metadata: { name: CallerInput }
schema:
  type: object
  properties:
    context:
      type: object
      x-telo-value-schema-from: /readers/*/contextType
`;
  const naming = (name: string, field: string) => `---
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
inputType: !ref Shared.CallerInput
schema:
  type: object
  properties:
    ${field}:
      type: array
      items:
        type: object
        properties:
          contextType:
            x-telo-ref: { kind: Telo.Type, use: schema }
`;
  const KINDS = `kind: Telo.Library
metadata: { name: Kinds, version: 0.1.0 }
imports:
  Shared: ../shapes/telo.yaml
${naming("Holds", "readers")}${naming("Lacks", "reader")}`;

  it("is judged per kind naming the shape, at that kind's own field", async () => {
    const files: Record<string, string> = { "/shapes/telo.yaml": SHAPES, "/kinds/telo.yaml": KINDS };
    const source: ManifestSource = {
      supports: () => true,
      async read(url: string) {
        const text = files[url];
        if (text === undefined) throw new Error(`File not found: ${url}`);
        return { text, source: url };
      },
      resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
    };
    const graph = await new Loader([source]).loadGraph("/kinds/telo.yaml", { desugarImports: true });
    const diagnostics = new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) })
      .filter((d) => d.severity === 1);
    expect(diagnostics.map((d) => [d.code, d.data?.resource?.name, d.data?.path])).toEqual([
      ["VALUE_SCHEMA_FROM_INVALID", "Lacks", "inputType"],
    ]);
  });
});

describe("a value slot typed by a shape an imported library exports", () => {
  const SHAPES = `kind: Telo.Library
metadata: { name: Shapes, version: 0.1.0 }
exports:
  resources: [Part]
---
kind: Telo.JsonSchema
metadata: { name: Inner }
schema:
  type: object
  properties:
    id: { type: string }
---
kind: Telo.JsonSchema
metadata: { name: Part }
schema:
  type: object
  properties:
    inner: !ref Inner
`;
  const ENTRY = `kind: Telo.Library
metadata: { name: Entry, version: 0.1.0 }
imports:
  Sh: ../shapes/telo.yaml
---
kind: Telo.Definition
metadata: { name: Producer }
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    outputType:
      x-telo-ref: { kind: Telo.Type, use: schema }
    outputs:
      type: object
      x-telo-eval: runtime
      x-telo-value-schema-from: outputType
---
kind: Self.Producer
metadata: { name: producer }
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    anyOf:
      - required: [part]
      - required: [count]
    properties:
      part: !ref Sh.Part
      count: { type: integer }
outputs:
  note: !cel "'a'"
`;

  async function analyzeEntry(shapes: string) {
    const files: Record<string, string> = { "/shapes/telo.yaml": shapes, "/entry/telo.yaml": ENTRY };
    const source: ManifestSource = {
      supports: () => true,
      async read(url: string) {
        const text = files[url];
        if (text === undefined) throw new Error(`File not found: ${url}`);
        return { text, source: url };
      },
      resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
    };
    const graph = await new Loader([source]).loadGraph("/entry/telo.yaml", { desugarImports: true });
    return new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) })
      .filter((d) => d.severity === 1)
      .map((d) => [d.code, d.data?.path]);
  }

  it("validates against the exported shape with the library as the entry", async () => {
    expect(await analyzeEntry(SHAPES)).toEqual([["SCHEMA_VIOLATION", "outputs"]]);
  });

  it("judges a stand-in against a shape the registry could not register, as the whole pass reads it", async () => {
    expect(await analyzeEntry(SHAPES.replace("!ref Inner", "!ref Nowhere"))).toEqual([
      ["SCHEMA_VIOLATION", "outputs"],
    ]);
  });
});

describe("a condition some configuration decides", () => {
  const LIBRARY = `kind: Telo.Library
metadata: { name: Groups }
---
kind: Telo.Definition
metadata: { name: Group }
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      context:
        type: object
        default: {}
        x-telo-value-schema-from:
          - from: /listed/*/reader/contextType
            when:
              - { at: /depth, matches: { minimum: 2 }, absent: false }
              - { at: /listed/*/reader/only, matches: { contains: { const: start } }, absent: true }
schema:
  type: object
  properties:
    contextType: { x-telo-ref: { kind: Telo.Type, use: schema } }
    depth: { type: integer }
    only: { type: array, items: { type: string } }
    listed:
      type: object
      additionalProperties: { type: object, properties: { reader: { x-telo-ref: { kind: Self.Group, use: dependency } } } }
`;
  const files = (depth: string, only: string): Record<string, string> => ({
    "/groups.yaml": LIBRARY,
    "/app.yaml": `kind: Telo.Application
metadata: { name: App }
imports: { Groups: /groups.yaml }
variables:
  deep: { env: DEEP, type: boolean, default: false }
targets:
  - invoke: !ref group
    inputs: { context: { other: 1 } }
---
kind: Groups.Group
metadata: { name: below }
only: ${only}
contextType: { kind: Telo.JsonSchema, schema: { type: object, required: [turnId], properties: { turnId: { type: string } } } }
---
kind: Groups.Group
metadata: { name: group }
depth: ${depth}
listed: { first: { reader: !ref below } }
`,
  });
  const chosen = (then: string, otherwise: string) => `!if { if: !cel "variables.deep", then: ${then}, else: ${otherwise} }`;

  it("asks in the configurations it holds in, whether the value is the declaration's or a referenced one's", async () => {
    const refused = async (depth: string, only: string) => {
      const source: ManifestSource = {
        supports: () => true,
        read: async (url: string) => ({ text: files(depth, only)[url]!, source: url }),
        resolveRelative: (_base: string, relative: string) => relative,
      };
      const graph = await new Loader([source]).loadGraph("/app.yaml", { desugarImports: true });
      const { diagnostics } = await analyzeLoadedGraph(graph);
      return diagnostics.filter((d) => d.severity === 1).map((d) => `${d.code} ${/\(when [^)]*\)$/.exec(d.message)?.[0] ?? ""}`);
    };
    const inOne = ["CONTRACT_INPUTS_MISMATCH (when variables.deep is true)"];
    expect(await refused(chosen("2", "1"), "[start]")).toEqual(inOne);
    expect(await refused("2", chosen("[start]", "[read]"))).toEqual(inOne);
    expect(await refused("2", chosen("[start]", "[start, read]"))).toEqual(["CONTRACT_INPUTS_MISMATCH "]);
  });
});

describe("a contract map keyed by the reached type's properties", () => {
  const cel = (source: string) => ({ __tagged: true, engine: "cel", source });
  const scopedKind = {
    kind: "Telo.Definition",
    metadata: { name: "Scoped", module: "test-fx" },
    extends: "Telo.Operation",
    schema: { type: "object", properties: { model: TYPE_FIELD } },
    inputType: {
      kind: "Telo.JsonSchema",
      schema: {
        type: "object",
        properties: {
          scope: {
            type: "object",
            properties: { fixed: { type: "boolean" } },
            additionalProperties: { "x-telo-value-schema-from": { from: "/model", member: "0#" } },
          },
        },
      },
    },
  } as unknown as ResourceDefinition;
  const commands = app("commands", "Fx.Scoped", {
    model: {
      kind: "Telo.JsonSchema",
      schema: { type: "object", properties: { seq: { type: "integer" }, runner: { type: "string" } } },
    },
  });
  const calling = (scope: Record<string, unknown>) =>
    analyze([commands, call({ kind: "Fx.Scoped", name: "commands" }, { scope })], [scopedKind, HOST]).map(
      (d) => [d.code, d.data?.path, d.message] as const,
    );

  it("refuses a literal key naming no property of the type", () => {
    const found = calling({ runnr: "a" });
    expect(found.map(([code, path]) => [code, path])).toEqual([["CONTRACT_INPUTS_MISMATCH", "inputs.scope"]]);
    expect(found[0]![2]).toContain("'runnr'");
  });

  it("holds a value expression to the property its key names", () => {
    expect(calling({ seq: cel("'a' + 'b'") }).map(([code, path]) => [code, path])).toEqual([
      ["CEL_TYPE_ERROR", "inputs.scope.seq"],
    ]);
  });

  it("keeps a key the kind's own schema fixes, beside the type's", () => {
    expect(calling({ fixed: true, runner: "a", seq: cel("1 + 1") })).toEqual([]);
  });
});
