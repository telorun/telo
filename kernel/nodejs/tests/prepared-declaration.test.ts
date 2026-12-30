import { analyzeLoadedGraph, Loader } from "@telorun/analyzer";
import { CelCostBudget, formatDuration, isCelDuration, type PreparedDeclarationResult, type ResourceContext } from "@telorun/sdk";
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

describe("a finding about a rule of a kind", () => {
  it("names the rule, and no other finding does", async () => {
    const found = async (name: string, extra = "") =>
      (await prepare("app", `kind: Acme.Rule\nmetadata: { name: judged }\nname: ${name}\n${extra}`)).diagnostics
        .filter((d) => d.pointer !== undefined)
        .map(({ code, rule }) => ({ code, rule }));
    expect(await found("dup")).toEqual([{ code: "RESOURCE_RULE_VIOLATED", rule: "RULE_NAME_DUPLICATE" }]);
    expect(await found("board")).toEqual([{ code: "REFERRER_RULE_VIOLATED", rule: "RULE_NAMED_BOARD" }]);
    expect(await found("other", "args: 7\n")).toEqual([{ code: "SCHEMA_VIOLATION", rule: undefined }]);
  });
});

describe("what a stored document's expressions may cost", () => {
  /** A hundred million steps, however it is written. */
  const COSTLY = "size(range(10000).filter(a, range(10000).exists(b, a + b < 0)))";
  const passed = (maximum: number) =>
    expect.objectContaining({ code: "ERR_EVALUATION_LIMIT_EXCEEDED", data: { limit: "evaluation", maximum } });

  it("is bounded where the controller sets no budget, one call's cost never another's", async () => {
    const { declaration } = await prepare("app", rule("costly", `when: !cel "${COSTLY} == 0"\n`));
    const evaluate = () => declaration!.expandValue(declaration!.manifest.when, { sample: { value: 1 } });
    expect(evaluate).toThrow(passed(1_000_000));
    expect(evaluate).toThrow(passed(1_000_000));
    await declaration!.release();
  });

  it("is what a budget handed to several evaluations leaves them together", async () => {
    const { declaration } = await prepare("app", rule("shared", 'when: !cel "range(400).all(n, n >= 0)"\n'));
    const evaluate = (budget: CelCostBudget) => declaration!.expandValue(declaration!.manifest.when, {}, budget);
    const alone = new CelCostBudget(1_000_000);
    expect(evaluate(alone)).toBe(true);
    const shared = new CelCostBudget(alone.spent * 2);
    expect([evaluate(shared), evaluate(shared), shared.remaining]).toEqual([true, true, 0]);
    expect(() => evaluate(shared)).toThrow(passed(alone.spent * 2));
    await declaration!.release();
  });

  it("is one sum for the creation-time ones, and a finding at the declaration passing it", async () => {
    expect(summary(await prepare("app", rule("costly", `priority: !cel "${COSTLY}"\n`)))).toEqual(["ERR_EVALUATION_LIMIT_EXCEEDED "]);
    // Four hundred thousand elements each: the third is past the million the document has.
    const item = (name: string) => `  - { kind: Acme.Item, name: ${name}, priority: !cel "size(range(400000))" }\n`;
    const items = (...names: string[]) =>
      `kind: Acme.Group\nmetadata: { name: many }\nname: many\nitems:\n${names.map(item).join("")}`;
    const options = { references: { "/board": "/board" } };
    expect(summary(await prepare("app", items("a", "b"), options))).toEqual([]);
    expect((await prepare("app", items("a", "b", "c"), options)).diagnostics).toEqual([
      expect.objectContaining({ pointer: "/items/2", code: "ERR_EVALUATION_LIMIT_EXCEEDED", data: { limit: "evaluation", maximum: 1_000_000 } }),
    ]);
  });

  it("is told by a budget alone", async () => {
    const { declaration } = await prepare("app", rule("unbudgeted", "when: !cel \"true\"\n"));
    expect(() => declaration!.expandValue(declaration!.manifest.when, {}, 5 as never)).toThrow(expect.objectContaining({ code: "ERR_INVALID_VALUE" }));
    await declaration!.release();
  });
});

