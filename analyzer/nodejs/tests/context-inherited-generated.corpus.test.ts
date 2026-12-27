import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/** Screens of nested holders, templated and `base:` kinds, kinds called without
 *  an input their ancestor names, kinds whose body nests inline declarations and
 *  others of their own, handing on what their consumer writes in a field, an
 *  expression or a declaration, and references, drawn from fixed seeds: a
 *  choice nothing on a screen reads changes no finding of it, whether the
 *  application or a library it loads writes the choice. */

const SCREENS = 24;

// What a page binds, more often than what a panel or a table does or nothing.
const READS = ["tasks[0].id", "tasks[0].id", "tasks[0].id", "string(tasks[0].done)", "locale", "panel.name", "row.id", "tasks[0].titel", "panel.nmae", "rwo.id"];
// What a page's call gives, guarded or not, a panel's root and one bound for the browser alone.
const CALL_READS = ["request.path", "request.path", "request == null ? '' : request.path", "panel.name", "tasks[0].id"];
// In a body: what its kind is configured with, or what it is called with.
const BODY_READS = ["self.word", "self.word", "request == null ? '' : request.user"];
const PATHS = ["tasks", "tasks", "panel.name", "nope.id"];

/** A deterministic sequence of numbers in [0, 1) (mulberry32). */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The documents of one screen — a page, the elements it references and the
 *  kinds it declares — and those of the library declaring its other kinds. */
function screen(seed: number): { readonly body: string; readonly library: string } {
  const next = numbers(seed);
  const pick = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  const shared: string[] = [];
  const documents: string[] = [];
  const own = { Self: [] as string[], Own: [] as string[] };
  const member = (field: string, value: string) => `${field}: ${value}`;
  /** The kind and the fields of one declaration holding `depth` levels: an
   *  element, or in a slot taking `any` component one that inherits no root. */
  const element = (depth: number, any: boolean): readonly string[] => {
    const child = (taking: "any" | "element") => inline(element(depth - 1, taking === "any"));
    const read = `!cel "${pick(READS)}"`;
    const leaves = [() => ["Parts.Label", member("text", read)], () => ["Parts.Label", member("at", `!path "${pick(PATHS)}"`)], ...(any ? [() => ["Decks.Reader", member("text", read)]] : [])];
    if (any && next() < 0.3) return piece(depth);
    if (depth === 0) return pick(leaves)();
    const holders = [
      () => ["Parts.Stack", member("children", `[${Array.from({ length: 1 + Math.floor(next() * 3) }, () => child("any")).join(", ")}]`)],
      () => ["Parts.Panel", member(pick(["child", "drawn"]), child("element"))],
      () => ["Parts.Table", member("data", '!cel "tasks"'), member("columns", `[{ child: ${child("element")} }]`)],
      ...(any ? [() => ["Parts.Fence", member("child", child("element"))]] : []),
      () => ["Decks.Section", member("title", read), member("body", child("any"))],
      () => ["Decks.Titled", member("title", read), member("body", child("any"))],
      () => ["Decks.Banner", member("line", read)],
      () => ["Holds.Pass", member("body", child("any"))],
      () => [pick(["Holds.Enclosed", "Holds.Entered", "Holds.Mapped", "Holds.Handed", "Holds.Bound"]), member("body", child("element"))],
      () => ["Holds.Twice", member("content", child("element"))],
      () => ["Parts.Stack", member("children", `[!ref ${declared(element(depth - 1, true))}, ${pick([child("any"), ...shared.map((name) => `!ref ${name}`)])}]`)],
    ];
    return pick([...holders, ...holders, leaves[0]!])();
  };
  /** One called with a page's request, in kinds taking it, leaving it out by
   *  their contract, their schema root or their template, and in unnamed inline
   *  ones a body writes. */
  const piece = (depth: number): readonly string[] => {
    const read = member("text", `!cel "${pick(CALL_READS)}"`);
    // A library's own, whose body or placement refuses what it reads.
    if (next() < 0.12) return [pick(["Bodies.Within", "Bodies.Handed", "Bodies.Beneath", "Bodies.Takes"])];
    if (depth === 0) return ["Calls.Text", read];
    const child = () => inline(piece(depth - 1));
    if (next() < 0.35) return [templated(), member("word", pick(["a", `!cel "${pick(CALL_READS)}"`])), member("child", child())];
    return pick([
      () => [pick(["Calls.Row", "Calls.Card"]), member("children", `[${child()}, ${pick([child, () => `!ref ${declared(piece(depth - 1))}`, () => `!ref ${pick(["Bodies.placed", "Bodies.shown"])}`])()}]`)],
      () => [pick(["Calls.Quiet", "Calls.Hushed"]), read, member("child", child())],
      () => [
        pick(["Calls.Listed", "Calls.Asking", "Calls.Boxed", "Calls.Reasoned", "Calls.Omitting", "Calls.Still", "Calls.Mapped", "Calls.Handing", "Calls.Narrowed", "Calls.Nested", "Calls.Deep"]),
        member("child", child()),
      ],
    ])();
  };
  /** A kind the screen or its library declares, whose body nests inline
   *  declarations and names its entries. */
  const templated = (): string => {
    const owner = pick(["Self", "Own"] as const);
    const entries: string[] = [];
    const nested = (depth: number): readonly string[] => {
      const read = member("text", `!cel "${pick(BODY_READS)}"`);
      if (depth === 0) return pick([["Calls.Text", read], ["Calls.Text", read], ["Calls.Titled", read.replace("text", "title")], ["Through.Omitted", read]]);
      const child = () => {
        if (next() < 0.2) return '!cel "self.child"';
        if (next() >= 0.25) return inline(nested(depth - 1));
        const [kind, ...fields] = nested(depth - 1);
        const name = `e${entries.length}`;
        entries.push(`  - { kind: ${kind}, metadata: { name: ${name} }, ${fields.join(", ")} }`);
        return `!ref ${name}`;
      };
      return pick([
        () => [pick(["Calls.Row", "Calls.Card"]), member("children", `[${child()}, ${child()}]`)],
        () => [pick(["Calls.Quiet", "Calls.Hushed"]), read, member("child", child())],
        () => [pick(["Calls.Asking", "Calls.Boxed", "Calls.Omitting", "Calls.Mapped", "Calls.Nested", "Calls.Deep", "Through.Around"]), member("child", child())],
        // Another of its own, its fields given what this one's reads.
        ...own[owner].map((_, i) => () => [`Self.K${i}`, read.replace("text", "word"), member("child", child())] as const),
      ])();
    };
    const [kind, ...fields] = nested(2);
    const name = `K${own[owner].length}`;
    own[owner].push(
      `kind: Telo.Definition\nmetadata: { name: ${name} }\nextends: Calls.Piece\nschema: { type: object, properties: { word: { type: string, x-telo-eval: runtime }, child: { x-telo-ref: { kind: Calls.Piece, use: dependency } } } }\ninvoke: !ref root\n` +
        ["resources:", `  - { kind: ${kind}, metadata: { name: root }, ${fields.join(", ")} }`, ...entries].join("\n"),
    );
    return `${owner}.${name}`;
  };
  const inline = ([kind, ...fields]: readonly string[]) => `{ kind: ${kind}, ${fields.join(", ")} }`;
  const declared = ([kind, ...fields]: readonly string[]): string => {
    const name = `shared${shared.length}`;
    shared.push(name);
    documents.push([`kind: ${kind}`, `metadata: { name: ${name} }`, ...fields].join("\n"));
    return name;
  };
  documents.push(`kind: Parts.Page\nmetadata: { name: page }\ncontent: ${inline(element(3, true))}`);
  const library = `kind: Telo.Library\nmetadata: { name: Own }\nimports: { Calls: ../${FIXTURES}/called/kinds, Through: ../${FIXTURES}/through/kinds }`;
  return { body: [...documents, ...own.Self].join("\n---\n"), library: [library, ...own.Own].join("\n---\n") };
}

