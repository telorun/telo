import type { ResourceContext } from "@telorun/sdk";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

// `ctx.resolveDeclarationKinds`: the kinds a board a store keeps may hold
// inline, as `ctx.prepareDeclaration` reads that board.

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__/declaration-kinds/telo.yaml");

let kernel: Kernel;
const store = () => (globalThis as { __declarationKindsStore?: ResourceContext }).__declarationKindsStore!;
const kindsOf = (kind: string) => store().resolveDeclarationKinds!(kind);
const names = (kind: string) => kindsOf(kind).map((each) => each.kind);

beforeAll(async () => {
  kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(FIXTURE);
  await kernel.boot();
}, 120_000);

afterAll(() => kernel?.teardown());

describe("the kinds a stored document may hold", () => {
  it("are those of its reading slots at any depth, a kind holding itself through another once", () => {
    expect(names("Acme.Board")).toEqual(["Acme.Cell", "Acme.Panel", "Acme.Pulse", "Marks.Bar", "Marks.Line", "Telo.Function"]);
  });

  it("are none where no slot of the kind holds a declaration", () => {
    expect(names("Marks.Bar")).toEqual([]);
  });

  it("are exactly the ones preparing such a document accepts inline", async () => {
    const config: Record<string, object> = {
      "Telo.Function": { params: [{ name: "amount", schema: { type: "number" } }], returns: { schema: { type: "string" } }, body: "x" },
      "Telo.Value": { value: 1 },
    };
    const candidates = [
      ...["Acme.Board", "Acme.Cell", "Acme.Format", "Acme.Panel", "Acme.Pulse", "Acme.Store"],
      ...["Marks.Bar", "Marks.Line", "Marks.Mark", "Marks.Withheld", "Glyph.Bar", "Shapes.Area"],
      ...["Telo.Function", "Telo.Value", "Telo.Sequence", "Telo.Definition"],
    ];
    const accepted: string[] = [];
    for (const kind of candidates) {
      const held = { kind, metadata: { name: "candidate" }, ...config[kind] };
      const panel = (fields: object) => ({ panels: [{ kind: "Acme.Panel", metadata: { name: "panel" }, ...fields }] });
      const places = [{ panels: [held] }, { source: held }, panel({ cells: [held] }), panel({ mark: held }), panel({ format: held })];
      const results = await Promise.all(
        places.map((fields) =>
          store().prepareDeclaration!(JSON.stringify({ kind: "Acme.Board", metadata: { name: "stored" }, ...fields }), {}),
        ),
      );
      if (results.some((result) => result.declaration)) accepted.push(kind);
      await Promise.all(results.map((result) => result.declaration?.release()));
    }
    expect(accepted.sort()).toEqual(names("Acme.Board"));
  });
});

describe("a kind a stored document may hold", () => {
  it("says what it extends and its whole schema, every kind as the document writes it", () => {
    const [bar, line] = ["Marks.Bar", "Marks.Line"].map((kind) => kindsOf("Acme.Board").find((each) => each.kind === kind)!);
    expect(bar).toMatchObject({ extends: ["Marks.Mark"], description: "A bar per category." });
    expect(line!.extends).toEqual(["Marks.Bar", "Marks.Mark"]);
    const { properties, $defs } = line!.schema as { properties: Record<string, Record<string, unknown>>; $defs: object };
    expect(properties.overlay!["x-telo-ref"]).toMatchObject({ kind: "Marks.Mark" });
    expect(Object.values($defs)).toEqual([expect.objectContaining({ enum: ["warm", "cold"] })]);
  });
});

describe("a tagged value of a kind a stored document may hold", () => {
  const tagged = (engine: string, source: string) => ({ __tagged: true, engine, source });
  const schemaOf = (kind: string) => kindsOf("Acme.Board").find((each) => each.kind === kind)!.schema as Record<string, any>;

  it.each([
    ["a resource rule", "Acme.Panel", "x-telo-resource-rules", "!has(self.title) || self.title != ''"],
    ["a referrer rule", "Acme.Cell", "x-telo-referrer-rules", "!has(referrer.title) || referrer.title != 'Cell'"],
  ])("is as it was written in %s", (_, kind, rules, source) => {
    expect(schemaOf(kind)[rules]).toEqual([expect.objectContaining({ condition: tagged("cel", source) })]);
  });

  it("is as it was written at a field", () => {
    expect(schemaOf("Acme.Panel").properties.title.examples).toEqual([tagged("interpolate", "Sales of ${{ month }}")]);
  });
});

describe("a kind no document is of", () => {
  it.each(["Acme.Missing", "Shapes.Area", "Marks.Mark", "Telo.Definition", undefined])("is refused: %s", (kind) => {
    expect(() => kindsOf(kind as string)).toThrow(expect.objectContaining({ code: "ERR_INVALID_VALUE" }));
  });
});
