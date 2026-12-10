import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/**
 * A rule's `message` written as `!interpolate`: its holes are checked at the
 * kind over the rule's bindings, and evaluated on a violation, where a hole
 * that fails never costs the violation and is reported once as a defect.
 */

const cel = (source: string) => makeTaggedSentinel("cel", source);
const interpolate = (source: string) => makeTaggedSentinel("interpolate", source);
const ref = (name: string) => makeTaggedSentinel("ref", name);

const library = { kind: "Telo.Library", metadata: { name: "own", source: "own.yaml" } } as unknown as ResourceManifest;

const kind = (name: string, schema: Record<string, unknown>): ResourceManifest =>
  ({
    kind: "Telo.Definition",
    metadata: { name, module: "own", source: "own.yaml" },
    capability: "Telo.Runnable",
    controllers: ["pkg:telo/local/js?path=./x.mjs#X"],
    schema: { type: "object", ...schema },
  }) as unknown as ResourceManifest;

const resource = (kindName: string, name: string, fields: Record<string, unknown>): ResourceManifest =>
  ({ kind: `own.${kindName}`, metadata: { name, module: "own", source: "own.yaml" }, ...fields }) as unknown as ResourceManifest;

/** The rule findings, in no promised order: sorted. */
const findings = (docs: ResourceManifest[]) =>
  new StaticAnalyzer()
    .analyze(withSyntheticPositions([library, ...docs]))
    .filter((d) => /RULE_(INVALID|VIOLATED)$/.test(String(d.code)))
    .map((d) => ({ code: d.code, path: (d.data as { path?: string }).path, message: d.message }))
    .sort((a, b) => `${a.code}${a.message}`.localeCompare(`${b.code}${b.message}`));

/** A kind whose rule refuses every entry of `/tags`, its message `message`. */
const tagged = (message: string): ResourceManifest =>
  kind("Box", {
    properties: { tags: { type: "object", additionalProperties: { type: "object" } } },
    "x-telo-resource-rules": [{ in: "/tags", condition: cel("false"), code: "TAG_REFUSED", message: interpolate(message) }],
  });

/** A kind whose referrer rule refuses every `Self.Host` reaching it. */
const referenced = (message: string): ResourceManifest[] => [
  kind("Page", {
    "x-telo-referrer-rules": [{ referrer: "Self.Host", condition: cel("false"), code: "HOST_REFUSED", message: interpolate(message) }],
  }),
  kind("Host", { properties: { page: { "x-telo-ref": { kind: "Self.Page", use: "dependency" } } } }),
  resource("Page", "home", {}),
];

describe("a resource rule's interpolated message", () => {
  it("is refused at the kind where a hole does not type-check", () => {
    expect(findings([tagged("tag ${{ key }} is ${{ 1 + 'x' }}")])).toEqual([
      expect.objectContaining({ code: "RESOURCE_RULE_INVALID", path: "schema.x-telo-resource-rules[0].message" }),
    ]);
  });

  it("reports every violation with a failing hole as written, and the hole's defect once", () => {
    const docs = [tagged("tag ${{ key }} holds ${{ this.missing }}"), resource("Box", "b", { tags: { a: {}, b: {} } })];
    expect(findings(docs)).toEqual([
      expect.objectContaining({ code: "RESOURCE_RULE_INVALID", path: "schema.x-telo-resource-rules[0].message" }),
      { code: "RESOURCE_RULE_VIOLATED", path: "tags.a", message: "own.Box/b at 'tags.a': tag a holds ${{ this.missing }}" },
      { code: "RESOURCE_RULE_VIOLATED", path: "tags.b", message: "own.Box/b at 'tags.b': tag b holds ${{ this.missing }}" },
    ]);
  });
});

describe("a rule's interpolated message in its kind's own check", () => {
  it("reads the condition's scope, the rules' own satisfies included", () => {
    const docs = [
      kind("Box", {
        properties: { tags: { type: "object", additionalProperties: { type: "object" } } },
        "x-telo-resource-rules": [
          {
            in: "/tags",
            kinds: { boxes: ["Self.Box"] },
            condition: cel("true"),
            code: "TAG_REFUSED",
            message: interpolate("tag ${{ key }} of a box: ${{ satisfies(self, kinds.boxes) }}"),
          },
        ],
      }),
    ];
    const typing = new StaticAnalyzer().analyze(withSyntheticPositions([library, ...docs])).filter((d) => String(d.code).startsWith("CEL_"));
    expect(typing).toEqual([]);
  });
});

describe("a referrer rule's interpolated message", () => {
  it("is refused at the kind where a hole does not type-check", () => {
    expect(findings(referenced("host ${{ referrer.metadata.name }} is ${{ 1 + 'x' }}"))).toEqual([
      expect.objectContaining({ code: "REFERRER_RULE_INVALID", path: "schema.x-telo-referrer-rules[0].message" }),
    ]);
  });

  it("reports every violation with a failing hole as written, and the hole's defect once", () => {
    const docs = [
      ...referenced("host ${{ referrer.metadata.name }} holds ${{ referrer.missing }}"),
      resource("Host", "a", { page: ref("home") }),
      resource("Host", "b", { page: ref("home") }),
    ];
    expect(findings(docs)).toEqual([
      expect.objectContaining({ code: "REFERRER_RULE_INVALID", path: "schema.x-telo-referrer-rules[0].message" }),
      { code: "REFERRER_RULE_VIOLATED", path: "page", message: "own.Host/a at 'page': required by own.Page — host a holds ${{ referrer.missing }}" },
      { code: "REFERRER_RULE_VIOLATED", path: "page", message: "own.Host/b at 'page': required by own.Page — host b holds ${{ referrer.missing }}" },
    ]);
  });
});
