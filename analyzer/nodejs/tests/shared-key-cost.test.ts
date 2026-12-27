import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/** A node's own keys, whether a kind's body, its `!if`-holding body or a page
 *  writes it, are judged with its siblings': twice the nodes judge no more. And
 *  what holds a node is read once for every key reading it, however deep. */

const text = (i: number) => `{ kind: Calls.Card, children: [{ kind: Calls.Text, text: !cel "request == null ? 'a${i}' : request.user" }] }`;
const APART = `kind: Calls.Text\nmetadata: { name: apart }\ntext: !if { if: !cel "variables.framed", then: a, else: b }`;
const HEAD = (choice: boolean) =>
  `kind: Telo.Application\nmetadata: { name: Wide }\nimports: { Calls: ../__fixtures__/context-inherited/called/kinds }` +
  (choice ? "\nvariables: { framed: { env: FRAMED, type: boolean, default: true } }" : "");
const kind = (children: string) =>
  [
    `kind: Telo.Definition\nmetadata: { name: Big }\nextends: Calls.Piece\nschema: { type: object, properties: { word: { type: string } } }`,
    `resources: [{ kind: Calls.Row, metadata: { name: root }, children: [${children}] }]\ninvoke: !ref root`,
  ].join("\n");
const PLACED = "kind: Calls.Page\nmetadata: { name: page }\nchildren: [{ kind: Self.Big, word: a }]";

const SHAPES = {
  "a body beside a choice": (nodes: string) => [HEAD(true), kind(nodes), PLACED, APART],
  "a body holding a choice": (nodes: string) => [
    HEAD(false),
    kind(`${nodes}, { kind: Calls.Text, text: !if { if: !cel "self.word == 'a'", then: a, else: b } }`),
    PLACED,
  ],
  "a page beside a choice": (nodes: string) => [HEAD(true), `kind: Calls.Page\nmetadata: { name: page }\nchildren: [${nodes}]`, APART],
};

/** The CEL and relation keys judged alone in an analysis of `count` nodes. */
async function judgedAlone(shape: keyof typeof SHAPES, count: number): Promise<number> {
  const nodes = Array.from({ length: count }, (_, i) => text(i)).join(", ");
  const { manifests, moduleDocuments } = await loadGenerated(`shared-key-${count}.yaml`, SHAPES[shape](nodes).join("\n---\n"));
  let alone = 0;
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "door" && cost.family !== "schema") alone++;
  });
  try {
    const found = new StaticAnalyzer().analyze(manifests, { moduleDocuments });
    expect(found.filter((d) => d.severity === 1)).toEqual([]);
  } finally {
    stop();
  }
  return alone;
}

it.each(Object.keys(SHAPES) as (keyof typeof SHAPES)[])("judges as few keys alone at 10 and at 20 nodes of %s", async (shape) => {
  expect(await judgedAlone(shape, 20)).toBe(await judgedAlone(shape, 10));
}, 60_000);

/** How long the text of one key is, over kinds with bodies `depth` deep. */
async function keyTextAt(depth: number): Promise<number> {
  const nested = Array.from({ length: depth }).reduce<string>(
    (inner) => `{ kind: Calls.Card, children: [${inner}] }`,
    `{ kind: Calls.Text, text: !cel "request == null ? '' : request.user" }`,
  );
  const page = `kind: Calls.Page\nmetadata: { name: page }\nchildren: [${nested}]`;
  const { manifests, moduleDocuments } = await loadGenerated(`shared-chain-${depth}.yaml`, [HEAD(true), page, APART].join("\n---\n"));
  const lengths: number[] = [];
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "key-text") lengths.push(cost.text.length);
  });
  try {
    new StaticAnalyzer().analyze(manifests, { moduleDocuments });
  } finally {
    stop();
  }
  return lengths.reduce((sum, length) => sum + length, 0) / lengths.length;
}

it("names what holds a node once per key, not once per way out through it", async () => {
  expect(await keyTextAt(16)).toBeLessThan(2 * (await keyTextAt(8)));
}, 60_000);
