import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { markDeclarationIdentity } from "../src/rule-binding-marks.js";
import { compileRuleCondition } from "../src/rule-condition.js";
import { RefusedDataReader } from "../src/rule-failing-read.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/**
 * A rule reads a field its kind's schema requires without guarding it, so on a
 * resource leaving the field out the schema finding is the report; a rule that
 * fails on anything the schema admits is still the rule's defect.
 */

const cel = (source: string) => makeTaggedSentinel("cel", source);
const ref = (name: string) => makeTaggedSentinel("ref", name);

const library = { kind: "Telo.Library", metadata: { name: "own", source: "own.yaml" } } as unknown as ResourceManifest;

const kind = (name: string, schema: Record<string, unknown>): ResourceManifest =>
  ({
    kind: "Telo.Definition",
    metadata: { name, module: "own", source: "own.yaml" },
    extends: "Telo.Task",
    controllers: ["pkg:telo/local/js?path=./x.mjs#X"],
    schema: { type: "object", additionalProperties: false, ...schema },
  }) as unknown as ResourceManifest;

const resource = (kindName: string, name: string, fields: Record<string, unknown>): ResourceManifest =>
  ({ kind: `own.${kindName}`, metadata: { name, module: "own", source: "own.yaml" }, ...fields }) as unknown as ResourceManifest;

const rule = (condition: string, extra: Record<string, unknown> = {}) => ({
  condition: cel(condition),
  code: "JUDGED",
  message: "breaks the rule.",
  ...extra,
});

function codes(docs: ResourceManifest[]): string[] {
  return new StaticAnalyzer()
    .analyze(withSyntheticPositions([library, ...docs]))
    .map((d) => String(d.code))
    .filter((code) => /SCHEMA_VIOLATION|RULE_(INVALID|VIOLATED)/.test(code));
}

const serverSchema = (condition: string, extra: Record<string, unknown> = {}) => ({
  required: ["mounts"],
  properties: {
    mounts: { type: "array", items: { $ref: "#/$defs/Mount" } },
    label: { type: "string" },
    port: { type: "integer" },
  },
  $defs: {
    Mount: { type: "object", required: ["path"], properties: { path: { type: "string" }, note: { type: "string" } } },
  },
  "x-telo-resource-rules": [rule(condition, extra)],
});

describe("a resource rule failing on its own resource", () => {
  it.each([
    ["leaves the required field out", "self.mounts.all(m, has(m.note))", {}],
    ["writes it as nothing", "self.mounts.all(m, has(m.note))", { mounts: null }],
    ["writes it as another type", "self.mounts.exists(m, m.path == '/')", { mounts: "x" }],
    ["reads a required member of an entry", "self.mounts.all(m, m.path.startsWith('/'))", { mounts: [{ path: "/" }, {}] }],
    ["hands a value of another type on", "size(self.label) > 1", { mounts: [], label: 3 }],
  ])("is the schema's where the resource %s", (_, condition, fields) => {
    expect(codes([kind("Server", serverSchema(condition)), resource("Server", "s", fields)])).toEqual(["SCHEMA_VIOLATION"]);
  });

  it("is the schema's where an entry the rule iterates lacks a required member, and the entries after it are judged", () => {
    const docs = [
      kind("Server", serverSchema("this.path.startsWith('/')", { in: "/mounts" })),
      resource("Server", "s", { mounts: [{}, { path: "x" }] }),
    ];
    expect(codes(docs).sort()).toEqual(["RESOURCE_RULE_VIOLATED", "SCHEMA_VIOLATION"]);
  });

  it.each([
    ["an optional field", "self.label != ''", { mounts: [] }],
    ["an optional field beside a violation of another", "self.label != ''", { mounts: [], port: "x" }],
    ["an optional member of an entry", "self.mounts.all(m, m.note != '')", { mounts: [{ path: "/" }] }],
    ["an optional member beside an entry the schema refuses", "self.mounts.all(m, m.note != '')", { mounts: [{ path: "/" }, {}] }],
  ])("is the rule's where it reads %s unguarded", (_, condition, fields) => {
    expect(codes([kind("Server", serverSchema(condition)), resource("Server", "s", fields)])).toContain("RESOURCE_RULE_INVALID");
  });
});

