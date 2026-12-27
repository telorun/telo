import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import { planLibraryWriteBack } from "../src/library-migrations/write-back.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

/** A library whose old spellings are a wrapper around an element, a text and a card. */
const LIB = `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [Page, Element, Label, Card, Frame] }
migrations:
  LIB_WRAPPER_DROPPED:
    reason: A wrapper is the element it holds.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, ref], properties: { kind: false, type: { const: wrapper } } }
        remove: [/type]
        move: { /ref: "" }
  LIB_TEXT_RETYPED:
    reason: A text is a label.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, text], properties: { kind: false, type: { const: text } } }
        remove: [/type]
        move: { /text: /content/value }
        set: { kind: Self.Label }
  LIB_CARD_RETYPED:
    reason: A card is a kind.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, items], properties: { kind: false, type: { const: card } } }
        remove: [/type]
        set: { kind: Self.Card }
  LIB_LABEL_LOOK_RENAMED:
    reason: A label's look is its style.
    rules:
      - { rewrite: Self.Label, match: { type: object, required: [look] }, move: { /look: /style } }
---
kind: Telo.JsonSchema
metadata: { name: Node }
schema: { x-telo-ref: { kind: Self.Element, use: dependency } }
---
kind: Telo.Abstract
metadata: { name: Element }
extends: Telo.Operation
---
kind: Telo.Definition
metadata: { name: Label }
extends: Self.Element
schema:
  type: object
  additionalProperties: false
  properties: { content: { type: object, properties: { value: { type: string } } }, style: { type: string } }
---
kind: Telo.Definition
metadata: { name: Card }
extends: Self.Element
schema:
  type: object
  additionalProperties: false
  properties: { items: { type: array, items: { $ref: "telo://Self/Node" } }, style: { type: string } }
---
kind: Telo.Definition
metadata: { name: Frame }
extends: Self.Element
schema:
  type: object
  additionalProperties: false
  properties: { body: { $ref: "telo://Self/Node" } }
---
kind: Telo.Definition
metadata: { name: Page }
extends: Telo.Operation
schema:
  type: object
  additionalProperties: false
  properties: { children: { type: array, items: { $ref: "telo://Self/Node" } } }
`;

const header = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { L: ../lib/telo.yaml }
targets: []
---
`;

/** What `telo migrate` writes for `page`, and the property that matters: the file
 *  read again is the tree the load rewrote, and migrating it again changes nothing. */
async function migrated(page: string, refused?: string[], lib = LIB): Promise<{ text: string; dropped: string[] }> {
  const source = `${header}${page}`;
  const load = (text: string) =>
    new Loader([inMemorySource({ "/lib/telo.yaml": lib, "/app/telo.yaml": text })]).loadGraph("/app/telo.yaml", {
      desugarImports: true,
      migrate: true,
    });
  const graph = await load(source);
  registerLoadedGraph(graph, new AnalysisRegistry());
  const outcome = graph.libraryMigrations!;
  const record = outcome.records.get(graph.rootSource)!;
  const root = graph.modules.get(graph.rootSource)!;
  const result = planLibraryWriteBack({
    record,
    files: [root.owner, ...root.partials],
    originals: outcome.originals,
    findings: outcome.findings,
    handOvers: outcome.handOvers,
  });
  if (refused) {
    refused.push(...result.unwritable.map((u) => u.reason));
    return { text: "", dropped: [] };
  }
  expect(result.unwritable).toEqual([]);
  let text = source;
  for (const edit of [...(result.edits.get(root.owner.source) ?? [])].sort((a, b) => b.start - a.start)) {
    text = text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
  }
  const again = await load(text);
  registerLoadedGraph(again, new AnalysisRegistry());
  expect(again.libraryMigrations?.records.size ?? 0).toBe(0);
  const plain = (docs: readonly unknown[]) => JSON.parse(JSON.stringify(docs));
  expect(plain(again.entry.owner.manifests)).toEqual(plain(graph.entry.owner.manifests));
  const out = text.slice(header.length);
  const dropped = result.droppedComments.map((c) => c.text);
  // Every comment of the file is written again or named as dropped, and no other is named.
  const commentsIn = (value: string) => [...value.matchAll(/(?:^|\s)(#[^\r\n]*)/g)].map((m) => m[1]!.trimEnd());
  const before = commentsIn(page);
  const after = commentsIn(out);
  for (const comment of before) expect(after.includes(comment) || dropped.includes(comment)).toBe(true);
  for (const comment of dropped) expect(before).toContain(comment);
  // None is written more often than it stood, and one not named dropped as often.
  const times = (list: string[], comment: string) => list.filter((c) => c === comment).length;
  for (const comment of new Set(before)) {
    expect(times(after, comment)).toBeLessThanOrEqual(times(before, comment));
    if (!dropped.includes(comment)) expect(times(after, comment)).toBe(times(before, comment));
  }
  return { text: out, dropped };
}

const PAGES = {
  wrappers: `kind: L.Page
