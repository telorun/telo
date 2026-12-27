import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/** Libraries of templated and `base:` kinds held in each other's bodies, whose
 *  own variables decide what a list, a slot and a field of them hold, fed by an
 *  application that decides its own page by the same ones. Drawn from fixed
 *  seeds and held to a model of what each is called with in every
 *  configuration: a read of the page is refused in exactly those where some
 *  place a body hands it to is called without `request` — undecided, and with
 *  the values written. A choice inside one of the same variable leaves branches
 *  no configuration takes, which refuse nothing of the others. */

const LIBRARIES = 12;
const FIXTURES = "../__fixtures__/context-inherited/called/kinds";
const READ = '!cel "request.user"';
const HANDED = { text: '!cel "self.text"', child: '!cel "self.child"' };

/** Every configuration, and a set of them as the bits of a number. */
const MODES = ["x", "y", "z"] as const;
const WORLDS = [true, false].flatMap((open) => MODES.map((mode) => ({ open, mode })));
type Worlds = number;
const worldsWhere = (holds: (world: (typeof WORLDS)[number]) => boolean): Worlds => WORLDS.reduce((set, world, i) => (holds(world) ? set | (1 << i) : set), 0);
const ALL = worldsWhere(() => true);
const OPEN = worldsWhere(({ open }) => open);

/** One kind drawn: where its body leaves `request` out of some place it hands
 *  each field to. */
interface Kind {
  readonly name: string;
  text: Worlds;
  child: Worlds;
}

/** What is written, as each configuration has it. */
type Written = (world?: number) => string;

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

function draw(seed: number): { readonly library: string; readonly page: Written; readonly refused: ReadonlyMap<string, Worlds> } {
  const next = numbers(seed);
  const pick = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  /** What `make` draws, or a choice between several, each drawn for the
   *  configurations of `within` its option is taken in. */
  const chosen = (within: Worlds, make: (within: Worlds, at: string) => Written, at = ""): Written => {
    const roll = next();
    if (roll >= 0.4) return make(within, at);
    if (roll < 0.28) {
      const then = make(within & OPEN, `${at}.then`);
      const otherwise = make(within & ~OPEN, `${at}.else`);
      return (world) => (world === undefined ? `!if { if: !cel "variables.open", then: ${then()}, else: ${otherwise()} }` : (WORLDS[world]!.open ? then : otherwise)(world));
    }
    const options = MODES.map((mode) => make(within & worldsWhere((world) => world.mode === mode), mode === "z" ? `${at}.default` : `${at}.cases.${mode}`));
    return (world) =>
      world === undefined
        ? `!switch { switch: !cel "variables.mode", cases: { x: ${options[0]!()}, y: ${options[1]!()} }, default: ${options[2]!()} }`
        : options[MODES.indexOf(WORLDS[world]!.mode)]!(world);
  };

  const kinds: Kind[] = [];
  const documents: string[] = [];
  for (let index = 0; index < 4; index++) {
    const kind: Kind = { name: `K${index}`, text: 0, child: 0 };
    // A mapping holds no choice of its library's.
    const mapped = next() < 0.25;
    const entries: string[] = [];
    const select = (within: Worlds, make: (within: Worlds, at: string) => Written): Written => (mapped ? make(within, "") : chosen(within, make));
    /** One declaration taken in `within`, called with `request` in `given`. */
    const declaration = (depth: number, given: Worlds, within: Worlds): Written => {
      if (depth === 0) {
        const written = select(within, (taken) => {
          if (next() < 0.35) return () => "plain";
          kind.text |= taken & ~given;
          return () => HANDED.text;
        });
        const [element, field] = pick([["Text", "text"], ["Titled", "title"]]);
        return (world) => `{ kind: Calls.${element}, ${field}: ${written(world)} }`;
      }
      const held = (inner: Worlds): Written =>
        select(within, (taken) => {
          if (next() < 0.35) {
            kind.child |= taken & ~inner;
            return () => HANDED.child;
          }
          if (mapped || next() >= 0.3) return declaration(depth - 1, inner, taken);
          const entry = entries.length;
          entries.push("");
          entries[entry] = declaration(depth - 1, inner, taken)().replace("{ kind: ", `{ metadata: { name: e${entry} }, kind: `);
          return () => `!ref e${entry}`;
        });
      const own = (of: Kind) => () => {
        const handed = next() < 0.6;
        if (handed) kind.text |= within & (~given | of.text);
        const child = held(given & ~of.child);
        return (world?: number) => `{ kind: Self.${of.name}, text: ${handed ? HANDED.text : "plain"}, child: ${child(world)} }`;
      };
      const one = (element: string, slot: (child: string) => string, inner: Worlds) => () => {
        const child = held(inner);
        return (world?: number) => `{ kind: Calls.${element}, ${slot(child(world))} }`;
      };
      return pick([
        () => {
          const [first, second] = [held(given), held(given)];
          return (world?: number) => `{ kind: Calls.Row, children: [${first(world)}, ${second(world)}] }`;
        },
        one("Card", (child) => `children: [${child}]`, given),
        one("Boxed", (child) => `child: ${child}`, given),
        one(pick(["Quiet", "Omitting", "Mapped"]), (child) => `child: ${child}`, 0),
        ...kinds.flatMap((each) => [own(each), own(each)]),
      ])();
    };
    const root = [select(ALL, (taken) => declaration(2, ALL, taken)), declaration(1, ALL, ALL)].map((each) => each());
    documents.push(
      [
        `kind: Telo.Definition\nmetadata: { name: ${kind.name} }\nextends: Calls.${mapped ? "Row" : "Piece"}`,
        `schema: { type: object, properties: { text: { type: string, x-telo-eval: runtime }, child: { x-telo-ref: { kind: Calls.Piece, use: dependency } } } }`,
        mapped
          ? `base: { children: [${root.join(", ")}] }`
          : [`invoke: !ref root\nresources:`, `  - { kind: Calls.Row, metadata: { name: root }, children: [${root.join(", ")}] }`, ...entries.map((entry) => `  - ${entry}`)].join("\n"),
      ].join("\n"),
    );
    kinds.push(kind);
  }

  const refused = new Map<string, Worlds>();
  const placed = (depth: number, given: Worlds, within: Worlds, at: string): Written =>
    chosen(
      within,
      (taken, here) => {
        const refuse = (worlds: Worlds) => {
          if (taken & worlds) refused.set(`${here}.text`, taken & worlds);
        };
        if (depth === 0) {
          refuse(~given);
          return () => `{ kind: Calls.Text, text: ${READ} }`;
        }
        const kind = pick(kinds);
        refuse(~given | kind.text);
        const child = placed(depth - 1, given & ~kind.child, taken, `${here}.child`);
        return (world) => `{ kind: Own.${kind.name}, text: ${READ}, child: ${child(world)} }`;
      },
      at,
    );
  const children = [placed(2, ALL, ALL, "children[0]"), placed(1, ALL, ALL, "children[1]")];
  const page: Written = (world) => `kind: Calls.Page\nmetadata: { name: page }\nchildren: [${children.map((each) => each(world)).join(", ")}]`;
  return { library: documents.join("\n---\n"), page, refused };
}