describe("a creation-time expression that fails", () => {
  const FAILING = '!cel "size(string(1 / 0))"';
  const item = (name: string, priority: string, rest = "") => `  - { kind: Acme.Item, name: ${name}, priority: ${priority}${rest} }\n`;
  const group = (items: string) => `kind: Acme.Group\nmetadata: { name: many }\nname: many\nitems:\n${items}`;
  const options = { references: { "/board": "/board" } };

  it("is the document's finding, at the expression", async () => {
    const { diagnostics, declaration } = await prepare("app", rule("failing", `priority: ${FAILING}\n`));
    expect(declaration).toBeUndefined();
    expect(diagnostics).toEqual([
      expect.objectContaining({ pointer: "/priority", code: "ERR_EVALUATION_FAILED", severity: "error", message: expect.stringMatching(/^Expression .*string\(1 \/ 0\).* failed: /) }),
    ]);
  });

  it("is told for every declaration of the document, those past it included", async () => {
    const nested = `, nested: { kind: Acme.Item, name: inner, priority: ${FAILING} }`;
    const text = group(item("a", FAILING) + item("b", "1", nested) + item("c", FAILING));
    expect(summary(await prepare("app", text, options))).toEqual([
      "ERR_EVALUATION_FAILED /items/0/priority",
      "ERR_EVALUATION_FAILED /items/1/nested/priority",
      "ERR_EVALUATION_FAILED /items/2/priority",
    ]);
  });

  it("ends the preparing only where it spends the document's budget", async () => {
    const text = group(item("a", FAILING) + item("b", '!cel "size(range(2000000))"') + item("c", FAILING));
    expect(summary(await prepare("app", text, options))).toEqual(["ERR_EVALUATION_FAILED /items/0/priority", "ERR_EVALUATION_LIMIT_EXCEEDED /items/1"]);
  });
});

describe("how much a stored document may hold", () => {
  const refusal = (limit: string, maximum: number, message: string, actual?: number) => ({
    pointer: "",
    code: "PREPARED_LIMIT_EXCEEDED",
    message: `The document ${message}`,
    severity: "error",
    data: { limit, maximum, ...(actual === undefined ? {} : { actual }) },
  });
  /** A rule holding seven values beside the list's: its four members, the name in its metadata, `args.tagged` and `args.list`. */
  const holding = (list: string) => rule("large", `args: { tagged: !literal "one", list: ${list} }\n`);
  const numbers = (count: number) => `[${Array.from({ length: count }, (unused, at) => at % 10).join(",")}]`;

  it("is thirty thousand values, a tagged one counted once", async () => {
    expect(summary(await prepare("app", holding(numbers(29_993))))).toEqual([]);
    expect((await prepare("app", holding(numbers(29_994)))).diagnostics).toEqual([
      refusal("values", 30_000, "holds more than 30,000 values, an alias counted at each place it stands."),
    ]);
  });

  it("is a text of 256 KiB, whose length a longer one is told", async () => {
    const text = rule("long", `# ${"x".repeat(262_144)}\n`);
    expect((await prepare("app", text)).diagnostics).toEqual([
      refusal("bytes", 262_144, "holds more than 256 KiB, an alias counted at each place it stands.", Buffer.byteLength(text)),
    ]);
  });

  it("is a thousand declarations, itself counted", async () => {
    const holding = (count: number) => `kind: Acme.Group\nname: many\nitems:\n${Array.from({ length: count }, (unused, at) => `  - { kind: Acme.Item, name: i${at} }\n`).join("")}`;
    expect((await prepare("app", holding(1_000), { references: { "/board": "/board" } })).diagnostics).toEqual([
      refusal("declarations", 1_000, "declares more than 1,000 parts with a `kind`, itself counted, an alias at each place it stands."),
    ]);
  });

  it("counts an alias at each place it stands", async () => {
    const text = `kind: Acme.Rule\nmetadata: { name: repeated }\nname: repeated\nargs:\n  one: &one ${numbers(3_000)}\n  many: [${Array.from({ length: 10 }, () => "*one").join(", ")}]\n`;
    expect(summary(await prepare("app", text))).toEqual(["PREPARED_LIMIT_EXCEEDED "]);
  });

  it("is a hundred levels", async () => {
    // The document and `args` are the first two.
    const nested = (levels: number) => rule("deep", `args: { list: ${"[".repeat(levels)}${"]".repeat(levels)} }\n`);
    expect(summary(await prepare("app", nested(98)))).toEqual([]);
    expect((await prepare("app", nested(99))).diagnostics).toEqual([
      expect.objectContaining({ pointer: "", code: "SCHEMA_NESTING_EXCEEDED", message: expect.stringContaining("nested deeper than the 100 levels") }),
    ]);
  });

  it("is refused where an alias stands in its own value", async () => {
    expect(summary(await prepare("app", rule("endless", "args: { list: &list [*list] }\n")))).toEqual(["MANIFEST_PARSE_FAILED "]);
  });

  it("is refused, never a stack overflow, where the text nests without end", async () => {
    const codes = async (close: string) => {
      const { diagnostics } = await prepare("app", rule("deepest", `args: { list: ${"[".repeat(100_000)}${close}\n`));
      return [...new Set(diagnostics.map((d) => `${d.code} ${d.pointer}`))];
    };
    const coded = [expect.stringMatching(/^(MANIFEST_PARSE_FAILED|SCHEMA_NESTING_EXCEEDED) $/)];
    expect(await codes("")).toEqual(coded);
    expect(await codes(`${"]".repeat(100_000)} }`)).toEqual(coded);
  });
});