metadata: { name: home }
children:
  # why the card
  - type: wrapper
    ref:
      # why these items
      kind: L.Card # the card
      items:
        # the first one
        - type: text
          text: One # stays
        - type: wrapper
          # the second
          ref: { kind: L.Label, content: { value: "Two" }, look: bold } # trailing wrapper
        - { type: text, text: 'Three' }
`,
  inPlace: `kind: L.Page
metadata: { name: home }
children:
  # outer
  - type: card
    items:
      # middle
      - type: card # middle trailing
        items:
          - { type: card, items: [{ type: text, text: 'deep' }, { type: text, text: "deeper" }] } # flow card
          # a text
          - type: text
            text: Block # block trailing
        style: wide # outer style
`,
  sections: `kind: L.Page
metadata: { name: home }
children:
  # ---- heading ----
  - type: text # the title
    text: Hello

  # why a card
  - type: card
    items:
      # deep
      - { type: text, text: "One" } # stays


      # a wrapper
      - type: wrapper

        # its ref
        ref:
          kind: L.Frame
          # inner content
          body: { type: text, text: x }
      # last, before the dedent

  # after the list

  # and another paragraph
`,
  anchors: `kind: L.Page
metadata: { name: home }
children:
  - type: wrapper
    ref: &card
      kind: L.Card
      items:
        - { type: text, text: One }
  - type: wrapper
    ref: &flow { kind: L.Label, content: { value: "Two" } }
  - type: card
    items: &list
      - { kind: L.Label, content: { value: Three } }
`,
  shared: `kind: L.Page
metadata: { name: home }
children:
  - type: wrapper
    ref: &x { kind: L.Label, content: { value: "Four" } }
  - type: wrapper
    ref: *x
`,
  strayAlias: `kind: L.Page
metadata: { name: home }
children:
  - type: &kind wrapper
    ref: { kind: L.Label, content: { value: One } }
  - { kind: L.Label, style: *kind }
`,
  sharedChanged: `kind: L.Page
metadata: { name: home }
children:
  - type: wrapper
    ref: &c { kind: L.Card, items: [{ type: text, text: One }] }
  - kind: L.Frame
    body: *c
`,
  mixed: `kind: L.Page
metadata: { name: home }
children:
  # level 1
  - type: wrapper
    ref:
      kind: L.Frame # level 2
      body:
        # level 3
        type: card
        items:
          # level 4
          - type: wrapper
            ref:
              kind: L.Frame
              body:
                type: wrapper # level 5
                ref:
                  kind: L.Card
                  items:
                    - type: text # level 6
                      text: Bottom # bottom
