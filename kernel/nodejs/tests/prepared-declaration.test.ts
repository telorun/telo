import { analyzeLoadedGraph, Loader } from "@telorun/analyzer";
import { formatDuration, isCelDuration, type PreparedDeclarationResult, type ResourceContext } from "@telorun/sdk";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

// `ctx.prepareDeclaration`: a stored rule judged as a declaration of the
// evaluator's module, its references filled from the evaluator's own, and
// handed back ready to evaluate.

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(here, "__fixtures__/prepared-declaration");
const MAPPED = { references: { "/source": "/source", "/board": "/board" } };

let dir: string;
let kernel: Kernel;
const callers = () => (globalThis as { __preparedCallers?: Record<string, ResourceContext> }).__preparedCallers!;

const prepare = (caller: string, text: string, options: unknown = MAPPED) =>
  callers()[caller]!.prepareDeclaration!(text, options as never);

const rule = (name: string, extra = "") => `kind: Acme.Rule\nmetadata: { name: ${name} }\nname: ${name}\n${extra}`;

/** Each diagnostic as its code and where it is, `(elsewhere)` for another declaration. */
const summary = (result: PreparedDeclarationResult) =>
  result.diagnostics.map((d) => `${d.code} ${d.pointer ?? "(elsewhere)"}`).sort();

/** What preparing found while the scoped caller ran, or the error it raised. */
let whileScoped: { result?: PreparedDeclarationResult; error?: unknown } | undefined;

beforeAll(async () => {
  (globalThis as { __preparedWhileInvoked?: Record<string, (ctx: ResourceContext) => Promise<void>> }).__preparedWhileInvoked = {
    scoped: async (ctx) => {
      try {
        whileScoped = { result: await ctx.prepareDeclaration!(rule("viaScoped"), MAPPED as never) };
      } catch (error) {
        whileScoped = { error };
      }
    },
  };
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-prepared-")));
  await fs.cp(FIXTURE, dir, { recursive: true });
  kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(path.join(dir, "app", "telo.yaml"));
  await kernel.boot();
  await kernel.runTargets();
}, 120_000);

afterAll(async () => {
  await kernel?.teardown();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a stored declaration nothing refuses", () => {
  it("is evaluated through its handle, its texts in the root application's language", async () => {
    const result = await prepare("app", rule("cpu", 'when: !cel "sample.value > 3"\nsummary: Wysokie obciążenie\n'));
    expect(result.diagnostics).toEqual([]);
    const declaration = result.declaration!;
    expect(declaration.manifest.summary).toEqual({ text: "Wysokie obciążenie", context: null, lang: "pl", computed: false });
    expect(declaration.expandValue(declaration.manifest.when, { sample: { value: 5 } })).toBe(true);
    expect(declaration.expandValue(declaration.manifest.when, { sample: { value: 1 } })).toBe(false);
    await declaration.release();
  });
});

describe("what `telo check` finds at the same declaration written in the manifest", () => {
  it("is what preparing it finds, code by code", async () => {
    const graph = await new Loader([new LocalFileSource()]).loadGraph(path.join(dir, "twin", "telo.yaml"), { desugarImports: true });
    const written = new Map<string, string[]>();
    for (const d of (await analyzeLoadedGraph(graph)).diagnostics) {
      const name = (d.data as { resource?: { name?: string } } | undefined)?.resource?.name;
      if (name) written.set(name, [...(written.get(name) ?? []), String(d.code)].sort());
    }
    const documents: Record<string, string> = {
      misspelled: rule("misspelled", 'when: !cel "sample.valu > 1"\n'),
      clash: "kind: Acme.Rule\nmetadata: { name: clash }\nname: dup\n",
      mistyped: "kind: Acme.Rule\nmetadata: { name: mistyped }\nname: 7\n",
      overwritten: rule("overwritten", "args: { window: 1h }\n"),
      itemized: [
        "kind: Acme.Group",
        "metadata: { name: itemized }",
        "name: itemized",
        "items:",
        "  - kind: Acme.Item",
        "    metadata: { name: firstItem }",
        "    name: a",
        '    condition: !cel "sample.valu > 1"',
        '    nested: { kind: Acme.Item, name: deep, summary: !cel "sample" }',
        "  - { kind: Acme.Item, metadata: { name: secondItem }, name: a }",
      ].join("\n"),
    };
    for (const [name, text] of Object.entries(documents)) {
      const options = name === "itemized" ? { references: { "/board": "/board" } } : MAPPED;
      const result = await prepare("app", text, options);
      const own = result.diagnostics.filter((d) => d.pointer !== undefined).map((d) => d.code).sort();
      expect(own, name).toEqual(written.get(name));
      expect(result.declaration, name).toBeUndefined();
    }
  });
});

