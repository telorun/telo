import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { locateDiagnostic } from "../src/diagnostic-location.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/** A `metadata.name` written on a declaration a slot holds: the declaration
 *  joins the set it lands in, and is judged where it is written. */

const PRESS = `kind: Telo.Library
metadata: { name: Press }
exports: { kinds: [Section, Reader, Appendix] }
---
kind: Telo.Definition
metadata: { name: Section }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./press.mjs#Section]
schema:
  type: object
  additionalProperties: false
  properties:
    title: { type: string }
    first: { x-telo-ref: { kind: Self.Section, use: dependency } }
    sections: { type: array, items: { x-telo-ref: { kind: Self.Section, use: dependency } } }
---
kind: Telo.Definition
metadata: { name: Reader }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./press.mjs#Reader]
schema: { type: object, additionalProperties: false, properties: { section: { x-telo-ref: { kind: Self.Section, use: dependency } } } }
---
# Its body declares the name the consumer's own tests use.
kind: Telo.Definition
metadata: { name: Appendix }
extends: Telo.Operation
schema: { type: object, additionalProperties: false }
resources:
  - { kind: Self.Section, metadata: { name: whole }, first: { kind: Self.Section, metadata: { name: preface } } }
  - { kind: Self.Reader, metadata: { name: reader }, section: !ref whole }
invoke: !ref reader
`;

const SITE = `kind: Telo.Application
metadata: { name: Site }
imports: { Press: ./press }
`;
const LONG = `variables: { long: { env: LONG, type: boolean, default: true } }
`;

function memorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const at = url.endsWith(".yaml") ? url : `${url}/telo.yaml`;
      return { text: files[at]!, source: at };
    },
    resolveRelative: (base, relative) => new URL(relative, `file://${base}`).pathname,
  };
}

/** Each finding of `telo check` on the application `documents` complete: its
 *  code, the text it is reported at, and the configurations it is limited to. */
async function check(documents: string, press = PRESS) {
  const text = `${SITE}${documents.includes("variables.long") ? LONG : ""}---\n${documents}`;
  const source = memorySource({ "/site/telo.yaml": text, "/site/press/telo.yaml": press });
  const graph = await new Loader([source]).loadGraph("/site/telo.yaml", { desugarImports: true, migrate: true });
  const { diagnostics } = await analyzeLoadedGraph(graph, { registry: new AnalysisRegistry() });
  return diagnostics.map((d) => {
    const at = locateDiagnostic(graph, d)!;
    const line = (at.file === "/site/press/telo.yaml" ? press : text).split("\n")[at.range.start.line]!;
    return { code: d.code, message: d.message, at: line.slice(at.range.start.character) };
  });
}
const brief = (findings: Awaited<ReturnType<typeof check>>) => findings.map(({ code, at }) => `${code} ${at}`);

describe("two declarations of one name", () => {
  it("are refused at the later one written, whichever slot holds either", async () => {
    const found = await check(`kind: Press.Section
metadata: { name: cover }
sections:
  - { kind: Press.Section, metadata: { name: preface }, title: one }
  - { kind: Press.Section, metadata: { name: preface }, title: two }
`);
    expect(brief(found)).toEqual(["DUPLICATE_RESOURCE_NAME preface }, title: two }"]);
  });

  it("are refused in the configurations holding both", async () => {
    const found = await check(`kind: Press.Section
metadata: { name: cover }
sections:
  - { kind: Press.Section, metadata: { name: preface } }
  - !if
    if: !cel "variables.long"
    then: { kind: Press.Section, metadata: { name: preface } }
    else: { kind: Press.Section, metadata: { name: foreword } }
`);
    expect(found.map((d) => d.code)).toEqual(["DUPLICATE_RESOURCE_NAME"]);
    expect(found[0]!.message).toContain("variables.long");
  });

  it("are two declarations where each is another module's or another body's", async () => {
    const found = await check(`kind: Press.Section
metadata: { name: cover }
first: { kind: Press.Section, metadata: { name: preface } }
---
kind: Telo.Sequence
metadata: { name: read }
steps:
  - { name: a, invoke: { kind: Press.Appendix } }
  - { name: b, invoke: { kind: Press.Appendix } }
  - { name: c, invoke: { kind: Press.Reader, section: !ref preface } }
`);
    expect(found).toEqual([]);
  });
});