const modeSchema = (condition: string, extra: Record<string, unknown>) => ({
  properties: {
    mode: { type: "string" },
    other: { type: "string" },
    port: { type: "integer" },
    ...((extra.properties as Record<string, unknown>) ?? {}),
  },
  ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "properties")),
  "x-telo-resource-rules": [rule(condition)],
});

describe("a resource rule failing where the schema requires on a condition", () => {
  const ifMode = {
    if: { properties: { mode: { const: "tcp" } }, required: ["mode"] },
    then: { required: ["port"] },
  };
  const read = "self.mode == '' || self.port > 1";

  it.each([
    ["an `if` the resource meets", read, ifMode, { mode: "tcp" }],
    ["an `else` of an `if` it does not meet", read, { if: ifMode.if, else: { required: ["port"] } }, { mode: "udp" }],
    ["both branches", "self.port > 1", { ...ifMode, else: { required: ["port"] } }, { other: "x" }],
    ["`dependencies` of a member it holds", read, { dependencies: { mode: ["port"] } }, { mode: "x" }],
    ["a `dependencies` schema", read, { dependencies: { mode: { required: ["port"] } } }, { mode: "x" }],
    [
      "the one union branch its members admit",
      read,
      {
        oneOf: [
          { properties: { mode: { const: "tcp" } }, required: ["mode", "port"] },
          { properties: { mode: { const: "unix" } }, required: ["mode"] },
        ],
      },
      { mode: "tcp" },
    ],
  ])("is the schema's under %s", (_, condition, extra, fields) => {
    expect(new Set(codes([kind("Server", modeSchema(condition, extra)), resource("Server", "s", fields)]))).toEqual(
      new Set(["SCHEMA_VIOLATION"]),
    );
  });

  it.each([
    ["an `if` the resource does not meet", read, ifMode, { mode: "udp" }],
    ["an `if` on a member it leaves out", read.replace("self.mode == ''", "!has(self.mode)"), { if: { properties: { mode: { const: "tcp" } } }, then: {} }, { mode: "x" }],
    ["`dependencies` of a member it does not hold", "has(self.mode) || self.port > 1", { dependencies: { mode: ["port"] } }, {}],
    ["a union branch its members rule out", read, {
      oneOf: [
        { properties: { mode: { const: "tcp" } }, required: ["mode", "port"] },
        { properties: { mode: { const: "unix" } }, required: ["mode"] },
      ],
    }, { mode: "unix" }],
  ])("is the rule's under %s", (_, condition, extra, fields) => {
    expect(codes([kind("Server", modeSchema(condition, extra)), resource("Server", "s", fields)])).toEqual(["RESOURCE_RULE_INVALID"]);
  });

  it("is the rule's where the `if` reads a member the rule does not, which says nothing of it", () => {
    const schema = modeSchema("self.port > 1", {
      if: { not: { required: ["mode"] } },
      then: { required: ["port"] },
    });
    expect(codes([kind("Server", schema), resource("Server", "s", { mode: "tcp" })])).toEqual(["RESOURCE_RULE_INVALID"]);
  });
});

it("ends on a shape that references itself in place", () => {
  const schema = { $ref: "#/$defs/Loop", $defs: { Loop: { allOf: [{ $ref: "#/$defs/Loop" }] } } };
  const compiled = compileRuleCondition("self.x > 1");
  if ("reason" in compiled) throw new Error(compiled.reason);
  const self = markDeclarationIdentity({ kind: "own.Server" }, "self");
  let error: unknown;
  try {
    compiled.parsed({ self });
  } catch (thrown) {
    error = thrown;
  }
  // No node on the cycle says anything of the value itself.
  const typing = { schemaOf: () => ({ schema, module: "own" }), shapeOf: () => undefined, refusedByOwnKeywords: () => false, isType: () => false };
  expect(new RefusedDataReader(compiled.root, typing).failedOnRefusedData(error, { self: { value: self } })).toBe(false);
});

