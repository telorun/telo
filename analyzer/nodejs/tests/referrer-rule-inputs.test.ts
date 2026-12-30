import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A referrer rule's `resolveInputs:` binds `inputs` to what the slot reaching
 * the resource passes (`x-telo-ref` `passes`), typed by the kind's
 * `inputType`; with no `referrer:` it judges every referrer whose slot passes
 * the members it names. `in:` runs a referrer rule per element of the declaring
 * resource's collection, each verdict at its element.
 */

interface Variant {
  readonly knobCondition?: string;
  readonly dialRule?: string;
  /** The bin kind and the data live in an imported library. */
  readonly library?: true;
  /** The knob's input contract is written as `{ kind: Telo.JsonSchema, schema }`. */
  readonly wrapped?: true;
}

const KNOB_CONDITION = "has(inputs.shape.properties) && self.property in inputs.shape.properties";
const DIAL_RULE = `in: /dials
      resolveInputs: [/shape, /bin]
      condition: !cel "!has(this.name) || this.name in inputs.bin.shapes.edit.properties"`;

const BIN_KIND = `---
kind: Telo.Definition
metadata: { name: Bin }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shapes:
      type: object
      additionalProperties: false
      properties:
        edit: { x-telo-ref: { kind: Telo.Type, use: schema } }
`;

const KINDS = (v: Variant) => `kind: Telo.JsonSchema
metadata: { name: Handle }
schema:
  type: object
  additionalProperties: false
  properties:
    name: { type: string }
    knob: { x-telo-ref: { kind: Self.Knob, use: call, passes: { shape: { inputs: /bin/shapes/edit } } } }
${v.library ? "" : BIN_KIND}---
kind: Telo.Definition
metadata: { name: Feed }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    bin: { x-telo-ref: { kind: ${v.library ? "Lib" : "Self"}.Bin, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Knob }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType:${v.wrapped ? "\n  kind: Telo.JsonSchema\n  schema:" : ""}
${v.wrapped ? "    " : "  "}type: object
${v.wrapped ? "    " : "  "}additionalProperties: false
${v.wrapped ? "    " : "  "}properties: { shape: { type: object } }
schema:
  type: object
  additionalProperties: false
  properties: { property: { type: string } }
  x-telo-referrer-rules:
    - resolveInputs: [/shape]
      condition: !cel "${v.knobCondition ?? KNOB_CONDITION}"
      code: KNOB_UNKNOWN
      message: enters a property the shape does not declare.
---
kind: Telo.Definition
metadata: { name: Dial }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType:
  type: object
  additionalProperties: false
  properties:
    shape: { type: object }
    bin:
      type: object
      additionalProperties: false
      properties:
        shapes:
          type: object
          additionalProperties: false
          properties: { edit: { type: object } }
schema:
  type: object
  additionalProperties: false
  properties:
    dials: { type: array, items: { $ref: "telo://Self/Handle" } }
  x-telo-referrer-rules:
    - ${v.dialRule ?? DIAL_RULE}
      code: DIAL_UNWRITABLE
      message: names a property the edit shape does not declare.
---
kind: Telo.Definition
metadata: { name: Panel }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
    feed: { x-telo-ref: { kind: Self.Feed, use: dependency } }
    dial: { x-telo-ref: { kind: Self.Dial, use: call, passes: { shape: 1/shape, bin: 1/feed/bin } } }
---
kind: Telo.Definition
metadata: { name: Frame }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
    knobs:
      type: array
      items:
        anyOf:
          - { type: string }
          - x-telo-ref: [KIND]
---
kind: Telo.Definition
metadata: { name: Nest }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
    knobs: { type: array, items: [SLOT] }
`
  .replace("x-telo-ref: [KIND]", "x-telo-ref: { kind: Self.Knob, use: call, passes: { shape: 2/shape } }")
  .replace("items: [SLOT]", "items: { x-telo-ref: { kind: Self.Knob, use: call, passes: { shape: 2/shape } } }");

