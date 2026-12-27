import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/** Libraries of templated and `base:` kinds held in each other's bodies, drawn
 *  from fixed seeds, held to a model of what each is called with: a call leaving
 *  `request` out reaches everything drawn beneath it, through every place a body
 *  hands a field to. A read is refused exactly where the model says one of those
 *  places has none, by the library's own check and by the application's. */

const LIBRARIES = 24;
const FIXTURES = "../__fixtures__/context-inherited";
const READ = `!cel "request == null ? '' : request.user"`;
// A page always gives one, however many bodies hand on what it writes.
const PAGE_READ = '!cel "request.user"';
const APART = `kind: Calls.Text\nmetadata: { name: apart }\ntext: !if { if: !cel "variables.framed", then: a, else: b }`;

/** Whether a call gives `request`, or some way to a place leaves it out. */
type Given = boolean;

/** One kind drawn: what is given where its body hands each field to. */
interface Kind {
  readonly name: string;
  readonly text: Given;
  readonly child: Given;
}

interface Drawn {
  readonly text: string;
  readonly refused: readonly string[];
}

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

function draw(seed: number): { readonly library: Drawn; readonly page: Drawn } {
  const next = numbers(seed);
  const pick = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  const kinds: Kind[] = [];
  const documents: string[] = [];
  const refused: string[] = [];

  for (let index = 0; index < 4; index++) {
    const name = `K${index}`;
    const mapped = next() < 0.35;
    const called = next() >= 0.2;
    const entries: string[] = [];
    let text: Given = called;
    let child: Given = called;
    /** One declaration at `at` of the body, called with `request` or not. */
    const declaration = (depth: number, given: Given, at: string): string => {
      if (depth === 0) {
        const form = next();
        if (form < 0.4) {
          text &&= given;
          return `{ kind: Calls.Text, text: !cel "self.text" }`;
        }
        if (!given) refused.push(`${name} ${at}.text`);
        return `{ kind: Calls.Text, text: ${READ} }`;
      }
      const held = (inner: Given, slot: string): string => {
        if (next() < 0.3) {
          child &&= inner;
          return `!cel "self.child"`;
        }
        if (mapped || next() >= 0.3) return declaration(depth - 1, inner, `${at}.${slot}`);
        // By name, among the body's entries: its place is known once drawn.
        const entry = entries.length;
        entries.push("");
        entries[entry] = declaration(depth - 1, inner, `resources[${entry + 1}]`).replace("{ kind: ", `{ metadata: { name: e${entry} }, kind: `);
        return `!ref e${entry}`;
      };
      const own = (kind: Kind) => () => {
        const placed = given && kind.text;
        const written = next() < 0.5;
        if (written) text &&= placed;
        else if (!placed) refused.push(`${name} ${at}.text`);
        return `{ kind: Self.${kind.name}, text: ${written ? '!cel "self.text"' : READ}, child: ${held(given && kind.child, "child")} }`;
      };
      return pick([
        () => `{ kind: Calls.Row, children: [${held(given, "children[0]")}, ${held(given, "children[1]")}] }`,
        () => `{ kind: Calls.Card, children: [${held(given, "children[0]")}] }`,
        () => `{ kind: Calls.Boxed, child: ${held(given, "child")} }`,
        () => `{ kind: ${pick(["Calls.Quiet", "Calls.Omitting", "Calls.Mapped"])}, child: ${held(false, "child")} }`,
        ...kinds.flatMap((kind) => [own(kind), own(kind)]),
      ])();
    };
    const place = mapped ? "base.children" : "resources[0].children";
    const children = `[${declaration(3, called, `${place}[0]`)}, ${declaration(1, called, `${place}[1]`)}]`;
    documents.push(
      [
        `kind: Telo.Definition\nmetadata: { name: ${name} }\nextends: Calls.${mapped ? "Row" : "Piece"}`,
        `schema: { type: object, properties: { text: { type: string, x-telo-eval: runtime }, child: { x-telo-ref: { kind: Calls.Piece, use: dependency } } } }`,
        ...(called ? [] : ["inputType: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false } }\ninputs: {}"]),
        mapped
          ? `base: { children: ${children} }`
          : [`invoke: !ref root\nresources:`, `  - { kind: Calls.Row, metadata: { name: root }, children: ${children} }`, ...entries.map((entry) => `  - ${entry}`)].join("\n"),
      ].join("\n"),
    );
    kinds.push({ name, text, child });
  }

  const onPage: string[] = [];
  const placed = (depth: number, given: Given, at: string): string => {
    if (depth === 0) {
      if (!given) onPage.push(`page ${at}.text`);
      return `{ kind: Calls.Text, text: ${PAGE_READ} }`;
    }
    const kind = pick(kinds);
    if (!(given && kind.text)) onPage.push(`page ${at}.text`);
    return `{ kind: Own.${kind.name}, text: ${PAGE_READ}, child: ${placed(depth - 1, given && kind.child, `${at}.child`)} }`;
  };
  const page = `kind: Calls.Page\nmetadata: { name: page }\nchildren: [${placed(2, true, "children[0]")}, ${placed(1, true, "children[1]")}]`;
  return { library: { text: documents.join("\n---\n"), refused }, page: { text: page, refused: onPage } };
}