`,
};

describe("library migration write-back of nested rewrites", () => {
  it("keeps every comment and quote style of what a wrapper holds, however many rewrites sit inside", async () => {
    const { text, dropped } = await migrated(PAGES.wrappers);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  # why the card
  # why these items
  - kind: L.Card # the card
    items:
      # the first one
      - kind: L.Label
        content:
          value: One # stays
      # the second
      - { kind: L.Label, content: { value: "Two" }, style: bold } # trailing wrapper
      - { kind: L.Label, content: { value: 'Three' } }
`);
    expect(dropped).toEqual([]);
  });

  it("keeps every comment of nodes edited in place at any depth, a key written where the old one stood", async () => {
    const { text, dropped } = await migrated(PAGES.inPlace);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  # outer
  - kind: L.Card
    items:
      # middle
      - kind: L.Card # middle trailing
        items:
          - { kind: L.Card, items: [{ kind: L.Label, content: { value: 'deep' } }, { kind: L.Label, content: { value: "deeper" } }] } # flow card
          # a text
          - kind: L.Label
            content:
              value: Block # block trailing
        style: wide # outer style
`);
    expect(dropped).toEqual([]);
  });

  const blankLines = (value: string) => value.split(/\r?\n/).filter((line) => line.trim() === "").length;

  it("keeps the blank lines and comment paragraphs between entries at any depth", async () => {
    const { text, dropped } = await migrated(PAGES.sections);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  # ---- heading ----
  - kind: L.Label # the title
    content:
      value: Hello

  # why a card
  - kind: L.Card
    items:
      # deep
      - { kind: L.Label, content: { value: "One" } } # stays


      # a wrapper

      # its ref
      - kind: L.Frame
        # inner content
        body: { kind: L.Label, content: { value: x } }
      # last, before the dedent

  # after the list

  # and another paragraph
`);
    expect(dropped).toEqual([]);
    expect(blankLines(text)).toBe(blankLines(PAGES.sections));
  });

  it("writes a CRLF file with CRLF only, and a file with no final newline without one", async () => {
    const crlf = await migrated(PAGES.sections.replace(/\n/g, "\r\n"));
    expect(crlf.text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(crlf.dropped).toEqual([]);
    expect(blankLines(crlf.text)).toBe(blankLines(PAGES.sections));
    const bare = await migrated(PAGES.sections.trimEnd());
    expect(bare.text.endsWith("\n")).toBe(false);
    expect(bare.dropped).toEqual([]);
  });

  it("leaves the comments between the documents of a file where they are", async () => {
    const { text, dropped } = await migrated(`kind: L.Page
metadata: { name: first }
children:
  - { type: text, text: One }
# between the documents
---
# opens the second
kind: L.Page
metadata: { name: second }
children:

  # only child
  - { type: text, text: Two }
# after the second
`);
    expect(text).toBe(`kind: L.Page
metadata: { name: first }
children:
  - { kind: L.Label, content: { value: One } }
# between the documents
---
# opens the second
kind: L.Page
metadata: { name: second }
children:

  # only child
  - { kind: L.Label, content: { value: Two } }
# after the second
`);
    expect(dropped).toEqual([]);
  });

  it("writes an anchor on the moved value, on an unchanged part and on a flow member as written", async () => {
    const { text, dropped } = await migrated(PAGES.anchors);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  - &card
    kind: L.Card
    items:
      - { kind: L.Label, content: { value: One } }
  - &flow { kind: L.Label, content: { value: "Two" } }
  - kind: L.Card
    items: &list
      - { kind: L.Label, content: { value: Three } }
`);
    expect(dropped).toEqual([]);
  });

  it("keeps an alias that reads the member a rewrite writes again", async () => {
    const { text } = await migrated(PAGES.shared);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  - &x { kind: L.Label, content: { value: "Four" } }
  - *x
`);
  });

  it("leaves an alias reading a value a rewrite changes, since the definition is the one written", async () => {
    const { text } = await migrated(PAGES.sharedChanged);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  - &c { kind: L.Card, items: [{ kind: L.Label, content: { value: One } }] }
  - kind: L.Frame
    body: *c
`);
  });

  it("refuses to drop an anchor an alias still reads, and says why", async () => {
    const reasons: string[] = [];
    await migrated(PAGES.strayAlias, reasons);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/defines `&kind`, which `\*kind` at .* reads, and this rewrite no longer writes it\. Write the value out in place of the alias, then run again\./);
  });

  it("drops, and reports, only the comment standing on a removed entry, six levels down", async () => {
    const { text, dropped } = await migrated(PAGES.mixed);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  # level 1
  - kind: L.Frame # level 2
    body:
      # level 3
      kind: L.Card
      items:
        # level 4
        - kind: L.Frame
          body:
            kind: L.Card
            items:
              - kind: L.Label # level 6
                content:
                  value: Bottom # bottom
`);
    expect(dropped).toEqual(["# level 5"]);
  });
});