const DATA = `---
kind: Telo.JsonSchema
metadata: { name: ItemDraft }
schema: { type: object, properties: { title: { type: string } } }
---
kind: Telo.JsonSchema
metadata: { name: ItemEdit }
extends: ItemDraft
schema: { type: object, properties: { blocked: { type: boolean } } }
---
kind: Telo.JsonSchema
metadata: { name: Item }
extends: ItemEdit
schema: { type: object, properties: { id: { type: integer } } }
---
kind: App.Bin
metadata: { name: items }
shapes: { edit: !ref ItemEdit }
---
kind: App.Bin
metadata: { name: drafts }
shapes: { edit: !ref ItemDraft }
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

const LIBRARY = `kind: Telo.Library
metadata: { name: Lib, version: 1.0.0 }
exports: { kinds: [Bin], resources: [Tag, ItemDraft, ItemEdit, Item, items, drafts] }
${BIN_KIND}---
kind: Telo.JsonSchema
metadata: { name: Tag }
schema: { type: string }
${DATA.replaceAll("kind: App.Bin", "kind: Self.Bin")
  .replace("metadata: { name: ItemDraft }\nschema: { type: object, properties: { title: { type: string } } }", "metadata: { name: ItemDraft }\nschema: { type: object, properties: { title: { type: string }, tag: { $ref: \"telo://Self/Tag\" } } }")}`;

async function findings(body: string, variant: Variant = {}, application = "", severities: readonly number[] = [1]) {
  const files: Record<string, string> = {
    "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
${variant.library ? "imports: { Lib: ./lib/telo.yaml }\n" : ""}${application}---
${KINDS(variant)}${variant.library ? "" : DATA}${body}`,
    ...(variant.library ? { "/app/lib/telo.yaml": LIBRARY } : {}),
  };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return (await analyzeLoadedGraph(graph, {})).diagnostics
    .filter((d) => severities.includes(d.severity as number))
    .map((d) => ({
      code: d.code,
      rule: (d.data as { rule?: string } | undefined)?.rule,
      resource: d.data?.resource?.name,
      path: d.data?.path,
      message: d.message,
      configurations: (d.data as { configurations?: unknown } | undefined)?.configurations,
    }));
}

const panel = (name: string, dial: string, bin = "items", shape = "Item") => `---
kind: App.Panel
metadata: { name: ${name} }
shape: !ref ${shape}
feed: { kind: App.Feed, bin: !ref ${bin} }
dial: ${dial}
`;

