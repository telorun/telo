import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import { DiagnosticSeverity, type ManifestSource } from "../src/types.js";

/** A text in a branch of a library's template is one the library shows,
 *  whatever decides the branch and whoever consumes the template. */
function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const file = url in files ? url : `${url.replace(/\/$/, "")}/telo.yaml`;
      const text = files[file];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: file };
    },
    resolveRelative: (base, relative) => new URL(relative, `file://${base}`).pathname,
  };
}

/** What `telo check` finds under `code`, as the data path and the message. */
async function findings(files: Record<string, string>, entry: string, code: string): Promise<[string, string][]> {
  const graph = await new Loader([inMemorySource({ "/words/telo.yaml": WORDS, ...files })]).loadGraph(entry, { desugarImports: true });
  const diagnostics = new StaticAnalyzer().analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) });
  expect(diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error)).toEqual([]);
  return diagnostics.filter((d) => d.code === code).map((d) => [String((d.data as { path?: string }).path), d.message]);
}

const WORDS = `kind: Telo.Library
metadata: { name: AcmeWords }
lang: en
exports: { kinds: [Say, Sign, Board, Loud], resources: [say] }
---
kind: Telo.Definition
metadata: { name: Say }
extends: Telo.Callable
deterministic: true
controllers: [pkg:npm/none@0.0.0]
params: [{ name: text, schema: { $ref: "telo://manifest#/$defs/Text" } }]
returns: { schema: { type: string } }
---
kind: Self.Say
metadata: { name: say }
---
kind: Telo.Definition
metadata: { name: Sign }
extends: Telo.Operation
controllers: [pkg:npm/none@0.0.0]
outputType: { kind: Telo.JsonSchema, schema: { type: object } }
schema:
  type: object
  properties:
    text: { $ref: "telo://manifest#/$defs/Text" }
    spoken: { type: string, x-telo-eval: compile }
---
kind: Telo.Definition
metadata: { name: Board }
extends: Telo.Operation
controllers: [pkg:npm/none@0.0.0]
outputType: { kind: Telo.JsonSchema, schema: { type: object } }
schema:
  type: object
  properties:
    rows:
      type: array
      items:
        type: object
        properties:
          text: { $ref: "telo://manifest#/$defs/Text" }
          spoken: { type: string, x-telo-eval: compile }
          beside: { x-telo-ref: { kind: Telo.Operation, use: call } }
          only:
            anyOf:
              - type: object
                additionalProperties: false
                required: [left]
                properties: { left: { $ref: "telo://manifest#/$defs/Text" } }
              - type: object
                additionalProperties: false
                required: [right]
                properties: { right: { $ref: "telo://manifest#/$defs/Text" } }
    signs: { type: object, additionalProperties: { $ref: "telo://manifest#/$defs/Text" } }
---
kind: Telo.Definition
metadata: { name: Loud }
extends: Telo.Operation
controllers: [pkg:npm/none@0.0.0]
schema: { type: object }
throws:
  codes:
    ERR_TOO_LOUD: { description: Too loud., displayMessage: "Turn it down." }
`;

/** Every text the library writes. */
const TEXTS = [
  "Turn it down.",
  "Entry literal",
  "Entry call",
  "Row literal",
  "Row call",
  "Other row call",
  "Nested call",
  "Circle call",
  "Square call",
  "Default call",
  "Input call",
  "Setting call",
  "Inline literal",
  "Inline call",
  "Left literal",
  "Right literal",
  "Early literal",
  "Late literal",
  "Repeated literal",
  "Spliced literal",
  "Plain inline",
  "Plain step",
  "Branch step",
  "Top inline",
  "Plain call",
];

const CATALOG = [...TEXTS, "Shown nowhere"]
  .map((text) => `  - { text: ${text}, translation: Tekst${/^(Early|Late)/.test(text) ? ", context: time" : ""} }`)
  .join("\n");

/** The text a finding at a catalog entry is about. */
const catalogText = ([path]: [string, string]) => [...TEXTS, "Shown nowhere"][Number(/^texts\[(\d+)\]/.exec(path)![1])];

/** A library writing each of {@link TEXTS} once, its template all but one of
 *  them and most in a branch, and a catalog of them and a text it never shows. */