describe("library migration write-back over the conformance consumers", () => {
  const CONSUMERS = fileURLToPath(new URL("../../library-migration-conformance/consumers/", import.meta.url));
  const fileSource: ManifestSource = {
    supports: (url) => url.startsWith("file://") || isAbsolute(url),
    async read(url) {
      const path = url.startsWith("file://") ? fileURLToPath(url) : url;
      const file = existsSync(path) && statSync(path).isDirectory() ? join(path, "telo.yaml") : path;
      return { text: readFileSync(file, "utf8"), source: pathToFileURL(file).href };
    },
    resolveRelative: (base, relative) =>
      pathToFileURL(resolve(dirname(base.startsWith("file://") ? fileURLToPath(base) : base), relative)).href,
  };

  for (const id of readdirSync(CONSUMERS).filter((name) => !name.startsWith("__"))) {
    const expected = JSON.parse(readFileSync(join(CONSUMERS, id, "expected.json"), "utf8"));
    if (expected.diagnostics.some((d: { code: string }) => d.code === "MIGRATION_FAILED")) continue;
    it(`${id}: the file read again is the tree the load rewrote`, async () => {
      const entry = join(CONSUMERS, id, "telo.yaml");
      const graph = await new Loader([fileSource]).loadGraph(entry, { desugarImports: true, migrate: true });
      registerLoadedGraph(graph, new AnalysisRegistry());
      const outcome = graph.libraryMigrations!;
      const record = outcome.records.get(graph.rootSource);
      if (!record) return;
      const root = graph.modules.get(graph.rootSource)!;
      const result = planLibraryWriteBack({
        record,
        files: [root.owner, ...root.partials],
        originals: outcome.originals,
        findings: outcome.findings,
        handOvers: outcome.handOvers,
      });
      expect(result.unwritable).toEqual([]);
      let text = readFileSync(entry, "utf8");
      for (const edit of [...(result.edits.get(root.owner.source) ?? [])].sort((a, b) => b.start - a.start)) {
        text = text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
      }
      const written = new Map([[root.owner.source, text]]);
      const again = await new Loader([
        {
          ...fileSource,
          async read(url: string) {
            const known = written.get(url.startsWith("file://") ? url : pathToFileURL(url).href);
            return known === undefined ? fileSource.read(url) : { text: known, source: url };
          },
        },
      ]).loadGraph(entry, { desugarImports: true, migrate: true });
      registerLoadedGraph(again, new AnalysisRegistry());
      expect(again.libraryMigrations?.records.has(again.rootSource) ?? false).toBe(false);
      const plain = (docs: readonly unknown[]) => JSON.parse(JSON.stringify(docs));
      expect(plain(again.entry.owner.manifests)).toEqual(plain(graph.entry.owner.manifests));
    });
  }
});