const FIXTURES = "../__fixtures__/context-inherited";
const IMPORTS = `Parts: ${FIXTURES}/kinds, Decks: ${FIXTURES}/forwarded/kinds, Holds: ${FIXTURES}/held/kinds, Calls: ${FIXTURES}/called/kinds, Bodies: ${FIXTURES}/called/bodies, Through: ${FIXTURES}/through/kinds, Own: ./own`;

const application = (body: string, imports: string, ...more: string[]) =>
  [`kind: Telo.Application\nmetadata: { name: Screens }\nimports: { ${imports} }`, ...more].join("\n") + `\n---\n${body}\n`;

/** Every finding, and the declarations a key read beyond its classes. A choice
 *  words where a value is forwarded for a declaration written in it too, once
 *  per body it passes through. */
async function analysed(name: string, text: string, library: string): Promise<{ found: string[]; beyond: string[] }> {
  const { manifests, moduleDocuments } = await loadGenerated(name, text, library);
  const beyond: string[] = [];
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "read-beyond") beyond.push(`${cost.site} ${cost.declaration.manifest.metadata?.name}`);
  });
  try {
    const said = new StaticAnalyzer()
      .analyze(manifests, { moduleDocuments })
      .map((d) => `${d.severity} ${d.code} ${(d.data as { path?: string } | undefined)?.path}: ${d.message.replace(/'\w+' is forwarded into .* as its own field — /, "")}`);
    return { found: [...new Set(said)].sort(), beyond };
  } finally {
    stop();
  }
}

describe("a screen of inherited roots", () => {
  it("finds the same beside a choice nothing on it reads", async () => {
    const refused: number[] = [];
    for (let seed = 0; seed < SCREENS; seed++) {
      const { body, library } = screen(seed);
      const plain = await analysed(`screen-${seed}.yaml`, application(body, IMPORTS), library);
      refused.push(plain.found.length);
      const beside = {
        "in the application": application(
          `${body}\n---\nkind: Parts.Label\nmetadata: { name: apart }\ntext: !if { if: !cel "variables.framed", then: a, else: b }`,
          IMPORTS,
          "variables: { framed: { env: FRAMED, type: boolean, default: true } }",
        ),
        "in a library": application(body, `${IMPORTS}, Choosing: ${FIXTURES}/held/choosing`),
      };
      for (const [where, text] of Object.entries(beside)) {
        // A key foresees everything its verdict reads.
        expect(await analysed(`screen-${seed}-choice.yaml`, text, library), `seed ${seed}, a choice ${where}:\n${body}\n---\n${library}`).toEqual({ ...plain, beyond: [] });
      }
    }
    // The screens hold accepted ones and refused ones.
    expect(refused).toContain(0);
    expect(refused.filter((count) => count > 0).length).toBeGreaterThan(0);
  }, 300_000);
});