const DESK = `kind: Telo.Library
metadata: { name: AcmeDesk }
lang: en
imports: { Words: ../words }
variables: { loud: { type: boolean, default: false } }
exports: { kinds: [Desk], resources: [polish] }
---
kind: Telo.Definition
metadata: { name: Desk }
extends: Telo.Operation
schema:
  type: object
  additionalProperties: false
  properties:
    open: { type: object, additionalProperties: false, properties: { late: { type: boolean } } }
    mail: { type: string }
    names: { type: array, items: { type: string }, default: [] }
    shape: { type: string, enum: [circle, square, line], default: line }
inputType: { kind: Telo.JsonSchema, schema: { type: object } }
outputType: { kind: Telo.JsonSchema, schema: { type: object } }
resources:
  - !if
    metadata: { name: sign }
    if: !cel "has(self.open) && !has(self.mail)"
    then: { kind: Words.Sign, text: Entry literal, spoken: !cel "Words.say('Entry call')" }
    else: { kind: Words.Sign }
  - !if
    metadata: { name: loud }
    if: !cel "has(self.open) && !has(self.mail)"
    then: { kind: Words.Loud }
  - kind: Words.Board
    metadata: { name: board }
    rows:
      - !if
        if: !cel "has(self.open) && !has(self.mail)"
        then: { text: Row literal, spoken: !cel "Words.say('Row call')" }
      - !if
        if: !cel "has(self.open) && has(self.mail)"
        then: { spoken: !cel "Words.say('Other row call')" }
      - !if
        if: !cel "!has(self.open)"
        then:
          spoken: !if
            if: !cel "has(self.mail)"
            then: !cel "Words.say('Nested call')"
            else: quiet
      - !switch
        switch: !cel "self.shape"
        cases:
          circle: { spoken: !cel "Words.say('Circle call')" }
          square: { spoken: !cel "Words.say('Square call')" }
        default: { spoken: !cel "Words.say('Default call')" }
      - !if
        if: !cel "variables.loud"
        then: { spoken: !cel "Words.say('Setting call')" }
      - !if
        if: !cel "has(self.open) && !has(self.mail)"
        then: { beside: { kind: Words.Sign, text: Inline literal, spoken: !cel "Words.say('Inline call')" } }
      - only:
          left: !if
            if: !cel "has(self.open)"
            then: Left literal
          right: !if
            if: !cel "!has(self.open)"
            then: Right literal
      - text:
          text: !if
            if: !cel "has(self.open)"
            then: Early literal
            else: Late literal
          context: time
      - !for-each
        in: !cel "self.names"
        emit: { text: Repeated literal }
      - { beside: { kind: Words.Sign, text: Plain inline } }
      - { spoken: !cel "Words.say('Plain call')" }
    signs:
      "...": !for-each
        in: !cel "self.names"
        as: name
        key: !cel "name"
        emit: Spliced literal
  - kind: Telo.Sequence
    metadata: { name: steps }
    steps:
      - { name: one, invoke: { kind: Words.Sign, text: Plain step } }
      - !if
        if: !cel "has(self.mail)"
        then: { name: two, invoke: { kind: Words.Sign, text: Branch step } }
invoke: !ref board
inputs: !if
  if: !cel "has(self.open) && !has(self.mail)"
  then: { said: !cel "Words.say('Input call')" }
  else: {}
---
kind: Words.Board
metadata: { name: top }
rows: [{ beside: { kind: Words.Sign, text: Top inline } }]
---
kind: Telo.TextTranslations
metadata: { name: polish }
lang: pl
texts:
${CATALOG}
`;

/** An application whose one desk takes no `open` branch, listing a catalog of `texts`. */
const application = (texts: string) => `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { Desk: ../desk }
translations: { catalogs: [!ref polish] }
---
kind: Desk.Desk
metadata: { name: desk }
mail: a
---
kind: Telo.TextTranslations
metadata: { name: polish }
lang: pl
texts:${texts}
`;

describe("a text in a branch of a library's template", () => {
  it("is shown by the library in its own check, whatever decides the branch", async () => {
    const unused = await findings({ "/desk/telo.yaml": DESK }, "/desk/telo.yaml", "MESSAGE_TEXT_UNUSED");
    expect(unused.map(catalogText)).toEqual(["Shown nowhere"]);
  });

  it("is a text an importer not taking the branch may translate", async () => {
    const files = { "/desk/telo.yaml": DESK, "/app/telo.yaml": application(`\n${CATALOG}`) };
    const unused = await findings(files, "/app/telo.yaml", "MESSAGE_TEXT_UNUSED");
    expect(unused.map(catalogText)).toEqual(["Shown nowhere"]);
  });

  it("is a text an importer not taking the branch is warned to translate", async () => {
    const files = { "/desk/telo.yaml": DESK, "/app/telo.yaml": application(" []") };
    const missing = await findings(files, "/app/telo.yaml", "MESSAGE_TRANSLATION_MISSING");
    expect(missing).toHaveLength(1);
    const named = [...missing[0]![1].replace(/ \(context "time"\)/g, "").matchAll(/"([^"]+)"/g)].map(([, text]) => text);
    expect(named.sort()).toEqual([...TEXTS].sort());
  });
});
