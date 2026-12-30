import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A rule reads a schema `resolve:`, `resolveSelf:` or `resolveInputs:` binds
 * through the shapes it names: a node written as a reference keeps its `$ref`
 * and carries the keywords of the shape beside it.
 */

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

const shape = (name: string, schema: string) => `---
kind: Telo.JsonSchema
metadata: { name: ${name} }
schema: ${schema}
`;

/** A form handing its model to each knob it lists; `condition` is judged on
 *  every binding of the kind `rule` names. */
const kinds = (rule: "resolve" | "resolveSelf" | "resolveInputs", condition: string) => {
  const entry = (keys: string) => `
    - ${keys}
      condition: !cel >-
        ${condition}
      code: MODEL_UNFIT
      message: does not fit.`;
  return `---
kind: Telo.Definition
metadata: { name: Knob }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: { type: object, additionalProperties: false, properties: { model: { type: object } } }
schema:
  type: object
  additionalProperties: false
  properties: { model: { x-telo-ref: { kind: Telo.Type, use: schema } } }${
    rule === "resolve" ? "" : `\n  x-telo-referrer-rules:${entry(rule === "resolveInputs" ? "resolveInputs: [/model]" : "resolveSelf: [/model]")}`
  }
---
kind: Telo.Definition
metadata: { name: Panel }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    model: { x-telo-ref: { kind: Telo.Type, use: schema } }
    knob: { x-telo-ref: { kind: Self.Knob, use: call, passes: { model: 1/model } } }${rule === "resolve" ? `\n  x-telo-resource-rules:${entry("resolve: [/model]")}` : ""}
---
kind: Telo.Function
metadata: { name: holdsText }
params: [{ name: node, schema: { type: object } }]
returns: { schema: { type: boolean } }
body: !cel "cel.bind(plain, plainSchema(node), 'type' in plain && plain.type == 'string')"
`;
};

const PANEL = `---
kind: App.Panel
metadata: { name: panel }
model: !ref Record
knob: { kind: App.Knob, model: !ref Record }
`;

/** Where each binding of a schema stands in a condition. */
const BOUND = { resolve: "self.model.schema", resolveSelf: "self.model.schema", resolveInputs: "inputs.model" } as const;

