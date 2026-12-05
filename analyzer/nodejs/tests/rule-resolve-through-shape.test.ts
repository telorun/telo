import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A rule's `resolve:` / `resolveSelf:` pointer crossing a member declared as a
 * `$ref` — to a local `$defs` member, to a named shape, or a JSON Pointer into
 * one — gives the verdict the member written inline gives: in the module
 * declaring the kinds, and in an application using a library's kinds.
 */

const ENTRIES = `{ type: object, additionalProperties: { type: object, properties: { language: { x-telo-ref: { kind: Self.Language, use: dependency } } } } }`;
const OPTIONS = `{ type: object, properties: { fallback: { x-telo-ref: { kind: Self.Language, use: dependency } } } }`;

type Form = "inline" | "local" | "shape" | "pointer" | "sibling";

const MEMBERS: Record<Form, { entries: string; options: string; defs: string }> = {
  inline: { entries: ENTRIES, options: OPTIONS, defs: "" },
  local: {
    entries: `{ $ref: "#/$defs/Entries" }`,
    options: `{ $ref: "#/$defs/Options" }`,
    defs: `\n  $defs: { Entries: ${ENTRIES}, Options: ${OPTIONS} }`,
  },
  shape: { entries: `{ $ref: "telo://Self/Entries" }`, options: `{ $ref: "telo://Self/Options" }`, defs: "" },
  sibling: { entries: `{ $ref: "telo:MODULE/Entries" }`, options: `{ $ref: "telo:MODULE/Options" }`, defs: "" },
  pointer: {
    entries: `{ $ref: "telo://Self/Holder#/properties/entries" }`,
    options: `{ $ref: "telo://Self/Holder#/properties/options" }`,
    defs: "",
  },
};

const kinds = (form: Form, module: string) => `kind: Telo.JsonSchema
metadata: { name: Entries }
schema: ${ENTRIES}
---
kind: Telo.JsonSchema
metadata: { name: Options }
schema: ${OPTIONS}
---
kind: Telo.JsonSchema
metadata: { name: Holder }
schema: { type: object, properties: { entries: ${ENTRIES}, options: ${OPTIONS} } }
---
kind: Telo.Definition
metadata: { name: Language }
capability: Telo.Service
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    code: { type: string }
    options: ${MEMBERS[form].options.replace("MODULE", module)}${MEMBERS[form].defs}
  x-telo-referrer-rules:
    - referrer: Self.Recognizer
      resolve: [/entries/*/language]
      condition: !cel "referrer.entries.all(k, referrer.entries[k].language.code != '')"
      code: ENTRY_UNCODED
      message: lists a language with no code.
    - referrer: Self.Recognizer
      resolveSelf: [/options/fallback]
      condition: !cel "!has(self.options) || self.options.fallback.code != self.code"
      code: FALLBACK_SAME_CODE
      message: falls back to a language of its own code.
---
kind: Telo.Definition
metadata: { name: Recognizer }
capability: Telo.Service
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    entries: ${MEMBERS[form].entries.replace("MODULE", module)}${MEMBERS[form].defs}
  x-telo-resource-rules:
    - resolve: [/entries/*/language]
      in: /entries
      condition: !cel "self.entries.filter(k, self.entries[k].language.code == this.language.code).size() == 1"
      code: CODE_DUPLICATE
      message: lists two languages of one code.
    - resolve: [/entries/*/language/options/fallback]
      in: /entries
      condition: !cel "!has(this.language.options) || this.language.options.fallback.code != ''"
      code: FALLBACK_UNCODED
      message: lists a language falling back to one with no code.
`;

const resources = (prefix: string) => `kind: ${prefix}.Language
metadata: { name: und }
code: ""
---
kind: ${prefix}.Language
metadata: { name: eng }
code: eng
options: { fallback: !ref engToo }
---
kind: ${prefix}.Language
metadata: { name: engToo }
code: eng
---
kind: ${prefix}.Language
metadata: { name: fra }
code: fra
options: { fallback: !ref und }
---
kind: ${prefix}.Recognizer
metadata: { name: recognizer }
entries: { a: { language: !ref eng }, b: { language: !ref engToo }, c: { language: !ref und }, d: { language: !ref fra } }
`;

type Where = "application" | "library";

const files = (form: Form, where: Where): Record<string, string> =>
  where === "application"
    ? { "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: App }\n---\n${kinds(form, "App")}---\n${resources("App")}` }
    : {
        "/lib/telo.yaml": `kind: Telo.Library\nmetadata: { name: Lib }\nexports: { resources: [Entries, Options, Holder] }\n---\n${kinds(form, "Lib")}`,
        "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: App }\nimports: { L: ../lib/telo.yaml }\n---\n${resources("L")}`,
      };

const source = (texts: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = texts[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function ruleFindings(form: Form, where: Where) {
  const graph = await new Loader([source(files(form, where))]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => /^(RESOURCE|REFERRER)_RULE_/.test(String(d.code)))
    .map((d) => [d.code, (d.data as { rule?: string } | undefined)?.rule, d.data?.path]);
}

describe("a rule's resolve: through a $ref", () => {
  it.each(["application", "library"] as const)(
    "judges as the member written inline, the kinds declared in the %s",
    async (where) => {
      const inline = await ruleFindings("inline", where);
      expect(inline).toEqual([
        ["RESOURCE_RULE_VIOLATED", "CODE_DUPLICATE", "entries.a"],
        ["REFERRER_RULE_VIOLATED", "FALLBACK_SAME_CODE", "entries.a.language"],
        ["REFERRER_RULE_VIOLATED", "ENTRY_UNCODED", "entries.a.language"],
        ["RESOURCE_RULE_VIOLATED", "CODE_DUPLICATE", "entries.b"],
        ["REFERRER_RULE_VIOLATED", "ENTRY_UNCODED", "entries.b.language"],
        ["REFERRER_RULE_VIOLATED", "ENTRY_UNCODED", "entries.c.language"],
        ["RESOURCE_RULE_VIOLATED", "FALLBACK_UNCODED", "entries.d"],
        ["REFERRER_RULE_VIOLATED", "ENTRY_UNCODED", "entries.d.language"],
      ]);
      for (const form of ["local", "shape", "pointer", "sibling"] as const) {
        expect([form, await ruleFindings(form, where)]).toEqual([form, inline]);
      }
    },
    120_000,
  );
});