describe("a slot input the target requires and nothing passes", () => {
  const unsatisfiable = ["CONTRACT_SLOT_INPUTS_UNSATISFIABLE /source"];

  it("is found for a caller a library exports", async () => {
    expect(summary(await prepare("library", rule("viaExport")))).toEqual(unsatisfiable);
  });

  it("is found for a caller two template bodies deep", async () => {
    expect(summary(await prepare("blueprint", rule("viaBlueprint")))).toEqual(unsatisfiable);
  });

  it("is found for a caller in the body of a scope member's template", () => {
    expect(whileScoped?.error).toBeUndefined();
    expect(summary(whileScoped!.result!)).toEqual(unsatisfiable);
  });

  it("is found for a library's caller over a resource its importer lent it", async () => {
    expect(summary(await prepare("borrowing", rule("viaBorrowed")))).toEqual(unsatisfiable);
  });
});

describe("a co-referrer clash", () => {
  it("is reported at the document and at the declaration it clashes with, in the application", async () => {
    expect(summary(await prepare("app", "kind: Acme.Rule\nmetadata: { name: clash }\nname: dup\n"))).toEqual([
      "RESOURCE_RULE_VIOLATED ",
      "RESOURCE_RULE_VIOLATED (elsewhere)",
    ]);
  });

  it("is reported against a library's own declaration it clashes with", async () => {
    const text = "kind: Acme.Rule\nmetadata: { name: clash }\nname: dup\nargs: { region: eu }\n";
    expect(summary(await prepare("library", text))).toEqual(["RESOURCE_RULE_VIOLATED ", "RESOURCE_RULE_VIOLATED (elsewhere)"]);
  });
});

describe("what a stored document may not hold", () => {
  it("is refused as the document's own finding", async () => {
    const text = [
      "kind: Acme.Rule",
      "metadata: { name: hostile, xTeloJudged: true }",
      "name: hostile",
      "board: !ref appBoard",
      "summary: !include-text ./secret.txt",
      "args: { __ref: true }",
    ].join("\n");
    expect(summary(await prepare("app", text, { references: { "/source": "/source" } }))).toEqual([
      "INVALID_REFERENCE_FORM /args/__ref",
      "METADATA_RESERVED_FIELD /metadata/xTeloJudged",
      "PREPARED_TAG_UNSUPPORTED /summary",
      "UNRESOLVED_REFERENCE /board",
    ]);
  });

  it("holds a place for every reference its caller fills", async () => {
    const options = { references: { ...MAPPED.references, "/args/windows/2": "/source" } };
    expect(summary(await prepare("app", rule("listed", "args: { windows: [1h] }\n"), options))).toEqual([
      "SCHEMA_VIOLATION /args/windows/2",
    ]);
  });

  it("reads none of the application's bindings", async () => {
    const result = await prepare("app", rule("leaky", 'when: !cel "variables.limit > 1 && resources.appBoard != null"\n'));
    expect(summary(result)).toEqual(["CEL_UNKNOWN_IDENTIFIER /when", "CEL_UNKNOWN_IDENTIFIER /when"]);
  });

  it("names a kind of the module declaring the caller's kind", async () => {
    expect(summary(await prepare("app", "kind: Acme.Nothing\nmetadata: { name: x }\n"))).toEqual(["UNDEFINED_KIND /kind"]);
    expect(summary(await prepare("app", "kind: Telo.Definition\nmetadata: { name: X }\n"))).toEqual(["UNDEFINED_KIND /kind"]);
  });
});

