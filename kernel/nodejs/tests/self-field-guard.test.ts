import { EXPANSION_MARKER, makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { createKindDocument } from "./create-kind-document.js";

/** A definition whose own CEL reads a `self.name` its kind does not declare is
 *  refused when the kind registers, with no load-time analysis in front of it. */
const PARENT = [
  "kind: Telo.Definition",
  "metadata: { name: Named }",
  "extends: Telo.Operation",
  "schema: { type: object, properties: { name: { type: string } } }",
  "resources: [{ kind: Telo.Value, metadata: { name: value }, value: 1 }]",
  "invoke: !ref value",
  "---",
  "kind: Telo.JsonSchema",
  "metadata: { name: NameShape }",
  "schema: { type: object, properties: { name: { type: string } } }",
  "---",
  "kind: Telo.JsonSchema",
  "metadata: { name: Nameless }",
  "schema: { type: object, properties: { title: { type: string } } }",
  "",
].join("\n");

const cel = (source: string) => makeTaggedSentinel("cel", source);
const templated = (schema: object, sql: unknown, value: unknown = 1) => ({
  kind: "Telo.Definition",
  metadata: { name: "Read" },
  extends: "Telo.Operation",
  schema: { type: "object", ...schema },
  resources: [{ kind: "Telo.Value", metadata: { name: "query" }, value }],
  invoke: makeTaggedSentinel("ref", "query"),
  inputs: { sql },
});
const inheriting = (more: object) => ({
  kind: "Telo.Definition",
  metadata: { name: "Child" },
  extends: "Lib.Named",
  schema: { type: "object", properties: { title: { type: "string" } } },
  result: { name: cel("self.name") },
  ...more,
});
/** `name` declared, or not, through each form of reference. */
const throughReferences = (declared: boolean): [string, object][] => {
  const target = { type: "object", properties: declared ? { name: { type: "string" } } : { title: { type: "string" } } };
  const shape = `telo:Lib/${declared ? "NameShape" : "Nameless"}`;
  return [
    ["`#/definitions/R`", { allOf: [{ $ref: "#/definitions/R" }], definitions: { R: target } }],
    ["`#/properties/a`", { allOf: [{ $ref: "#/properties/a" }], properties: { a: target } }],
    ["a named shape in a branch", { allOf: [{ $ref: shape }] }],
    ["a named shape at the root", { $ref: shape, properties: { extra: { type: "string" } } }],
  ];
};
const OWN_NAME = " `self` holds the fields this kind declares. The resource's own name is `self.metadata.name`.";

const chosenBy = (source: string) => ({ [EXPANSION_MARKER]: "if", if: cel(source), then: 1, else: 2 });

describe("the kernel's undeclared `self.name` refusal", () => {
  it.each([
    [
      "the resource's name, under an open schema",
      templated({ additionalProperties: true }, cel("'x' + self.name")),
      "Telo.Definition 'Read': `inputs.sql` reads `self.name`, but the kind declares no field `name`." + OWN_NAME,
    ],
    [
      "a literal index, under a closed schema",
      templated({ additionalProperties: false }, cel("self['name']")),
      "Telo.Definition 'Read': `inputs.sql` reads `self.name`, but the kind declares no field `name`." + OWN_NAME,
    ],
    [
      "a presence test deciding a branch",
      templated({}, 1, chosenBy("has(self.name)")),
      "Telo.Definition 'Read': `resources[0].value.if` reads `self.name`, but the kind declares no field `name`." + OWN_NAME,
    ],
    [
      "an ancestor's field behind `base:`",
      inheriting({ base: { name: cel("self.title") } }),
      "Telo.Definition 'Child': `result.name` reads `self.name`, but the kind declares no field `name`." + OWN_NAME,
    ],
  ])("refuses %s", async (_, manifest, message) => {
    expect(await createKindDocument(manifest, PARENT)).toEqual({ code: "ERR_CEL_UNKNOWN_FIELD", message: expect.stringContaining(message) });
  }, 60_000);

  it.each([
    ["a declared field", templated({ properties: { name: { type: "string" } } }, cel("self.name"))],
    [
      "a field declared in an `allOf` branch",
      templated({ allOf: [{ properties: { name: { type: "string" } } }] }, cel("self.name")),
    ],
    ["an ancestor's field without `base:`", inheriting({})],
    ["any other undeclared field", templated({ additionalProperties: false }, cel("self.tabel"))],
    ["any other undeclared field deciding a branch", templated({}, 1, chosenBy("has(self.tabel)"))],
    ["`self` bound by the expression itself", templated({}, cel("[{'a': 1}].map(self, self.a)"))],
  ])("registers %s", async (_, manifest) => {
    expect(await createKindDocument(manifest, PARENT)).toBeUndefined();
  }, 60_000);

  it.each(throughReferences(true))("registers `self.name` declared through %s", async (_, schema) => {
    expect(await createKindDocument(templated(schema, cel("self.name")), PARENT)).toBeUndefined();
  }, 60_000);

  it.each(throughReferences(false))("refuses `self.name` beside %s", async (_, schema) => {
    expect((await createKindDocument(templated(schema, cel("self.name")), PARENT))?.code).toBe("ERR_CEL_UNKNOWN_FIELD");
  }, 60_000);

  it("defers a kind whose named shape is not loaded yet, and only where `name` could be the shape's", async () => {
    const pending = (sql: unknown, more = {}) => templated({ allOf: [{ $ref: "telo:Lib/Later" }], ...more }, sql);
    expect(await createKindDocument(pending(cel("self.name")), PARENT)).toEqual({
      code: "ERR_LOCAL_REF_PENDING",
      message: expect.stringContaining("Telo.Definition 'Read': the shape 'telo:Lib/Later' its schema references is not loaded yet."),
    });
    expect(await createKindDocument(pending(cel("self.name"), { properties: { name: { type: "string" } } }), PARENT)).toBeUndefined();
    expect(await createKindDocument(pending(cel("self.title")), PARENT)).toBeUndefined();
  }, 60_000);
});
