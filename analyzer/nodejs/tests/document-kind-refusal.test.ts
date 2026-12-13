import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import { ManifestSourceFailure } from "../src/sources/source-failure.js";
import type { ManifestSource } from "../src/types.js";

function memorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new ManifestSourceFailure("not-found", `file://${url}`);
      return { text, source: url };
    },
    resolveRelative(base: string, relative: string): string {
      return new URL(relative, `file://${base}`).pathname;
    },
  };
}

async function checked(text: string) {
  const graph = await new Loader([memorySource({ "/ws/telo.yaml": text })]).loadGraph("/ws/telo.yaml", {
    desugarImports: true,
    migrate: true,
  });
  return analyzeLoadedGraph(graph, { registry: new AnalysisRegistry() });
}

const APPLICATION = "kind: Telo.Application\nmetadata: { name: App }\ntargets: []\n";

describe("a document whose kind is not text", () => {
  it.each([
    ["5", "the number 5"],
    ["true", "the boolean true"],
    ["[A.B]", "a list"],
    ["{ a: 1 }", "a mapping or a tagged value"],
  ])("is refused at its kind and not loaded: kind: %s", async (kind, described) => {
    const { diagnostics } = await checked(`${APPLICATION}---\nkind: ${kind}\nmetadata: { name: x }\n`);
    expect(diagnostics.map(({ code, message, range }) => ({ code, message, range }))).toEqual([
      {
        code: "SCHEMA_VIOLATION",
        message:
          "'kind' must be the name of a kind, such as 'Telo.Definition' or '<Alias>.<Kind>', written as text; " +
          `this document's kind is ${described}, so the document is not loaded.`,
        range: { start: { line: 4, character: 6 }, end: { line: 4, character: 6 + kind.length } },
      },
    ]);
  });
});

const codesAndMessages = (diagnostics: readonly { code?: unknown; message: string }[]) =>
  diagnostics.map(({ code, message }) => ({ code, message }));

const KIND_AS_TEXT = "'kind' must be the name of a kind, such as 'Telo.Definition' or '<Alias>.<Kind>', written as text";
const INVOKE_FORM = "must be `!ref <name>` or an inline declaration `{ kind: <Kind>, … }`";
const SEQUENCE = `${APPLICATION.replace("targets: []", "targets: [!ref seq]")}---\nkind: Telo.Sequence\nmetadata: { name: seq }\n`;

describe("a step's invoke that is neither a reference nor an inline declaration", () => {
  it.each([
    ["{ kind: 5, value: 1 }", "a mapping whose 'kind' is the number 5."],
    ["{ value: 1 }", "a mapping with no 'kind'."],
  ])("is refused at the invoke: %s", async (invoke, described) => {
    const { diagnostics } = await checked(`${SEQUENCE}steps:\n  - name: a\n    invoke: ${invoke}\n`);
    expect(codesAndMessages(diagnostics)).toEqual([
      { code: "INVALID_REFERENCE", message: `Telo.Sequence/seq: the step invoke at 'steps[0].invoke' ${INVOKE_FORM}; it is ${described}` },
    ]);
  });
});

it("refuses a scope member whose kind is not text", async () => {
  const { diagnostics } = await checked(
    `${SEQUENCE}with:\n  - { kind: 5, metadata: { name: x } }\nsteps:\n  - { name: a, value: 1 }\n`,
  );
  expect(codesAndMessages(diagnostics)).toEqual([
    {
      code: "SCHEMA_VIOLATION",
      message: `Telo.Sequence/seq: at 'with[0].kind', ${KIND_AS_TEXT}; it is the number 5, so the scope entry declares nothing.`,
    },
  ]);
});

it("refuses a template body's entry, scope member and step invoke whose kind is not text", async () => {
  const text =
    `${APPLICATION}---\nkind: Telo.Definition\nmetadata: { name: Op }\ncapability: Telo.Invocable\nschema: { type: object }\n` +
    "resources:\n  - { kind: 5, metadata: { name: x } }\n  - kind: Telo.Sequence\n    metadata: { name: seq }\n" +
    "    with:\n      - { kind: true, metadata: { name: m } }\n    steps:\n      - { name: a, invoke: { kind: [A.B] } }\n" +
    "invoke: !ref seq\n";
  const { diagnostics } = await checked(text);
  expect(codesAndMessages(diagnostics)).toEqual([
    {
      code: "SCHEMA_VIOLATION",
      message: `Telo.Definition/Op: ${KIND_AS_TEXT}; the 'resources:' entry's kind is the number 5, so no template instance can create it.`,
    },
    {
      code: "SCHEMA_VIOLATION",
      message: `Telo.Definition/Op: at 'with[0].kind' on the Telo.Sequence entry 'seq', ${KIND_AS_TEXT}; it is the boolean true, so the scope entry declares nothing.`,
    },
    {
      code: "INVALID_REFERENCE",
      message: `Telo.Definition/Op: the step invoke at 'steps[0].invoke' on the Telo.Sequence entry 'seq' ${INVOKE_FORM}; it is a mapping whose 'kind' is a list.`,
    },
  ]);
});