describe("an inline declaration a stored document holds", () => {
  const ON_BOARD = { references: { "/board": "/board" } };
  const group = (name: string, items: string, extra = "") =>
    `kind: Acme.Group\nmetadata: { name: ${name} }\nname: ${name}\n${extra}items:\n${items}`;
  const live = () => (kernel as unknown as { preparedDeclarations: { size: number } }).preparedDeclarations.size;

  it("at a slot that reads it, at any depth, is prepared by its own kind and evaluated through the handle", async () => {
    const items = [
      "  - kind: Acme.Item",
      "    name: cpu",
      '    condition: !cel "sample.value > 3"',
      "    summary: Wysokie obciążenie",
      '    nested: { kind: Acme.Item, name: deep, condition: !cel "sample.value > 1" }',
      "",
    ].join("\n");
    const result = await prepare("app", group("prepared", items), ON_BOARD);
    expect(result.diagnostics).toEqual([]);
    const declaration = result.declaration!;
    const item = (declaration.manifest.items as Record<string, any>[])[0]!;
    expect(item.summary).toEqual({ text: "Wysokie obciążenie", context: null, lang: "pl", computed: false });
    expect(declaration.expandValue(item.condition, { sample: { value: 5 } })).toBe(true);
    expect(declaration.expandValue(item.nested.condition, { sample: { value: 0 } })).toBe(false);
    await declaration.release();
  });

  it("is part of the one declaration it is prepared with", async () => {
    const before = live();
    const items = "  - { kind: Acme.Item, name: a }\n  - { kind: Acme.Item, name: b }\n";
    const declaration = (await prepare("app", group("counted", items), ON_BOARD)).declaration!;
    expect(live()).toBe(before + 1);
    await declaration.release();
    expect(live()).toBe(before);
  });

  it("at a slot that dispatches is refused", async () => {
    const text = "kind: Acme.Group\nmetadata: { name: dispatching }\nname: dispatching\nhandler: { kind: Acme.Source }\n";
    expect(summary(await prepare("app", text, ON_BOARD))).toEqual(["INVALID_REFERENCE /handler"]);
  });

  it("of a kind its slot does not accept is a mismatch", async () => {
    expect(summary(await prepare("app", group("mismatched", "  - { kind: Acme.Board }\n"), ON_BOARD))).toEqual([
      "REFERENCE_KIND_MISMATCH /items/0",
    ]);
  });

  it("holds what the document may not hold no more than the document does", async () => {
    const items = "  - { kind: Acme.Item, name: a, metadata: { xTeloJudged: true } }\n  - { kind: Telo.Definition }\n";
    expect(summary(await prepare("app", group("stamped", items), ON_BOARD))).toEqual([
      "METADATA_RESERVED_FIELD /items/0/metadata/xTeloJudged",
      "UNDEFINED_KIND /items/1/kind",
    ]);
  });

  it("has a reference its caller maps through it filled and judged there", async () => {
    const options = { references: { "/board": "/board", "/items/0/target": "/source" } };
    expect(summary(await prepare("library", group("mapped", "  - { kind: Acme.Item, name: a }\n"), options))).toEqual([
      "CONTRACT_SLOT_INPUTS_UNSATISFIABLE /items/0/target",
    ]);
  });

  it("has a call's literals read against the contract of the target its mapping fills", async () => {
    const options = { references: { "/board": "/board", "/items/0/timer": "/source" } };
    const items = '  - { kind: Acme.Item, name: a, timerArgs: { window: { span: "300s" } } }\n';
    const result = await prepare("timed", group("timed", items), options);
    expect(result.diagnostics).toEqual([]);
    const span = (result.declaration!.manifest.items as Record<string, any>[])[0]!.timerArgs.window.span;
    expect(isCelDuration(span) && formatDuration(span)).toBe("300s");
    await result.declaration!.release();
  });

  it("has a call's literal that contract refuses reported where it is written", async () => {
    const options = { references: { "/board": "/board", "/items/0/timer": "/source" } };
    const items = '  - { kind: Acme.Item, name: a, timerArgs: { window: { span: "5 minutes" } } }\n';
    const result = await prepare("timed", group("untimed", items), options);
    expect(result.diagnostics.filter((d) => d.severity === "error").map((d) => d.pointer)).toEqual([
      "/items/0/timerArgs/window/span",
    ]);
    expect(result.declaration).toBeUndefined();
  });

  it("has a finding inside it reported where it is written, naming no generated name", async () => {
    const text = 'kind: Acme.Group\nname: unnamed\nitems:\n  - { kind: Acme.Item, name: a, condition: !cel "sample.valu > 3" }\n';
    const result = await prepare("app", text, ON_BOARD);
    expect(summary(result)).toEqual(["CEL_UNKNOWN_FIELD /items/0/condition"]);
    expect(result.diagnostics[0]!.message).not.toMatch(/judgedDeclaration|items_0/);
  });

  it("is judged with its holder by a rule over every item", async () => {
    const items = "  - { kind: Acme.Item, name: a }\n  - { kind: Acme.Item, name: a }\n";
    expect(summary(await prepare("app", group("twice", items), ON_BOARD))).toEqual([
      "RESOURCE_RULE_VIOLATED /items/0",
      "RESOURCE_RULE_VIOLATED /items/1",
    ]);
  });

  it("declares no name: one another inline declaration, the document or the module's own resource holds is no collision", async () => {
    const named = (item: string, name: string) => `  - { kind: Acme.Item, name: ${item}, metadata: { name: ${name} } }\n`;
    const items = ["shared", "shared", "unnamable", "appSource"].map((name, i) => named(`item${i}`, name)).join("");
    const options = { references: { "/board": "/board", "/items/0/target": "/source" } };
    expect((await prepare("app", group("unnamable", items), options)).diagnostics).toEqual([]);
  });

  it("leaves the holder's co-referrer rule judging the holder", async () => {
    const text = group("clashing", "  - { kind: Acme.Item, name: a }\n").replace("name: clashing\nitems", "name: dup\nitems");
    expect(summary(await prepare("app", text, ON_BOARD))).toEqual(["RESOURCE_RULE_VIOLATED ", "RESOURCE_RULE_VIOLATED (elsewhere)"]);
  });
});