const header = (kind: string, choice: boolean, imports: string) =>
  `kind: Telo.${kind}\nmetadata: { name: ${kind === "Library" ? "Own" : "Drawn"} }\nimports: { Calls: ${imports}` +
  (kind === "Library" ? " }" : ", Own: ./own }") +
  (choice ? `\nvariables: { framed: { ${kind === "Library" ? "" : "env: FRAMED, "}type: boolean, default: true } }` : "");

/** The places read with no `request`, in the documents of `module`. */
async function refusals(name: string, text: string, inOwn: RegExp, library?: string): Promise<string[]> {
  const { manifests, moduleDocuments } = await loadGenerated(name, text, library);
  const errors = new StaticAnalyzer().analyze(manifests, { moduleDocuments }).filter((d) => d.severity === 1);
  const at = errors.map((d) => {
    const { resource, path } = d.data as { resource?: { name?: string }; path?: string };
    return { place: `${resource?.name} ${path}`, message: d.message };
  });
  const own = at.filter(({ place }) => inOwn.test(place));
  for (const { place, message } of own) expect(message, place).toContain("'request' is not available here");
  return [...new Set(own.map(({ place }) => place))].sort();
}

it("refuses a read exactly where a model of the calls leaves its input out", async () => {
  const counts: number[] = [];
  for (let seed = 0; seed < LIBRARIES; seed++) {
    const { library, page } = draw(seed);
    for (const choice of [false, true]) {
      const documents = [library.text, ...(choice ? [APART] : [])];
      const own = [header("Library", choice, `${FIXTURES}/called/kinds`), ...documents].join("\n---\n");
      expect(await refusals(`library-${seed}-${choice}.yaml`, own, /^K/), `seed ${seed}, its own check, a choice: ${choice}:\n${own}`).toEqual([...new Set(library.refused)].sort());
      const application = [header("Application", choice, `${FIXTURES}/called/kinds`), page.text, ...(choice ? [APART] : [])].join("\n---\n");
      const imported = [header("Library", false, `../${FIXTURES}/called/kinds`), library.text].join("\n---\n");
      expect(await refusals(`page-${seed}-${choice}.yaml`, application, /^page/, imported), `seed ${seed}, an application, a choice: ${choice}:\n${application}\n---\n${imported}`).toEqual([...new Set(page.refused)].sort());
    }
    counts.push(library.refused.length);
  }
  // Libraries refused in no place, and in some.
  expect(counts).toContain(0);
  expect(counts.filter((count) => count > 0).length).toBeGreaterThan(0);
}, 300_000);
