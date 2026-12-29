import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import { referrerRuleSubjectReads } from "../src/referrer-rule.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A rule's `resolve:` / `resolveSelf:` pointer over a tree: repeated groups, and a pointer
 * following a recursive shape another module declares to any depth.
 */

const LIBRARY = `kind: Telo.Library
metadata: { name: Trees }
exports: { resources: [Node] }
---
kind: Telo.JsonSchema
metadata: { name: Node }
schema:
  oneOf:
    - { type: object, additionalProperties: false, required: [meter], properties: { meter: { x-telo-ref: { kind: Telo.Provider, use: dependency } } } }
    - { type: object, additionalProperties: false, required: [expr], properties: { expr: { $ref: "telo://Self/Node" } } }
`;

interface Pointers {
  resource?: string;
  self?: string;
  referrer?: string;
  elements?: boolean;
  /** Judges the tree by what its ancestors reach, in place of the zone rule; a variable chooses the tags. */
  ancestors?: boolean;
}

const ELEMENT_RULE = `
  x-telo-referrer-rules:
    - referrer: Self.Meter
      in: /names
      condition: !cel "key != null || this != 'host'"
      code: NAME_IS_HOST
      message: names the host.`;

const ZONE_RULE = (resource: string) => `
    - resolve: ["${resource}"]
      in: "(/expr)*"
      condition: !cel "key != 'meter' || 'zone' in this.tags.names"
      code: METER_UNZONED
      message: reads a meter with no zone.`;

const ANCESTOR_RULE = `
    - resolve: ["/expr(/expr)*/meter/tags"]
      in: "(/expr)*"
      condition: !cel "key != 'meter' || !ancestors.exists(a, has(a.meter) && 'host' in a.meter.tags.names)"
      code: METER_UNDER_HOST
      message: stands under a meter tagged host.`;

const application = ({ resource, self, referrer, elements, ancestors }: Pointers) => `kind: Telo.Application
metadata: { name: App }
imports: { Trees: ../lib/telo.yaml }${ancestors ? "\nvariables: { hosted: { env: HOSTED, type: boolean } }" : ""}
---
kind: Telo.Definition
metadata: { name: Meter }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    tags: { x-telo-ref: { kind: Self.Tags, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Tags }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    names: { type: array, items: { type: string } }${elements ? ELEMENT_RULE : ""}
---
kind: Telo.Definition
metadata: { name: Reading }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    expr: { $ref: "telo://Trees/Node" }
  x-telo-resource-rules:${ancestors ? ANCESTOR_RULE : ZONE_RULE(resource ?? "/expr(/expr)*/meter/tags")}
  x-telo-referrer-rules:
    - referrer: Self.Board
      resolveSelf: ["${self ?? "/expr(/expr)*/meter/tags"}"]
      in: "(/expr)*"
      condition: !cel "key != 'meter' || referrer.by in this.tags.names"
      code: METER_UNTAGGED
      message: reads a meter without the tag the board groups by.
---
kind: Telo.Definition
metadata: { name: Board }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    by: { type: string }
    reading: { x-telo-ref: { kind: Self.Reading, use: dependency } }
    nested:
      type: object
      properties:
        sections:
          type: array
          items: { type: object, properties: { reading: { x-telo-ref: { kind: Self.Reading, use: dependency } } } }
  x-telo-referrer-rules:
    - referrer: Self.Sheet
      resolve: ["${referrer ?? "(/section)*/board"}"]
      condition: !cel "!has(referrer.board) || referrer.board.by != ''"
      code: BOARD_UNGROUPED
      message: is held by a sheet whose board groups by nothing.
---
kind: Telo.Definition
metadata: { name: Sheet }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  $defs:
    section: { type: object, properties: { board: { type: string }, section: { $ref: "#/$defs/section" } } }
  properties:
    target: { x-telo-ref: { kind: Self.Board, use: dependency } }
    board: { x-telo-ref: { kind: Self.Board, use: dependency } }
    section: { $ref: "#/$defs/section" }
---
kind: App.Tags
metadata: { name: zoned }
names: ${ancestors ? '!if { if: !cel "variables.hosted", then: [zone, host], else: [zone] }' : "[zone, host]"}
---
kind: App.Meter
metadata: { name: good }
tags: !ref zoned
---
kind: App.Meter
metadata: { name: bare }
tags: { kind: App.Tags, metadata: { name: bareTags }, names: [] }
---
kind: App.Reading
metadata: { name: deep }
expr: { expr: { expr: { meter: !ref bare } } }
---
kind: App.Reading
metadata: { name: fine }
expr: { expr: { expr: { meter: !ref good } } }
---
kind: App.Board
metadata: { name: deepBoard }
by: zone
reading: !ref deep
---
kind: App.Board
metadata: { name: fineBoard }
by: zone
reading: !ref fine
`;