const inputs = (declared: string) => `variables: { open: { ${declared}type: boolean, default: true }, mode: { ${declared}type: string, enum: [x, y, z], default: x } }`;

/** Where the read each place of the page writes is refused: the configurations
 *  each finding holds in, joined. */
async function refusedOnPage(name: string, library: string, page: string, given?: number): Promise<Map<string, Worlds>> {
  const fed = given === undefined ? '{ open: !cel "variables.open", mode: !cel "variables.mode" }' : `{ open: ${WORLDS[given]!.open}, mode: ${WORLDS[given]!.mode} }`;
  const application = [
    `kind: Telo.Application\nmetadata: { name: Drawn }\nimports: { Calls: ${FIXTURES}, Own: { source: ./own, variables: ${fed} } }`,
    ...(given === undefined ? [inputs("").replace("open: { ", "open: { env: OPEN, ").replace("mode: { ", "mode: { env: MODE, ")] : []),
  ].join("\n");
  const { manifests, moduleDocuments } = await loadGenerated(name, `${application}\n---\n${page}`, library);
  const at = new Map<string, Worlds>();
  for (const { severity, message, data } of new StaticAnalyzer().analyze(manifests, { moduleDocuments })) {
    if (severity !== 1) continue;
    const { path, configurations } = data as { path: string; configurations?: readonly Record<string, unknown>[] };
    expect(message, path).toContain("'request' is not available here");
    const held = configurations
      ? worldsWhere(({ open, mode }) =>
          configurations.some((each) => (each["variables.open"] ?? open) === open && (each["variables.mode"] ?? mode) === mode),
        )
      : ALL;
    if (held !== 0) at.set(path, (at.get(path) ?? 0) | held);
  }
  return at;
}

const sorted = (at: ReadonlyMap<string, Worlds>) => [...at].sort(([a], [b]) => (a < b ? -1 : 1));

it("refuses a read in exactly the configurations a model of the calls leaves its input out in, undecided and written", async () => {
  let refusedInSome = 0;
  for (let seed = 0; seed < LIBRARIES; seed++) {
    const { library: body, page, refused } = draw(seed);
    const library = [`kind: Telo.Library\nmetadata: { name: Own }\nimports: { Calls: ../${FIXTURES} }`, inputs("")].join("\n") + `\n---\n${body}`;
    const alone = await loadGenerated(`own/library-${seed}.yaml`, library);
    const found = new StaticAnalyzer().analyze(alone.manifests, { moduleDocuments: alone.moduleDocuments }).filter((d) => d.severity === 1);
    expect(found.map((d) => d.message), `seed ${seed}, the library alone:\n${library}`).toEqual([]);

    const undecided = await refusedOnPage(`decided-${seed}.yaml`, library, page());
    expect(sorted(undecided), `seed ${seed}, undecided:\n${page()}\n---\n${library}`).toEqual(sorted(refused));
    if ([...refused.values()].some((worlds) => worlds !== ALL)) refusedInSome++;

    const world = seed % WORLDS.length;
    const written = await refusedOnPage(`written-${seed}.yaml`, library, page(world), world);
    const expected = [...refused].filter(([, worlds]) => worlds & (1 << world)).map(([path]) => path.replaceAll(/\.(then|else|default|cases\.[xy])(?=\.)/g, ""));
    expect([...written.keys()].sort(), `seed ${seed}, written as ${JSON.stringify(WORLDS[world])}:\n${page(world)}\n---\n${library}`).toEqual([...new Set(expected)].sort());
  }
  expect(refusedInSome).toBeGreaterThan(LIBRARIES / 2);
}, 600_000);