describe("a name written on a declaration a slot holds", () => {
  it("is one a reference outside its scope does not resolve", async () => {
    const found = await check(`kind: Telo.Sequence
metadata: { name: read }
with:
  - { kind: Press.Section, metadata: { name: cover }, first: { kind: Press.Section, metadata: { name: preface } } }
  - { kind: Press.Reader, metadata: { name: reader }, section: !ref preface }
steps:
  - { name: a, invoke: !ref reader }
---
kind: Press.Section
metadata: { name: back }
first: !ref preface
`);
    expect(brief(found)).toEqual(["UNRESOLVED_REFERENCE preface"]);
  });

  it("is out of the reach of a step's own target, as any member of the scope is", async () => {
    const found = await check(`kind: Telo.Sequence
metadata: { name: read }
with:
  - { kind: Press.Section, metadata: { name: cover }, first: { kind: Press.Section, metadata: { name: preface } } }
steps:
  - { name: a, invoke: { kind: Press.Reader, section: !ref preface } }
`);
    expect(brief(found)).toEqual(["SCOPED_NAME_OUT_OF_REACH preface } }"]);
  });

  it("is absent where the option writing it is not taken", async () => {
    const found = await check(`kind: Press.Section
metadata: { name: cover }
sections:
  - !if
    if: !cel "variables.long"
    then: { kind: Press.Section, metadata: { name: preface } }
---
kind: Press.Section
metadata: { name: back }
first: !ref preface
`);
    expect(brief(found)).toEqual(["UNRESOLVED_REFERENCE preface"]);
    expect(found[0]!.message).toContain("variables.long");
  });

  it("is held to the naming rules, and the declaration to its kind, where they are written", async () => {
    const found = await check(`kind: Press.Section
metadata: { name: cover }
first:
  kind: Press.Section
  metadata: { name: my-preface }
  first: { kind: Press.Section, metadata: { name: inner }, title: 5 }
`);
    expect(brief(found)).toEqual(["INVALID_NAME my-preface }", "SCHEMA_VIOLATION 5 }"]);
  });

  it("is a name a repeat's item does not declare, since the repeat names what it emits", async () => {
    const definition = `kind: Telo.Definition
metadata: { name: Series }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { parts: { type: array, items: { type: string } } } }
resources:
  - kind: Press.Section
    metadata: { name: whole }
    sections:
      - !for-each
        in: !cel "self.parts"
        emit: { kind: Press.Section, first: { kind: Press.Section, metadata: { name: opening } } }
  - { kind: Press.Reader, metadata: { name: reader }, section: !ref opening }
invoke: !ref reader
---
kind: Telo.Sequence
metadata: { name: read }
steps: [{ name: a, invoke: { kind: Self.Series, parts: [x, y] } }]
`;
    expect(brief(await check(definition))).toEqual(["TEMPLATE_REF_UNKNOWN opening }"]);
  });
});