async function verdicts(rule: keyof typeof BOUND, condition: string, declarations: string, files: Record<string, string> = {}, application = "") {
  const loaded = {
    ...files,
    "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
${application}${kinds(rule, condition.replaceAll("$model", BOUND[rule]))}${declarations}${PANEL}`,
  };
  const graph = await new Loader([source(loaded)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return (await analyzeLoadedGraph(graph, {})).diagnostics
    .filter((d) => d.severity !== 4)
    .map((d) => `${d.code}${(d.data as { rule?: string }).rule ? ` ${(d.data as { rule?: string }).rule}` : ""}${configurationsOf(d)}`);
}

const configurationsOf = (d: { data?: unknown }): string => {
  const { configurations } = (d.data ?? {}) as { configurations?: unknown };
  return configurations === undefined ? "" : ` ${JSON.stringify(configurations)}`;
};

const RECORD = shape("Record", `{ type: object, properties: { label: { $ref: "telo://Self/Label", title: Own } } }`);
const label = (type: string) => shape("Label", `{ type: ${type}, title: Shape }`);

describe("a schema a rule binds, read through the shapes it names", () => {
  it.each(["resolve", "resolveSelf", "resolveInputs"] as const)("carries the shape's keywords beside the reference under %s, its own keywords first", async (rule) => {
    const reads = "$model.properties.label.type == 'string' && $model.properties.label.title == 'Own' && $model.properties.label[?'$ref'].hasValue()";
    expect(await verdicts(rule, reads, label("string") + RECORD)).toEqual([]);
  });

  it("follows a shape naming another, a pointer into one and a local reference, each in the document holding it", async () => {
    const declarations =
      shape("Text", `{ type: string }`) +
      shape("Part", `{ type: object, properties: { code: { $ref: "#/$defs/Code" } }, $defs: { Code: { $ref: "telo://Self/Text" } } }`) +
      shape("Whole", `{ $ref: "telo://Self/Part" }`) +
      shape("Record", `{ type: object, properties: { part: { $ref: "telo://Self/Whole" }, code: { $ref: "telo://Self/Part#/properties/code" } }, $defs: { Code: { type: integer } } }`);
    const reads = "[$model.properties.part.properties.code, $model.properties.code].all(n, n.type == 'string')";
    expect(await verdicts("resolveInputs", reads, declarations)).toEqual([]);
  });

  it("reads a library's shape by the references that library wrote", async () => {
    const library = `kind: Telo.Library
metadata: { name: Lib, version: 1.0.0 }
exports: { resources: [Record] }
${shape("Label", "{ type: string }")}${shape("Record", `{ type: object, properties: { label: { $ref: "telo://Self/Label" } } }`)}`;
    expect(
      await verdicts("resolveInputs", "$model.properties.record.properties.label.type == 'integer'", shape("Record", `{ type: object, properties: { record: { $ref: "telo://Lib/Record" } } }`), { "/app/lib/telo.yaml": library }, "imports: { Lib: ./lib/telo.yaml }\n"),
    ).toEqual(["REFERRER_RULE_VIOLATED MODEL_UNFIT"]);
  });

  it("holds a verdict where the configurations giving the shape that content do", async () => {
    const choosing = shape("Label", `!if { if: !cel "variables.numbered", then: { type: integer }, else: { type: string } }`);
    expect(
      await verdicts("resolveInputs", "$model.properties.label.type == 'string'", choosing + RECORD, {}, "variables: { numbered: { env: NUMBERED, type: boolean, default: false } }\n"),
    ).toEqual(['REFERRER_RULE_VIOLATED MODEL_UNFIT [{"variables.numbered":true}]']);
  });

  it.each(["resolve", "resolveSelf", "resolveInputs"] as const)("holds a verdict per configuration through a shape no configuration varies, under %s", async (rule) => {
    const varying = shape("Label", `!if { if: !cel "variables.numbered", then: { type: integer }, else: { type: string } }`);
    const between = shape("Caption", `{ $ref: "telo://Self/Label" }`) + shape("Record", `{ type: object, properties: { label: { $ref: "telo://Self/Caption" } } }`);
    const code = rule === "resolve" ? "RESOURCE_RULE_VIOLATED" : "REFERRER_RULE_VIOLATED";
    expect(await verdicts(rule, "$model.properties.label.type == 'string'", varying + between, {}, "variables: { numbered: { env: NUMBERED, type: boolean, default: false } }\n")).toEqual([
      `${code} MODEL_UNFIT [{"variables.numbered":true}]`,
    ]);
  });

  it("compares a reference as written, naming one shape or another", async () => {
    const declarations = label("string") + shape("Other", "{ type: string }") + shape("Record", `{ type: object, properties: { a: { $ref: "telo://Self/Label" }, b: { $ref: "telo://Self/Label" }, c: { $ref: "telo://Self/Other" } } }`);
    const same = "$model.properties.a == $model.properties.b && $model.properties.a != $model.properties.c && $model.properties.a in [$model.properties.b]";
    expect(await verdicts("resolveInputs", same, declarations)).toEqual([]);
  });

  it("adds no keyword where a reference names nothing or leads only to itself", async () => {
    const declarations = shape("Loop", `{ $ref: "telo://Self/Loop" }`) + shape("Record", `{ type: object, properties: { loop: { $ref: "telo://Self/Loop" } } }`);
    expect((await verdicts("resolveInputs", "size($model.properties.loop) == 1", declarations)).filter((found) => found.includes("RULE"))).toEqual([]);
  });

  it("reads a shape leading back to itself as deep as a condition goes, whole reads included", async () => {
    const tree = shape("Record", `{ type: object, properties: { name: { type: string }, children: { type: array, items: { $ref: "telo://Self/Record" } } } }`);
    const reads =
      "$model.properties.children.items.properties.children.items.properties.name.type == 'string' " +
      "&& $model == $model.properties.children.items.properties.children.items || true";
    expect(await verdicts("resolveInputs", `(${reads}) && !Self.holdsText($model.properties.children.items) && Self.holdsText($model.properties.children.items.properties.name)`, tree)).toEqual([]);
  });

  it.each([
    "distinct([$model, $model]).size() == 1",
    "sort([$model]).size() == 1",
    "min([$model, $model]) == $model && max([$model]) == $model",
    "sum([dyn($model)]) != 0.0 && avg([dyn($model)]) != 0",
    "join([dyn($model)], ',') == '' || [dyn($model)].join() == '' || true",
    "optional.of($model) == optional.of($model) && optional.of($model) in [optional.of($model)]",
    "distinct([{1: $model}, {1: $model}]).size() == 1",
    "plainSchema(merge($model, {'x': 1})).x == 1",
    "plainSchema({'anyOf': [$model]}).anyOf.size() == 1",
  ])("takes a shape leading back to itself as written where a value is walked whole: %s", async (reads) => {
    const tree = shape("Record", `{ type: object, properties: { next: { $ref: "telo://Self/Record" } } }`);
    expect(await verdicts("resolveInputs", reads, tree)).toEqual([]);
  });

  it("puts the shape a node names in its plain form where a condition asks for the node's", async () => {
    const declarations = shape("Address", "{ x-telo-type: Telo.Url }") + shape("Record", `{ type: object, properties: { site: { $ref: "telo://Self/Address" } } }`);
    expect(await verdicts("resolveInputs", "Self.holdsText($model.properties.site)", declarations)).toEqual([]);
  });

  it("follows a shape once however often a wide model names it", async () => {
    const properties = Array.from({ length: 400 }, (_, i) => `p${i}: { $ref: "telo://Self/Record" }`).join(", ");
    const wide = shape("Record", `{ type: object, properties: { ${properties} } }`);
    expect(await verdicts("resolveInputs", "$model.properties.all(name, Self.holdsText($model.properties[name]) == false)", wide)).toEqual([]);
  });
});