const source = (texts: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = texts[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function ruleFindings(pointers: Pointers = {}) {
  const texts = { "/lib/telo.yaml": LIBRARY, "/app/telo.yaml": application(pointers) };
  const graph = await new Loader([source(texts)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => /^(RESOURCE|REFERRER)_RULE_(VIOLATED|INVALID|SKIPPED)/.test(String(d.code)));
}

const summary = async (pointers?: Pointers) =>
  (await ruleFindings(pointers)).map((d) => [d.code, (d.data as { rule?: string } | undefined)?.rule, d.data?.path]);

describe("a rule pointer over a tree", () => {
  it("resolves every level of a grouped pointer, through a shape another module declares", async () => {
    expect(await summary()).toEqual([
      ["REFERRER_RULE_VIOLATED", "METER_UNTAGGED", "expr.expr.expr.meter"],
      ["RESOURCE_RULE_VIOLATED", "METER_UNZONED", "expr.expr.expr.meter"],
    ]);
  }, 60_000);

  it("accepts a plain pointer to any depth of the shape and refuses a member it does not declare there", async () => {
    const deep = "/expr/expr/expr/meter/tags";
    expect((await summary({ resource: deep, self: deep })).map(([code]) => code)).toEqual([
      "REFERRER_RULE_VIOLATED",
      "RESOURCE_RULE_VIOLATED",
    ]);
    const misspelt = "/expr/expr/expr/metre/tags";
    const refused = await ruleFindings({ resource: misspelt, self: misspelt });
    const pointers = refused.filter((d) => /\.resolve(Self)?\[0\]$/.test(String(d.data?.path)));
    expect(pointers.map((d) => d.code).sort()).toEqual(["REFERRER_RULE_INVALID", "RESOURCE_RULE_INVALID"]);
  }, 60_000);

  it("refuses a group stepping over a reference in either rule family", async () => {
    const stepping = "/expr(/meter/tags)*";
    const found = await ruleFindings({ resource: stepping, self: stepping, referrer: "(/target/reading)*/board" });
    const invalid = found.filter((d) => String(d.code).endsWith("INVALID"));
    expect(invalid.map((d) => [d.code, /repeated group steps over a reference slot/.test(d.message)])).toEqual(
      expect.arrayContaining([
        ["RESOURCE_RULE_INVALID", true],
        ["REFERRER_RULE_INVALID", true],
      ]),
    );
    expect(invalid).toHaveLength(3);
  }, 60_000);

  it("records what a grouped pointer reads in the declarations it crosses into", () => {
    const [reference] = referrerRuleSubjectReads([
      {
        rule: {
          condition: "key != 'meter' || 'zone' in this.tags.names",
          message: { text: "m" } as never,
          resolveSelf: ["/expr(/expr)*/meter/tags"],
          code: "C",
          severity: "error",
          index: 0,
        },
        moduleNames: new Set(),
      },
    ]).filter((place) => place.kind === "reference");
    expect(reference).toMatchObject({ kind: "reference", keys: ["expr"] });
    const read = reference!.kind === "reference" ? reference!.reads({} as never) : [];
    expect(read).toContainEqual({ kind: "value", keys: ["meter", "tags"] });
  });

  it("binds `key` as null over the elements of a list in a referrer rule", async () => {
    expect((await summary({ elements: true })).filter(([, rule]) => rule === "NAME_IS_HOST")).toEqual([
      ["REFERRER_RULE_VIOLATED", "NAME_IS_HOST", "names[1]"],
    ]);
  }, 60_000);

  it("reads what an ancestor's reference resolves to, in the configurations holding the value", async () => {
    const found = (await ruleFindings({ ancestors: true })).filter((d) => (d.data as { rule?: string }).rule === "METER_UNDER_HOST");
    expect(found.map((d) => d.message)).toEqual([
      "App.Reading/fine at 'expr.expr.expr.meter': stands under a meter tagged host. (when variables.hosted is true)",
    ]);
  }, 60_000);
});