describe("a rule of a kind a stored document could not be checked by", () => {
  const options = { references: { "/board": "/board" } };
  const group = (items: string[]) => `kind: Acme.Group\nname: many\nitems:\n${items.map((item) => `  - { kind: Acme.Item, ${item} }\n`).join("")}`;

  it("refuses the document at the list it stopped in, naming the limit", async () => {
    const result = await prepare("app", group(Array.from({ length: 900 }, (unused, at) => `name: i${at}`)), options);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        pointer: "/items",
        code: "PREPARED_LIMIT_EXCEEDED",
        rule: "ITEM_NAME_DUPLICATE",
        severity: "error",
        data: { limit: "rules", maximum: 1_000_000 },
      }),
    ]);
    expect(result.declaration).toBeUndefined();
  });

  it("refuses the document where its condition fails", async () => {
    const result = await prepare("app", group(["name: a", "name: b, share: 0"]), options);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ pointer: "/items/1", code: "RESOURCE_RULE_INVALID", rule: "ITEM_SHARE_USELESS", severity: "error" }),
    ]);
    expect(result.declaration).toBeUndefined();
  });

  it("judges what a creation-time expression answered", async () => {
    const named = (...names: string[]) => prepare("app", group(names.map((name) => `name: !cel "'${name}'"`)), options);
    const repeated = await named("a", "a");
    expect(repeated.diagnostics.map((d) => [d.code, d.rule, d.pointer])).toEqual([
      ["RESOURCE_RULE_VIOLATED", "ITEM_NAME_DUPLICATE", "/items/0"],
      ["RESOURCE_RULE_VIOLATED", "ITEM_NAME_DUPLICATE", "/items/1"],
    ]);
    expect(repeated.declaration).toBeUndefined();
    const distinct = await named("a", "b");
    expect(distinct.diagnostics).toEqual([]);
    await distinct.declaration!.release();
  });

  it("judges a computed instant and a computed duration as such", async () => {
    const judged = async (item: string) => {
      const { diagnostics, declaration } = await prepare("app", group([`name: a, ${item}`]), options);
      await declaration?.release();
      return diagnostics.map((d) => [d.code, d.rule]);
    };
    expect(await judged(`at: !cel "timestamp('2024-01-01T00:00:00Z')"`)).toEqual([]);
    expect(await judged(`at: !cel "timestamp('2010-01-01T00:00:00Z')"`)).toEqual([["RESOURCE_RULE_VIOLATED", "ITEM_TOO_OLD"]]);
    expect(await judged(`window: !cel "duration('5m')"`)).toEqual([]);
    expect(await judged(`window: !cel "duration('5s')"`)).toEqual([["RESOURCE_RULE_VIOLATED", "ITEM_WINDOW_SHORT"]]);
  });
});

describe("a stored text read before it is judged", () => {
  const read = (text: unknown) => callers().app!.readDeclaration!(text as string);

  it("is the document it writes, whatever a judgement would say of it", () => {
    const text = 'kind: Acme.Nowhere\nname: &name cpu\nagain: *name\nwhen: !cel "secrets.key"\nsource: !ref feed\nbag: !!omap [a: 1]\n';
    expect(read(text)).toEqual({
      diagnostics: [],
      document: {
        kind: "Acme.Nowhere",
        name: "cpu",
        again: "cpu",
        when: { __tagged: true, engine: "cel", source: "secrets.key" },
        source: { __tagged: true, engine: "ref", source: "feed" },
        bag: { __tagged: true, engine: "!omap" },
      },
    });
  });

  it("is told why it cannot be read as preparing it is", async () => {
    for (const text of ["kind: [", "- a\n", rule("wide", `args: [${"1,".repeat(30_000)}]\n`)]) {
      const answer = read(text);
      expect(answer).toEqual({ diagnostics: (await prepare("app", text)).diagnostics });
      expect(answer.diagnostics).not.toEqual([]);
    }
  });

  it("is refused where it is no text", () => {
    expect(() => read({ kind: "Acme.Rule" })).toThrow(expect.objectContaining({ code: "ERR_INVALID_VALUE" }));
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

  it("is judged by a rule reading what stands around an element of a tree", async () => {
    const layout = "layout: [{ frame: outer, boxes: [{ boxes: [{ frame: inner }] }] }]\n";
    const { diagnostics } = await prepare("app", group("framed", "  - { kind: Acme.Item, name: a }\n", layout), ON_BOARD);
    expect(diagnostics.map(({ rule, pointer, message }) => ({ rule, pointer, message }))).toEqual([
      { rule: "FRAME_NESTED", pointer: "/layout/0/boxes/0/boxes/0", message: "The frame stands in the frame 'outer'." },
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
  const watch = "kind: Acme.Watch\nmetadata: { name: watch }\nargs: { key: a }\ncatches: []\n";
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
    ["a code the target's contract ties to an input the call leaves out", "router", watch, { "/put": "/handlers/put" }, []],
    ["the code of a target whose own contract ties it to nothing", "router", watch, { "/put": "/handlers/ownPut" }, [
      "error UNCOVERED_THROW_CODE /catches",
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
