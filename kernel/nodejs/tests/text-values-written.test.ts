import { mkdtempSync, realpathSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { settleResourceTexts, TextProvenance, WrittenFields } from "../src/text-records.js";
import { makeTaggedSentinel } from "@telorun/templating";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A text's values are judged by what the author wrote at each delegated field,
 * whether the kind receiving them is created directly or through wrappers
 * forwarding its configuration. The load's analysis refuses a literal first, so
 * the kernel's own refusal is exercised on the text pass.
 */
const FIELD = "{ x-telo-eval: { mode: delegated, environment: Self.Painter } }";

const kinds = (card: "member" | "whole") => `
kind: Telo.Application
metadata: { name: WrittenValues, version: 1.0.0 }
---
kind: Telo.CelEnvironment
metadata: { name: Painter }
context: { type: object, properties: {} }
---
kind: Telo.Definition
metadata: { name: Card }
extends: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./probe.mjs#Card
outputType: { type: object }
schema:
  type: object
  properties:
    text: { $ref: "telo://manifest#/$defs/Text" }
    values:
      type: object
      x-telo-text-values-for: /text
      ${card === "whole" ? `x-telo-eval: { mode: delegated, environment: Self.Painter }` : `additionalProperties: ${FIELD}`}
---
kind: Telo.Definition
metadata: { name: Wrap }
extends: Telo.Provider
outputType: { type: object }
schema:
  type: object
  properties:
    text: { $ref: "telo://manifest#/$defs/Text" }
    values:
      type: object
      x-telo-text-values-for: /text
      ${card === "whole" ? `x-telo-eval: { mode: delegated, environment: Self.Painter }` : `additionalProperties: ${FIELD}`}
resources:
  - kind: Self.Card
    metadata: { name: inner }
    text: !cel "self.text"
    values: !cel "self.values"
provide: !ref inner
---
kind: Telo.Definition
metadata: { name: WrapTwice }
extends: Telo.Provider
schema:
  type: object
  properties:
    text: { $ref: "telo://manifest#/$defs/Text" }
    values:
      type: object
      x-telo-text-values-for: /text
      ${card === "whole" ? `x-telo-eval: { mode: delegated, environment: Self.Painter }` : `additionalProperties: ${FIELD}`}
resources:
  - kind: Self.Wrap
    metadata: { name: inner }
    text: !cel "self.text"
    values: !cel "self.values"
provide: !ref inner
`;

async function create(
  holder: "Card" | "Wrap" | "WrapTwice",
  values: string,
  options: { text?: string; card?: "member" | "whole" } = {},
): Promise<{ code?: string; message?: string }> {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "text-values-written-")));
  writeFileSync(path.join(dir, "probe.mjs"), "export const Card = { async create() { return { provide: async () => ({}) }; } };\n");
  writeFileSync(
    path.join(dir, "telo.yaml"),
    `${kinds(options.card ?? "member")}---\nkind: Self.${holder}\nmetadata: { name: subject }\ntext: "${options.text ?? "Hello {$who}"}"\nvalues: ${values}\n`,
  );
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  try {
    await kernel.load(path.join(dir, "telo.yaml"));
    await kernel.boot();
    return {};
  } catch (error: any) {
    return { code: error.code, message: String(error.message) };
  } finally {
    await kernel.teardown().catch(() => undefined);
  }
}

const REFUSED = "ERR_MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED";

describe.each(["Card", "Wrap", "WrapTwice"] as const)("a kernel creating %s", (holder) => {
  it.each([
    ["a !cel", '{ who: !cel "1 + 1" }'],
    ["an !interpolate", '{ who: !interpolate "n${{ 1 }}" }'],
    ["a string", "{ who: Ann }"],
    ["a number", "{ who: 5 }"],
  ])("accepts %s as a text's value", async (_name, values) => {
    expect(await create(holder, values)).toEqual({});
  });

  it("does not judge a whole values map written as an expression", async () => {
    expect(await create(holder, '!cel "{\'who\': 1}"', { card: "whole" })).toEqual({});
  });
});

const SITE = {
  label: "Acme.X/x",
  resolveRef: () => undefined,
  schema: {
    type: "object",
    properties: {
      text: { $ref: "telo://manifest#/$defs/Text" },
      values: {
        type: "object",
        "x-telo-text-values-for": "/text",
        additionalProperties: { "x-telo-eval": { mode: "delegated", environment: "Self.Env" } },
      },
    },
  },
};
const WHOLE_SITE = {
  ...SITE,
  schema: {
    ...SITE.schema,
    properties: { ...SITE.schema.properties, values: { ...SITE.schema.properties.values, "x-telo-eval": { mode: "delegated", environment: "Self.Env" } } },
  },
};

const settle = (site: typeof SITE, values: unknown, written: WrittenFields, receivesRecords: boolean, held: unknown = values) =>
  settleResourceTexts(
    { kind: "Acme.X", metadata: { name: "x" }, text: "Hello {$who}", values: held } as any,
    site,
    TextProvenance.of({ computed: false }),
    receivesRecords,
    written,
  );

describe.each([
  ["receiving a binding", true, (value: unknown) => ({ value })],
  ["forwarding the sentinel", false, (value: unknown) => value],
])("the text pass of a kind %s", (_name, receivesRecords, held) => {
  const members = (who: unknown) => new WrittenFields([{ keys: ["values", "who"], value: who }]);
  const run = (who: unknown) => settle(SITE, { who: held(who) }, members(who), receivesRecords);

  it.each([
    ["a !cel", makeTaggedSentinel("cel", "1")],
    ["an !interpolate", makeTaggedSentinel("interpolate", "a${{ 1 }}")],
    ["a string", "Ann"],
    ["a number", 5],
  ])("accepts %s", (_n, who) => {
    expect(() => run(who)).not.toThrow();
  });

  it.each([
    ["null", null],
    ["a boolean", true],
    ["a list", [1]],
    ["a { value } literal", { value: "x" }],
    ["an { expression } literal", { expression: "x" }],
    ["a { root, path } literal", { root: "r", path: [] }],
  ])("refuses %s", (_n, who) => {
    expect(() => run(who)).toThrow(expect.objectContaining({ code: REFUSED }));
  });

  it("refuses a placeholder with no value", () => {
    expect(() => settle(SITE, {}, new WrittenFields(), receivesRecords)).toThrow(
      expect.objectContaining({ code: "ERR_MESSAGE_PLACEHOLDER_UNBOUND" }),
    );
  });

  it("judges nothing of a whole values map written as an expression", () => {
    const sentinel = makeTaggedSentinel("cel", "{}");
    expect(() => settle(WHOLE_SITE, held(sentinel), new WrittenFields([{ keys: ["values"], value: sentinel }]), receivesRecords)).not.toThrow();
  });

  it("judges the members of a whole values map written as a map", () => {
    const written = { who: { value: "x" } };
    expect(() => settle(WHOLE_SITE, held(written), new WrittenFields([{ keys: ["values"], value: written }]), receivesRecords)).toThrow(
      expect.objectContaining({ code: REFUSED }),
    );
  });
});

it("tells a key named a.b from the path a, b", () => {
  expect(new WrittenFields([{ keys: ["values", "a.b"], value: "x" }]).has(["values", "a", "b"])).toBe(false);
});