describe("a referrer rule over the inputs a call passes", () => {
  it("judges one knob rule in a frame, a nest object knob and a dial's embedded entry, the entry's shape the effective edit shape", async () => {
    const found = await findings(`---
kind: App.Frame
metadata: { name: frame }
shape: !ref Item
knobs:
  - title
  - { kind: App.Knob, property: id }
  - { kind: App.Knob, property: nope }
---
kind: App.Nest
metadata: { name: nest }
shape: !ref ItemDraft
knobs:
  - { kind: App.Knob, property: title }
  - { kind: App.Knob, property: blocked }
${panel("panel", `
  kind: App.Dial
  dials:
    - { knob: { kind: App.Knob, property: title } }
    - { knob: { kind: App.Knob, property: id } }`)}`);
    const placed = found.map(({ code, rule, resource, path }) => ({ code, rule, resource, path }));
    expect(placed.sort((a, b) => `${a.resource}${a.path}`.localeCompare(`${b.resource}${b.path}`))).toEqual([
      { code: "REFERRER_RULE_VIOLATED", rule: "KNOB_UNKNOWN", resource: "frame", path: "knobs[2]" },
      { code: "REFERRER_RULE_VIOLATED", rule: "KNOB_UNKNOWN", resource: "nest", path: "knobs[1]" },
      { code: "REFERRER_RULE_VIOLATED", rule: "KNOB_UNKNOWN", resource: "panel", path: "dial.dials[1].knob" },
    ]);
    expect(found.find(({ resource }) => resource === "panel")!.message).toContain("called through App.Panel/panel");
  });

  it("judges a knob in a list held by an entry of a map, by what that entry's slot passes, and binds the list's entries resolved", async () => {
    const found = await findings(`---
kind: Telo.Definition
metadata: { name: Rack }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    bays:
      type: object
      properties:
        fixed: { type: object, properties: { shape: { x-telo-ref: { kind: Telo.Type, use: schema } }, knobs: { type: array, items: { x-telo-ref: { kind: Self.Knob, use: call, passes: { shape: 4/spare } } } } } }
      additionalProperties:
        type: object
        additionalProperties: false
        properties:
          shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
          knobs: { type: array, items: { x-telo-ref: { kind: Self.Knob, use: call, passes: { shape: 2/shape } } } }
    spare: { x-telo-ref: { kind: Telo.Type, use: schema } }
  x-telo-resource-rules:
    - resolve: [/bays, /bays/*/knobs]
      in: /bays/*/knobs
      condition: !cel "this.property != 'title'"
      code: RACK_TITLED
      message: enters the title.
---
kind: App.Knob
metadata: { name: titled }
property: title
---
kind: App.Rack
metadata: { name: rack }
spare: !ref Item
bays:
  "a.b":
    shape: !ref ItemDraft
    knobs:
      - !ref titled
      - { kind: App.Knob, property: blocked }
  # A key the map declares is that property, never a map value.
  fixed:
    shape: !ref ItemDraft
    knobs: [{ kind: App.Knob, property: blocked }]
`, {}, "", [1, 2, 3]);
    const placed = found.filter(({ resource }) => resource === "rack").map(({ code, rule, path }) => ({ code, rule, path }));
    expect(placed.sort((a, b) => String(a.path).localeCompare(String(b.path)))).toEqual([
      { code: "RESOURCE_RULE_VIOLATED", rule: "RACK_TITLED", path: 'bays["a.b"].knobs[0]' },
      { code: "REFERRER_RULE_VIOLATED", rule: "KNOB_UNKNOWN", path: 'bays["a.b"].knobs[1]' },
    ]);
  });

  it.each([
    ["inputs.shpae", { knobCondition: "has(inputs.shpae)" }],
    ["inputs.bin.shapes.edi", { dialRule: `in: /dials\n      resolveInputs: [/bin]\n      condition: !cel "has(inputs.bin.shapes.edi)"` }],
  ])("refuses %s in a condition as an unknown knob, at the kind", async (_, variant) => {
    const found = await findings("", variant);
    expect(found.map(({ code }) => code)).toEqual(["CEL_UNKNOWN_FIELD"]);
  });

  it("anchors an in: verdict at each bad element, under the referrer for a dial written inline", async () => {
    const found = await findings(panel("panel", `
  kind: App.Dial
  dials:
    - { name: id }
    - { name: nope }
    - { name: blocked }`));
    expect(found.map(({ rule, resource, path }) => ({ rule, resource, path }))).toEqual([
      { rule: "DIAL_UNWRITABLE", resource: "panel", path: "dial.dials[0]" },
      { rule: "DIAL_UNWRITABLE", resource: "panel", path: "dial.dials[1]" },
    ]);
    expect(found[0]!.message).toMatch(/^the inline App\.Dial at 'dial\.dials\[0\]'/);
  });

  it("reports a named dial once per panel and bad element, at the dial's own entry, naming the panel", async () => {
    const found = await findings(`---
kind: App.Dial
metadata: { name: shared }
dials:
  - { name: blocked }
  - { name: nope }
${panel("editing", "!ref shared")}${panel("drafting", "!ref shared", "drafts", "ItemDraft")}`);
    const named = (message: string) => (message.includes("App.Panel/drafting") ? "drafting" : message.includes("App.Panel/editing") ? "editing" : "?");
    expect(found.map(({ rule, resource, path, message }) => ({ rule, resource, path, panel: named(message) })).sort((a, b) => `${a.path}${a.panel}`.localeCompare(`${b.path}${b.panel}`))).toEqual([
      { rule: "DIAL_UNWRITABLE", resource: "shared", path: "dials[0]", panel: "drafting" },
      { rule: "DIAL_UNWRITABLE", resource: "shared", path: "dials[1]", panel: "drafting" },
      { rule: "DIAL_UNWRITABLE", resource: "shared", path: "dials[1]", panel: "editing" },
    ]);
  });

  it.each([
    ["names no bin of the kind", `in: /colums\n      resolveInputs: [/shape]\n      condition: !cel "true"`, "'in' points at '/colums'"],
    ["sits beside peers", `in: /dials\n      referrer: Self.Panel\n      peers: /dials\n      condition: !cel "true"`, "'in' iterates a collection of this resource and 'peers'"],
  ])("refuses an in: that %s, at the kind", async (_, dialRule, reason) => {
    const found = await findings("", { dialRule });
    const invalid = found.filter(({ code, path }) => code === "REFERRER_RULE_INVALID" && path === "schema.x-telo-referrer-rules[0].in");
    expect(invalid).toHaveLength(1);
    expect(invalid[0]!.message).toContain(reason);
  });

  it("binds a shape and a bin another module declares as their effective JSON Schema, a named shape a property names kept as its $ref", async () => {
    const found = await findings(
      `---
kind: App.Frame
metadata: { name: frame }
shape: !ref Lib.Item
knobs:
  - title
  - { kind: App.Knob, property: tag }
  - { kind: App.Knob, property: nope }
${panel("panel", "{ kind: App.Dial, dials: [{ name: tag }, { name: nope }] }", "Lib.items", "Lib.Item")}`,
      { library: true, knobCondition: `has(inputs.shape.properties) && self.property in inputs.shape.properties && (self.property != 'tag' || inputs.shape.properties.tag['$ref'] == 'telo:Lib/Tag')` },
    );
    expect(found.map(({ rule, resource, path }) => ({ rule, resource, path })).sort((a, b) => `${a.resource}${a.path}`.localeCompare(`${b.resource}${b.path}`))).toEqual([
      { rule: "KNOB_UNKNOWN", resource: "frame", path: "knobs[2]" },
      { rule: "DIAL_UNWRITABLE", resource: "panel", path: "dial.dials[1]" },
    ]);
  });

  it("types inputs from an input contract written wrapped, and judges the rule", async () => {
    const found = await findings("---\nkind: App.Frame\nmetadata: { name: frame }\nshape: !ref Item\nknobs:\n  - { kind: App.Knob, property: nope }\n", { wrapped: true });
    expect(found.map(({ code, rule, path }) => ({ code, rule, path }))).toEqual([{ code: "REFERRER_RULE_VIOLATED", rule: "KNOB_UNKNOWN", path: "knobs[0]" }]);
  });

  it("reports a rule as skipped where a member the slot passes cannot be read, as under resolve", async () => {
    const found = await findings(
      `---
kind: App.Frame
metadata: { name: frame }
shape: !ref Missing
knobs:
  - { kind: App.Knob, property: id }
`,
      {},
      "",
      [1, 2, 3],
    );
    expect(found.filter(({ code }) => code === "REFERRER_RULE_SKIPPED").map(({ resource, path }) => ({ resource, path }))).toEqual([{ resource: "frame", path: "knobs[0]" }]);
  });

  it("judges a forwarded binding in the configuration whose choice decides it", async () => {
    const found = await findings(
      `---
kind: App.Panel
metadata: { name: panel }
shape: !ref Item
feed:
  kind: App.Feed
  bin: !if
    if: !cel "variables.wide"
    then: !ref items
    else: !ref drafts
dial:
  kind: App.Dial
  dials:
    - { knob: { kind: App.Knob, property: blocked } }
`,
      {},
      "variables: { wide: { env: WIDE, type: boolean, default: false } }\n",
    );
    expect(found.map(({ rule, path, configurations }) => ({ rule, path, configurations }))).toEqual([
      { rule: "KNOB_UNKNOWN", path: "dial.dials[0].knob", configurations: [{ "variables.wide": false }] },
    ]);
  });
});