describe("the contract of a target at a caller's reference site", () => {
  const contract = (caller: string, pointer: string) => callers()[caller]!.resolveContract!(pointer);

  it("is its kind, role and contract, each named shape held under the schema's own $defs", () => {
    const answer = contract("timed", "/source");
    expect(answer).toEqual({
      kind: "Telo.Value",
      role: "Telo.Operation",
      inputType: {
        type: "object",
        properties: { window: { $ref: "#/$defs/telo-linked:PreparedApp.Window" } },
        $defs: { "telo-linked:PreparedApp.Window": { type: "object", properties: { span: { "x-telo-type": "Telo.Duration" } } } },
      },
    });
    expect(JSON.parse(JSON.stringify(answer))).toEqual(answer);
    expect(contract("app", "/board")).toEqual({ kind: "Acme.Board", role: "Telo.Provider" });
  });

  it("is refused for a pointer reaching no declaration, and for one no reference slot ends", () => {
    expect(() => contract("router", "/handlers/none")).toThrow(expect.objectContaining({ code: "ERR_REF_UNRESOLVED" }));
    expect(() => contract("app", "/label")).toThrow(expect.objectContaining({ code: "ERR_INVALID_VALUE" }));
    expect(() => contract("app", "source")).toThrow(expect.objectContaining({ code: "ERR_INVALID_VALUE" }));
  });
});