describe("library migration write-back of every scalar style", () => {
  const pad = (n: number) => " ".repeat(n);
  /** A `key:` entry at `n` columns holding a scalar in one style, as lines. */
  const STYLES: Record<string, (key: string, n: number) => string[]> = {
    plain: (k, n) => [`${pad(n)}${k}: value`],
    double: (k, n) => [`${pad(n)}${k}: "a b"`],
    single: (k, n) => [`${pad(n)}${k}: 'a b'`],
    plainTwoLines: (k, n) => [`${pad(n)}${k}: first line`, `${pad(n + 2)}second line`],
    doubleTwoLines: (k, n) => [`${pad(n)}${k}: "first line`, `${pad(n + 4)}second line"`],
    singleTwoLines: (k, n) => [`${pad(n)}${k}: 'first line`, `${pad(n + 2)}second line'`],
    taggedTwoLines: (k, n) => [`${pad(n)}${k}: !cel "row.a == ''`, `${pad(n + 2)}? row.b : row.a"`],
    literal: (k, n) => [`${pad(n)}${k}: |`, `${pad(n + 2)}one`, `${pad(n + 3)}two`, ``, `${pad(n + 2)}three`],
    literalStrip: (k, n) => [`${pad(n)}${k}: |-`, `${pad(n + 2)}one`, `${pad(n + 2)}two`],
    folded: (k, n) => [`${pad(n)}${k}: >`, `${pad(n + 2)}one`, `${pad(n + 2)}two`, ``, `${pad(n + 2)}three`],
    literalKeep: (k, n) => [`${pad(n)}${k}: |+`, `${pad(n + 2)}one`, ``, ``],
    indicator: (k, n) => [`${pad(n)}${k}: |2`, `${pad(n + 4)}two extra`, `${pad(n + 2)}base`],
    foldedIndicator: (k, n) => [`${pad(n)}${k}: >1-`, `${pad(n + 2)}one extra`, `${pad(n + 1)}base`],
    tabs: (k, n) => [`${pad(n)}${k}: |`, `${pad(n + 2)}a\tb`, `${pad(n + 2)}\ttabbed`, `${pad(n + 2)}end`],
    whitespaceLine: (k, n) => [`${pad(n)}${k}: |`, `${pad(n + 2)}x`, `${pad(n + 5)}`, `${pad(n + 2)}y`],
  };

  /** Where the entry stands: under a list item, deeper in a card's items, as a page's body. */
  const POSITIONS: Record<string, { moved: (s: (k: string, n: number) => string[]) => string; carried: (s: (k: string, n: number) => string[]) => string }> = {
    list: {
      moved: (s) => `kind: L.Page\nmetadata: { name: home }\nchildren:\n  - type: text\n${s("text", 4).join("\n")}\n`,
      carried: (s) => `kind: L.Page\nmetadata: { name: home }\nchildren:\n  - type: wrapper\n    ref:\n      kind: L.Label\n      content:\n${s("value", 8).join("\n")}\n`,
    },
    nested: {
      moved: (s) => `kind: L.Page\nmetadata: { name: home }\nchildren:\n  - type: card\n    items:\n      - type: text\n${s("text", 8).join("\n")}\n`,
      carried: (s) =>
        `kind: L.Page\nmetadata: { name: home }\nchildren:\n  - type: card\n    items:\n      - type: wrapper\n        ref:\n          kind: L.Label\n          content:\n${s("value", 12).join("\n")}\n`,
    },
    body: {
      moved: (s) => `kind: L.Frame\nmetadata: { name: home }\nbody:\n  type: text\n${s("text", 2).join("\n")}\n`,
      carried: (s) => `kind: L.Frame\nmetadata: { name: home }\nbody:\n  type: wrapper\n  ref:\n    kind: L.Label\n    content:\n${s("value", 6).join("\n")}\n`,
    },
  };

  for (const [style, lines] of Object.entries(STYLES)) {
    for (const [place, position] of Object.entries(POSITIONS)) {
      for (const way of ["moved", "carried"] as const) {
        it(`${style}, ${place}, ${way}`, async () => {
          const { dropped } = await migrated(position[way](lines));
          expect(dropped).toEqual([]);
        });
      }
    }
  }

  it("moves a flow collection spread over several lines with its entry", async () => {
    const { text } = await migrated(`kind: L.Page
metadata: { name: home }
children:
  - type: wrapper
    ref: { kind: L.Label,
      content: { value: one } }
`);
    expect(text).toBe(`kind: L.Page
metadata: { name: home }
children:
  - { kind: L.Label,
    content: { value: one } }
`);
  });
});