describe("a resource rule failing on an operation over refused values", () => {
  const two = (condition: string, extra: Record<string, unknown> = {}) =>
    kind("Pair", {
      properties: {
        a: { type: "integer" },
        b: { type: "integer" },
        any: {},
        list: { type: "array", items: { type: "integer" } },
        flag: { type: "boolean" },
      },
      "x-telo-resource-rules": [rule(condition, extra)],
    });

  it.each([
    ["one operand down", "self.a + self.b > 1", { a: "x", b: 1 }],
    ["beneath a call", "size('x' + string(size(self.a))) > 1", { a: 3.5 }],
    ["beneath another operation", "self.a + self.b > 1", { a: "x", b: "y" }],
    ["in every element", "self.list.all(i, i + 1 > 0)", { list: ["x", "y"] }],
  ])("is the schema's %s", (_, condition, fields) => {
    expect(codes([two(condition), resource("Pair", "p", fields)])).toContain("SCHEMA_VIOLATION");
    expect(codes([two(condition), resource("Pair", "p", fields)])).not.toContain("RESOURCE_RULE_INVALID");
  });

  it.each([
    ["only a refused value in a branch that was not taken", "(self.flag ? self.a : self.any) + self.b > 1", { flag: false, a: "x", any: "y", b: 1 }],
    ["an element the schema admits beside one it refuses", "self.list.all(i, i + self.any > 0)", { list: [1, "x"], any: "y" }],
    ["values the schema admits, whatever else is refused", "self.any + 1 > self.b", { any: "y", b: 1, a: "x" }],
    ["a value the schema admits, nested in an operation with a comprehension", "self.any + size(self.list.filter(i, i > self.a)) > 1", { any: "y", list: [], a: "x" }],
  ])("is the rule's on %s", (_, condition, fields) => {
    expect(codes([two(condition), resource("Pair", "p", fields)])).toContain("RESOURCE_RULE_INVALID");
  });
});

describe("a rule failing on a declaration it reached", () => {
  const language = kind("Language", {
    required: ["code"],
    properties: { code: { type: "string" }, label: { type: "string" } },
  });
  const reader = (condition: string, extra: Record<string, unknown>) =>
    kind("Reader", {
      properties: { languages: { type: "array", items: { "x-telo-ref": { kind: "Self.Language", use: "dependency" } } } },
      "x-telo-resource-rules": [rule(condition, extra)],
    });

  it.each([
    ["resolve", { resolve: ["/languages/*"] }, "self.languages.all(l, l.CODE.size() > 0)"],
    ["reachable", { reachable: { kind: "Self.Language", use: "dependency", through: ["dependency"] } }, "this.CODE.size() > 0"],
  ])("is that declaration's schema's through '%s:', and the rule's on one it admits", (_, extra, condition) => {
    const docs = (member: string, fields: Record<string, unknown>) => [
      language,
      reader(condition.replace("CODE", member), extra),
      resource("Language", "eng", fields),
      resource("Reader", "r", { languages: [ref("eng")] }),
    ];
    expect(codes(docs("code", {}))).toEqual(["SCHEMA_VIOLATION"]);
    expect(codes(docs("label", { code: "en" }))).toEqual(["RESOURCE_RULE_INVALID"]);
  });

  it("is the referrer's schema's for a referrer rule, its entry included, and the rule's otherwise", () => {
    const docs = (condition: string, mount: Record<string, unknown>, extra: Record<string, unknown> = {}) => [
      kind("Page", { "x-telo-referrer-rules": [rule(condition, { referrer: "Self.Host", ...extra })] }),
      kind("Host", {
        required: ["title"],
        properties: {
          title: { type: "string" },
          mounts: {
            type: "array",
            items: {
              type: "object",
              required: ["path"],
              properties: { path: { type: "string" }, note: { type: "string" }, page: { "x-telo-ref": { kind: "Self.Page", use: "dependency" } } },
            },
          },
        },
      }),
      resource("Page", "home", {}),
      resource("Host", "h", { ...(extra.peers ? { title: "t" } : {}), mounts: [{ page: ref("home"), ...mount }] }),
    ];
    expect(codes(docs("referrer.title != ''", { path: "/" }))).toEqual(["SCHEMA_VIOLATION"]);
    expect(codes(docs("entry.path != ''", {}, { peers: "/mounts" }))).toEqual(["SCHEMA_VIOLATION"]);
    expect(codes(docs("entry.note != ''", { path: "/" }, { peers: "/mounts" }))).toEqual(["REFERRER_RULE_INVALID"]);
  });
});