describe("a scope member's name, in an application holding a choice", () => {
  const list = (chapter: string) => `[{ kind: Press.Reader, metadata: { name: reader } }, { kind: ${chapter}, metadata: { name: chapter } }]`;
  const WRITTEN = list("Press.Section");
  const chosen = (otherwise: string) => `!if { if: !cel "variables.long", then: ${WRITTEN}, else: ${otherwise} }`;
  /** A sequence with the scope `members` and `targets`, declared by name or
   *  held unnamed by a step of another. */
  const sequences = (members: string, targets: string) => {
    const body = `with: ${members}, targets: ${targets}, steps: [{ name: a, value: 1 }]`;
    const choice = `---\nkind: Press.Section\nmetadata: { name: cover }\ntitle: !if { if: !cel "variables.long", then: a, else: b }\n`;
    return [
      `{ kind: Telo.Sequence, metadata: { name: read }, ${body} }\n${choice}`,
      `kind: Telo.Sequence\nmetadata: { name: outer }\nsteps: [{ name: only, invoke: { kind: Telo.Sequence, ${body} } }]\n${choice}`,
    ];
  };

  it.each([
    ["a member", "[!ref reader]"],
    ["a declaration named in place", "[{ kind: Press.Reader, metadata: { name: first } }]"],
    ["a member from a declaration written in the region", "[{ kind: Press.Reader, section: !ref chapter }]"],
    ["a member from a declaration named in the region", "[{ kind: Press.Reader, metadata: { name: first }, section: !ref chapter }]"],
    ["a member from a scope inside the scope", "[{ kind: Telo.Sequence, with: [], targets: [!ref reader], steps: [{ name: b, value: 1 }] }]"],
  ])("names %s, whether the scope is written or chosen", async (_, targets) => {
    for (const members of [WRITTEN, chosen(WRITTEN)]) {
      for (const documents of sequences(members, targets)) expect(await check(documents), documents).toEqual([]);
    }
  });

  it.each([
    ["the target itself", "!ref nope", ["UNRESOLVED_REFERENCE", "SCHEMA_VIOLATION"]],
    ["a declaration written in the region", "{ kind: Press.Reader, section: !ref nope }", ["UNRESOLVED_REFERENCE"]],
    ["a declaration named in the region", "{ kind: Press.Reader, metadata: { name: first }, section: !ref nope }", ["UNRESOLVED_REFERENCE"]],
  ])("naming nothing is refused in %s", async (where, target, found) => {
    for (const members of [WRITTEN, chosen(WRITTEN)]) {
      for (const documents of sequences(members, `[${target}]`)) {
        const refused = await check(documents);
        expect(refused.map((d) => d.code).sort(), documents).toEqual([...found].sort());
        expect(refused.filter((d) => d.message.includes("(when ")), documents).toEqual([]);
      }
    }
  });

  it("of a kind the slot refuses is refused where the choice declares it so", async () => {
    for (const name of ["", "metadata: { name: first }, "]) {
      for (const documents of sequences(chosen(list("Press.Reader")), `[{ kind: Press.Reader, ${name}section: !ref chapter }]`)) {
        const refused = await check(documents);
        expect(refused.map((d) => d.code), documents).toEqual(["REFERENCE_KIND_MISMATCH"]);
        expect(refused[0]!.message).toContain("(when variables.long is false)");
      }
    }
  });
});

describe("a library exporting a declaration another of its own holds", () => {
  const exporting = (documents: string) =>
    PRESS.replace("exports: { kinds: [Section, Reader, Appendix] }", "variables: { full: { type: boolean, default: true } }\nexports: { kinds: [Section], resources: [preface] }").replace(
      /---\n# Its body[^]*$/,
      `---\n${documents}`,
    );
  const reading = `kind: Press.Section
metadata: { name: back }
title: !cel "resources.Press.preface.title"
first: !ref Press.preface
`;

  it("exports it by its name", async () => {
    const press = exporting("kind: Self.Section\nmetadata: { name: book }\nfirst: { kind: Self.Section, metadata: { name: preface }, title: x }\n");
    expect(await check(reading, press)).toEqual([]);
  });

  it("names one it does not declare as any unknown export", async () => {
    const press = exporting("kind: Self.Section\nmetadata: { name: book }\nfirst: { kind: Self.Section, title: x }\n");
    expect((await check(reading, press)).map((d) => d.code)).toContain("EXPORT_RESOURCE_UNKNOWN");
  });
});