describe("library migration write-back of tagged values and list layouts", () => {
  const pad = (n: number) => " ".repeat(n);
  /** Every tag engine, written as the `text` of a rewritten node. */
  const TAGS: Record<string, string[]> = {
    cel: [`!cel "1 + 1"`],
    interpolate: [`!interpolate "a \${{ 1 }} b"`],
    path: [`!path a.b`],
    sql: [`!sql "select 1"`],
    literal: [`!literal "\${{ x }}"`],
    includeText: [`!include-text ./a.txt`],
    includeBytes: [`!include-bytes ./a.bin`],
    modulePath: [`!module-path ./a.txt`],
    nativePath: [`!native-path lib/a`],
    ref: [`!ref some`],
    if: [`!if`, `  if: !cel "true"`, `  then: a`, `  else: b`],
    switch: [`!switch`, `  value: !cel "1"`, `  cases: { "1": a }`, `  default: b`],
    forEach: [`!for-each`, `  items: !cel "[1]"`, `  do: a`],
  };
  /** A list item holding `lines`, its dash `width` columns wide (0: alone on its line), at column `n`. */
  const item = (n: number, width: number, lines: string[]): string[] =>
    width === 0
      ? [`${pad(n)}-`, ...lines.map((line) => pad(n + 2) + line)]
      : [`${pad(n)}-${pad(width)}${lines[0]}`, ...lines.slice(1).map((line) => pad(n + 1 + width) + line)];
  const text = (value: string[]): string[] => {
    const [first, ...rest] = value;
    return [`type: text`, `text: ${first}`, ...rest.map((line) => `  ${line}`)];
  };
  const direct = (width: number, lines: string[]) => `kind: L.Page\nmetadata: { name: home }\nchildren:\n${item(2, width, lines).join("\n")}\n`;
  const nested = (width: number, lines: string[]) =>
    `kind: L.Page\nmetadata: { name: home }\nchildren:\n  - type: card\n    items:\n${item(6, width, lines).join("\n")}\n`;

  for (const [engine, value] of Object.entries(TAGS)) {
    for (const [place, at] of Object.entries({ direct, nested })) {
      it(`a ${engine} value in a rewritten node, ${place}`, async () => {
        const { dropped } = await migrated(at(1, text(value)));
        expect(dropped).toEqual([]);
      });
    }
  }

  for (const width of [1, 3, 4, 0]) {
    for (const [place, at] of Object.entries({ direct, nested })) {
      it(`a list item with its dash ${width === 0 ? "alone on its line" : `${width} wide`}, ${place}`, async () => {
        const { dropped } = await migrated(at(width, [...text(["a"]), `style: bold`]));
        expect(dropped).toEqual([]);
      });
      it(`a commented list item with its dash ${width === 0 ? "alone on its line" : `${width} wide`}, ${place}`, async () => {
        const { dropped } = await migrated(at(width, [`# why`, ...text(["a"])]));
        expect(dropped).toEqual([]);
      });
    }
  }

  it("compares a tagged value by what its author wrote, not by what a pass stamped on it", async () => {
    const source = `${header}kind: L.Page\nmetadata: { name: home }\nchildren:\n  - type: text\n    text: !module-path ./a.txt\n`;
    const graph = await new Loader([inMemorySource({ "/lib/telo.yaml": LIB, "/app/telo.yaml": source })]).loadGraph("/app/telo.yaml", {
      desugarImports: true,
      migrate: true,
    });
    registerLoadedGraph(graph, new AnalysisRegistry());
    const stamp = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if ((value as { __tagged?: unknown }).__tagged === true) (value as Record<string, unknown>).foundEntry = { kind: "file" };
      for (const child of Object.values(value)) stamp(child);
    };
    for (const document of graph.entry.owner.manifests) stamp(document);
    const outcome = graph.libraryMigrations!;
    const root = graph.modules.get(graph.rootSource)!;
    const result = planLibraryWriteBack({
      record: outcome.records.get(graph.rootSource)!,
      files: [root.owner, ...root.partials],
      originals: outcome.originals,
      findings: outcome.findings,
      handOvers: outcome.handOvers,
    });
    expect(result.unwritable).toEqual([]);
  });

  it("writes a block member moved into a flow collection as a block", async () => {
    const lib = `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [Server] }
migrations:
  LIB_TLS_MOVED:
    reason: The tls settings are listen settings.
    rules:
      - { rewrite: Self.Server, match: { type: object, required: [tls] }, move: { /tls: /listen/tls } }
---
kind: Telo.Definition
metadata: { name: Server }
extends: Telo.Operation
schema:
  type: object
  additionalProperties: false
  properties: { listen: { type: object } }
`;
    const { text } = await migrated(`kind: L.Server
metadata: { name: s }
listen: { port: 80 }
tls:
  cert: a # the cert
  key: b
`, undefined, lib);
    expect(text).toBe(`kind: L.Server
metadata: { name: s }
listen:
  port: 80
  tls:
    cert: a # the cert
    key: b
`);
  });

  it("writes a comment once when its member moves to a new place and another key takes its position", async () => {
    const { text, dropped } = await migrated(`kind: L.Page
metadata: { name: home }
children:
  - type: text
    #c1
    text: x # c2
`);
    expect(dropped).toEqual([]);
    expect(text.match(/#c1/g)).toHaveLength(1);
    expect(text.match(/# c2/g)).toHaveLength(1);
  });

  it("keeps the comments of a flow map laid over several lines", async () => {
    const { text, dropped } = await migrated(`kind: L.Page
metadata: { name: home }
children:
  - {
    look: bold, #c1
    # above the kind
    kind: L.Label, #c2
    content: { value: x },
  } #c3
`);
    expect(dropped).toEqual([]);
    for (const comment of ["#c1", "# above the kind", "#c2", "#c3"]) expect(text.match(new RegExp(comment, "g"))).toHaveLength(1);
  });

  it("keeps the comment after a key whose block value is rewritten", async () => {
    const { text, dropped } = await migrated(`kind: L.Page
metadata: { name: home }
children:
  - type: card
    items: # the items
      - type: text
        text: a
`);
    expect(dropped).toEqual([]);
    expect(text).toContain("items: # the items");
  });

  it("writes a moved scalar that keeps its trailing line breaks as the same value", async () => {
    const { dropped } = await migrated(`kind: L.Page
metadata: { name: home }
children:
  - text: |+ # kept
      line one

    type: text
`);
    expect(dropped).toEqual([]);
  });
});

describe("library migration write-back of choices, tagged items and kept scalars", () => {
  const head = "kind: L.Page\nmetadata: { name: home }\nchildren:\n";

  it("migrates the branches of a choice a wrapper held", async () => {
    const { text } = await migrated(`${head}  - type: wrapper
    ref: !if
      if: !cel "variables.flag"
      then:
        type: text
        text: a
      else:
        type: wrapper
        ref: { type: text, text: b }
`);
    expect(text).not.toContain("type:");
    expect(text).toContain("kind: L.Label");
  });

  it("writes a list item whose dash carries a tag or an anchor", async () => {
    const { text } = await migrated(`${head}  - !if
    if: !cel "variables.flag"
    then:
      type: wrapper
      ref: { type: text, text: a }
  - &shared
    type: wrapper
    ref: { type: text, text: b }
`);
    expect(text).not.toContain("type:");
  });

  it("keeps the brackets of a flow collection holding comments inside another one and under a tag", async () => {
    const { text, dropped } = await migrated(`${head}  - { type: wrapper, ref: !if {
      if: !cel "variables.flag", #c1
      then: {
        look: bold, #c2
        kind: L.Label,
      },
    } }
`);
    expect(dropped).toEqual([]);
    for (const comment of ["#c1", "#c2"]) expect(text.match(new RegExp(comment, "g"))).toHaveLength(1);
  });

  it("keeps a list written level with its key level when its items are rewritten", async () => {
    await migrated(`${head}  - type: card
    items:
    - type: text
      text: a
`);
  });

  it("keeps an entry holding blank lines (`|+`) as it was when the entry after it changes", async () => {
    await migrated(`${head}  - kind: L.Label
    content:
      value: |+
        kept

    look: bold
`);
  });

  it("carries a comment after a key to the key its block value moves to", async () => {
    const { text, dropped } = await migrated(`${head}  - type: wrapper
    ref: # the view
      kind: L.Label
      content: { value: x }
`);
    expect(dropped).toEqual([]);
    expect(text).toContain("# the view");
  });
});
