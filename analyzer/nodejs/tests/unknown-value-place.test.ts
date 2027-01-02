import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import { quotedTexts } from "../src/quoted-place.js";
import type { ManifestSource } from "../src/types.js";

/** A rule that reads an expression says where the author wrote the expression. */

const library = `kind: Telo.Library
metadata: { name: Acme }
exports: { kinds: [Shape, Link, Board, Panel] }
---
kind: Telo.Definition
metadata: { name: Shape }
extends: Telo.Provider
controllers: [pkg:npm/acme@1.0.0]
schema: { type: object, properties: { size: { type: object, properties: { width: { type: integer, x-telo-eval: compile } } } } }
---
kind: Telo.Definition
metadata: { name: Link }
extends: Telo.Provider
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  properties:
    target: { type: object, properties: { url: { type: string, x-telo-eval: compile } } }
    shape: { x-telo-ref: { kind: Self.Shape, use: schema } }
    rows: { type: array, x-telo-eval: compile, items: { type: object, properties: { name: { type: string }, after: { type: string } } } }
  x-telo-resource-rules:
    - { condition: !cel "!has(self.target) || self.target.url != ''", code: URL_EMPTY, message: has an empty url }
    - { in: /rows, condition: !cel "this.name != ''", code: ROW_UNNAMED, message: has no name }
    - { resolve: [/shape], condition: !cel "!has(self.shape) || self.shape.size.width > 0", code: SHAPE_FLAT, message: is flat }
  x-telo-referrer-rules:
    - { condition: !cel "referrer.title != '' && (!has(self.target) || self.target.url != 'x')", code: TITLE_EMPTY, message: has no title }
---
kind: Telo.Definition
metadata: { name: Board }
extends: Telo.Provider
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  properties:
    title: { type: string, default: board, x-telo-eval: compile }
    links: { type: array, items: { x-telo-ref: { kind: Self.Link, use: dependency, inline: true } } }
---
kind: Telo.Definition
metadata: { name: Panel }
extends: Telo.Provider
schema: { type: object, properties: { url: { type: string, x-telo-eval: compile } } }
resources:
  - kind: Self.Board
    metadata: { name: board }
    links: [{ kind: Self.Link, target: { url: !cel "self.url + '/in'" } }]
provide: { kind: Self.Board, name: board }
`;

/** What each skipped rule says: its code, where it is reported, and up to what
 *  is not known; beside the places it quotes. */
async function skipped(body: string) {
  const files: Record<string, string> = {
    library,
    app: `kind: Telo.Application
metadata: { name: App }
variables: { text: { env: TEXT, type: string }, width: { env: WIDTH, type: integer }, rows: { env: ROWS, type: array } }
imports: { Acme: library }
---
${body}`,
  };
  const source: ManifestSource = {
    supports: (url) => url in files,
    read: async (url) => ({ text: files[url]!, source: url }),
    resolveRelative: (_base, relative) => relative,
  };
  const graph = await new Loader([source]).loadGraph("app", { desugarImports: true });
  const found = new StaticAnalyzer().analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) });
  expect(found.filter((d) => d.severity === 1)).toEqual([]);
  return found
    .filter((d) => d.code.endsWith("RULE_SKIPPED"))
    .map((d) => [(d.data as { path: string }).path, d.message.split(", which is not known")[0], (quotedTexts(d) ?? []).map((each) => each.carried)]);
}

const value = "a CEL expression at";

it.each<[string, string, unknown[]]>([
  [
    "the field",
    `{ kind: Acme.Link, metadata: { name: link }, target: { url: !cel "variables.text" } }`,
    ["target.url", `Acme.Link/link: rule 'URL_EMPTY' did not run — the value holds ${value} 'target.url'`, ["target.url"]],
  ],
  [
    "an element's field, beside the element",
    `{ kind: Acme.Link, metadata: { name: link }, rows: [{ name: a }, { name: !cel "variables.text" }] }`,
    ["rows[1]", `Acme.Link/link: rule 'ROW_UNNAMED' did not run at 'rows[1]' — the value holds ${value} 'rows[1].name'`, ["rows[1]", "rows[1].name"]],
  ],
  [
    "the collection, once",
    `{ kind: Acme.Link, metadata: { name: link }, rows: !cel "variables.rows" }`,
    ["rows", `Acme.Link/link: rule 'ROW_UNNAMED' did not run — the value holds ${value} 'rows'`, ["rows"]],
  ],
  [
    "a declaration written inline, in its holder",
    `{ kind: Acme.Link, metadata: { name: link }, shape: { kind: Acme.Shape, size: { width: !cel "variables.width" } } }`,
    ["shape.size.width", `Acme.Link/link: rule 'SHAPE_FLAT' did not run — the value holds ${value} 'shape.size.width'`, ["shape.size.width"]],
  ],
  [
    "a declaration a reference names, past the reference",
    `{ kind: Acme.Link, metadata: { name: link }, shape: !ref shape }\n---\n{ kind: Acme.Shape, metadata: { name: shape }, size: { width: !cel "variables.width" } }`,
    ["shape", `Acme.Link/link: rule 'SHAPE_FLAT' did not run — what 'shape' names holds ${value} 'size.width'`, ["shape"]],
  ],
  [
    "the referrer, beside the reference",
    `{ kind: Acme.Link, metadata: { name: link } }\n---\n{ kind: Acme.Board, metadata: { name: board }, title: !cel "variables.text", links: [!ref link] }`,
    ["links[0]", `Acme.Board/board: rule 'TITLE_EMPTY' from Acme.Link did not run at 'links[0]' — the value holds ${value} 'title'`, ["links[0]", "title"]],
  ],
])("names %s", async (_, body, expected) => {
  expect(await skipped(body)).toEqual([expected]);
});

it("names what a reference's target holds by that declaration", async () => {
  const link = `{ kind: Acme.Link, metadata: { name: link }, target: { url: !cel "variables.text" } }`;
  expect(await skipped(`${link}\n---\n{ kind: Acme.Board, metadata: { name: board }, links: [!ref link] }`)).toContainEqual([
    "links[0]",
    `Acme.Board/board: rule 'TITLE_EMPTY' from Acme.Link did not run at 'links[0]' — Acme.Link/link holds ${value} 'target.url'`,
    ["links[0]"],
  ]);
});

it("names an expression a composite's body writes by its place in the entry", async () => {
  const messages = (await skipped(`{ kind: Acme.Panel, metadata: { name: panel }, url: !cel "variables.text" }`)).map(([, message]) => message);
  const entry = "Acme.Panel/panel: `Acme.Panel` body entry `board`, field";
  expect(messages.sort()).toEqual([
    `${entry} \`links[0].target.url\`: rule 'URL_EMPTY' did not run — the value holds ${value} 'links[0].target.url'`,
    `${entry} \`links[0]\`: the Acme.Board entry 'board': rule 'TITLE_EMPTY' from Acme.Link did not run at 'links[0]' — the value holds ${value} 'links[0].target.url'`,
  ]);
});