describe("a stored declaration judged against stand-ins", () => {
  /** The stand-ins of a mapping: each document slot given the kind and contract of what the caller's own pointer reaches. */
  const standInsOf = (caller: string, mapping: Record<string, string>) => ({
    standIns: Object.fromEntries(
      Object.entries(mapping).map(([slot, own]) => {
        const { kind, inputType, outputType } = callers()[caller]!.resolveContract!(own);
        return [slot, { kind, ...(inputType ? { inputType } : {}), ...(outputType ? { outputType } : {}) }];
      }),
    ),
  });
  /** What refuses or warns; a rule through a stand-in is skipped, which is information. */
  const verdict = (result: PreparedDeclarationResult) =>
    result.diagnostics
      .filter((d) => d.severity === "error" || d.severity === "warning")
      .map((d) => `${d.severity} ${d.code} ${d.pointer ?? "(elsewhere)"}`)
      .sort();
  const page = (name: string) =>
    `kind: Acme.Page\nmetadata: { name: ${name} }\nname: ${name}\nextract: { kind: Acme.Extraction }\n`;
  const timedGroup = (name: string, span: string) =>
    `kind: Acme.Group\nmetadata: { name: ${name} }\nname: ${name}\nitems:\n` +
    `  - { kind: Acme.Item, name: a, timerArgs: { window: { span: "${span}" } } }\n`;
  const cases: [string, string, string, Record<string, string>, string[]][] = [
    ["nothing", "app", rule("standing"), MAPPED.references, []],
    ["a member the target requires and nothing passes", "library", rule("required"), MAPPED.references, [
      "error CONTRACT_SLOT_INPUTS_UNSATISFIABLE /source",
    ]],
    ["a literal the target's contract refuses", "timed", timedGroup("refused", "5 minutes"), { "/board": "/board", "/items/0/timer": "/source" }, [
      "error CONTRACT_INPUTS_MISMATCH /items/0/timerArgs/window/span",
    ]],
    ["a target of a kind the slot does not take", "app", rule("misboarded"), { "/source": "/source", "/board": "/source" }, [
      "error REFERENCE_KIND_MISMATCH /board",
    ]],
    ["an output the target cannot take as the member it is fed", "router", page("misfed"), { "/handler": "/handlers/misfit" }, [
      "error CONTRACT_INPUTS_MISMATCH /extract",
    ]],
    ["a fed member the target does not declare", "router", page("unfed"), { "/handler": "/handlers/closed" }, [
      "error CONTRACT_SLOT_INPUTS_UNDECLARED /handler",
    ]],
    ["an output that fits the member it is fed", "router", page("fed"), { "/handler": "/handlers/fits" }, []],
  ];

  it.each(cases)("finds what it finds against the targets themselves: %s", async (_, caller, text, mapping, expected) => {
    const real = await prepare(caller, text, { references: mapping });
    const stood = await prepare(caller, text, standInsOf(caller, mapping));
    expect(verdict(real)).toEqual(expected);
    expect(verdict(stood)).toEqual(expected);
    for (const d of stood.diagnostics) expect(d.message).not.toMatch(/targetStandIn/);
    await real.declaration?.release();
    await stood.declaration?.release();
  });

  it("has a call's literals read against a stand-in's contract", async () => {
    const result = await prepare("timed", timedGroup("timedStandIn", "300s"), standInsOf("timed", { "/board": "/board", "/items/0/timer": "/source" }));
    expect(verdict(result)).toEqual([]);
    const span = (result.declaration!.manifest.items as Record<string, any>[])[0]!.timerArgs.window.span;
    expect(isCelDuration(span) && formatDuration(span)).toBe("300s");
    await result.declaration!.release();
  });

  it("is refused when a stand-in is malformed", async () => {
    const malformed: unknown[] = [
      { "/board": { kind: "Acme.Nothing" } },
      { "/board": { kind: "Acme.Board", extra: true } },
      { "/board": { kind: "Acme.Board", inputType: "object" } },
      { "/board": "Acme.Board" },
      { board: { kind: "Acme.Board" } },
    ];
    for (const standIns of malformed) {
      await expect(prepare("app", rule("x"), { references: { "/source": "/source" }, standIns })).rejects.toMatchObject({
        code: "ERR_INVALID_VALUE",
      });
    }
    await expect(prepare("app", rule("x"), { references: MAPPED.references, standIns: { "/board": { kind: "Acme.Board" } } })).rejects.toMatchObject({
      code: "ERR_INVALID_VALUE",
    });
  });
});

describe("a malformed call", () => {
  it("is refused", async () => {
    await expect(prepare("app", 7 as unknown as string)).rejects.toMatchObject({ code: "ERR_INVALID_VALUE" });
    await expect(prepare("app", rule("x"), { references: { source: "/source" } })).rejects.toMatchObject({ code: "ERR_INVALID_VALUE" });
    await expect(prepare("app", rule("x"), { references: { "/source": "source" } })).rejects.toMatchObject({ code: "ERR_INVALID_VALUE" });
    await expect(prepare("app", rule("x"), { references: { "/source": "/label" } })).rejects.toMatchObject({
      code: "ERR_INVALID_VALUE",
    });
  });
});

describe("a prepared declaration's lifetime", () => {
  it("ends when it is released, and teardown releases every one left", async () => {
    const live = () => (kernel as unknown as { preparedDeclarations: { size: number } }).preparedDeclarations.size;
    const before = live();
    const first = (await prepare("app", rule("first"))).declaration!;
    const second = (await prepare("library", rule("second", "args: { region: eu }\n"))).declaration!;
    expect(live()).toBe(before + 2);
    await first.release();
    expect(live()).toBe(before + 1);
    expect(() => first.expandValue(first.manifest.name, {})).toThrow(expect.objectContaining({ code: "ERR_INVALID_VALUE" }));
    expect(second.expandValue(second.manifest.name, {})).toBe("second");

    const own = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await own.load(path.join(dir, "app", "telo.yaml"));
    await own.boot();
    await prepare("app", rule("third"));
    await prepare("app", rule("fourth"));
    expect((own as unknown as { preparedDeclarations: { size: number } }).preparedDeclarations.size).toBe(2);
    await own.teardown();
    expect((own as unknown as { preparedDeclarations: { size: number } }).preparedDeclarations.size).toBe(0);
  }, 120_000);
});
