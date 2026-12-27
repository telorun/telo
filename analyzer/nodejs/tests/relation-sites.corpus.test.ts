import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import {
  flagSequenceInTry,
  flagSequenceInTryRefused,
  forwardedSequence,
  forwardedSequenceNested,
  loadGenerated,
  derivedEntryChoice,
  derivedEntrySibling,
  kindDocumentReferentChoice,
  RUN,
  scopePadding,
} from "./configuration-cost-fixtures.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/**
 * The relation sites and the keys judging them: what each finds inside a
 * declaration's options, what splits a key, and what a key's door holds.
 */
const SRC = join(ROOT, "analyzer/nodejs/src");

/** Kind-document anchors inside a declaration's options, an inline
 *  declaration left in place in a step under an option, a step and a boot
 *  target under options passing an argument their target's contract refuses,
 *  and a template definition whose `result:` misses its own output contract;
 *  without `choices`, the same declarations with every option taken. */
function relationFixture(choices: boolean): string {
  return [
    "kind: Telo.Application",
    "metadata: { name: RelationCensus }",
    "imports:",
    `  Run: ${RUN}`,
    "variables:",
    "  flag1: { env: FLAG_1, type: boolean, default: false }",
    "  flag2: { env: FLAG_2, type: boolean, default: false }",
    "targets:",
    "  - !ref main",
    ...(choices
      ? ["  - !if", '    if: !cel "variables.flag1"', "    then: { invoke: !ref taker, inputs: { b: 2 } }"]
      : ["  - { invoke: !ref taker, inputs: { b: 2 } }"]),
    "---",
    "kind: Telo.Value",
    "metadata: { name: taker }",
    "inputType:",
    "  kind: Telo.JsonSchema",
    "  schema: { type: object, additionalProperties: false, properties: { a: { type: integer } } }",
    "value: 1",
    "---",
    "kind: Telo.Value",
    "metadata: { name: shaped }",
    ...(choices
      ? ["outputType: !if", '  if: !cel "variables.flag1"', "  then:"]
      : ["outputType:"]),
    `${choices ? "    " : "  "}kind: Telo.JsonSchema`,
    `${choices ? "    " : "  "}schema: { type: object, properties: { a: { type: integer } } }`,
    "value: { a: 1 }",
    "---",
    "kind: Telo.Sequence",
    "metadata: { name: main }",
    "with:",
    "  - kind: Telo.Value",
    "    metadata: { name: first }",
    "    value: 0",
    ...(choices
      ? [
          "  - !if",
          '    if: !cel "variables.flag2"',
          "    then:",
          "      kind: Telo.Value",
          "      metadata: { name: inner }",
          "      outputType:",
          "        kind: Telo.JsonSchema",
          "        schema: { type: object }",
          "      value: {}",
        ]
      : [
          "  - kind: Telo.Value",
          "    metadata: { name: inner }",
          "    outputType:",
          "      kind: Telo.JsonSchema",
          "      schema: { type: object }",
          "    value: {}",
        ]),
    "steps:",
    "  - name: s",
    "    value: 1",
    ...(choices
      ? ["  - !if", '    if: !cel "variables.flag1"', "    then:", "      invoke: { kind: Telo.Value, valu: 1 }"]
      : ["  - invoke: { kind: Telo.Value, valu: 1 }"]),
    ...(choices
      ? ["  - !if", '    if: !cel "variables.flag2"', "    then: { name: call, invoke: !ref taker, inputs: { b: 1 } }"]
      : ["  - { name: call, invoke: !ref taker, inputs: { b: 1 } }"]),
    "---",
    "kind: Telo.Definition",
    "metadata: { name: Wrapped }",
    "extends: Telo.Operation",
    "outputType:",
    "  kind: Telo.JsonSchema",
    "  schema: { type: object, properties: { a: { type: integer } } }",
    "resources:",
    "  - kind: Telo.Value",
    "    metadata: { name: inner }",
    "    value: 1",
    "invoke: !ref inner",
    'result: { a: "text" }',
    "",
  ].join("\n");
}

/** What the relational groups judged per instance report in the fixture. */
const RELATIONAL_CODES = new Set(["TEMPLATE_TARGET_MISMATCH", "SCHEMA_VIOLATION", "CONTRACT_INPUTS_MISMATCH"]);

describe("relation sites inside a declaration's options", () => {
  // Anchors only an option inside a declaration holds — one in a field, one in
  // a scope list item — and a template definition's entry point, whose key
  // reads its dispatch target by place.
  it("are judged as a plain analysis judges them", async () => {
    const found = async (name: string, text: string) => {
      const loaded = await loadGenerated(name, text);
      return new StaticAnalyzer()
        .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments })
        .filter((d) => RELATIONAL_CODES.has(d.code as string))
        .map((d) => [d.code, d.message.replace(/ \(when [^)]*\)$/, ""), (d.data as { path?: string }).path]);
    };
    const keyed = await found("relation-census-options.yaml", relationFixture(true));
    const plain = await found("relation-census-plain.yaml", relationFixture(false));
    // Where each finding is written, once, its branch's `then` aside: a
    // message quotes the place its configuration projects, and the merge
    // reports a finding two groups make at one place once.
    const placed = (found: unknown[][]) =>
      [...new Set(found.map(([code, , path]) => `${code} ${String(path).replace(/\.then(?=\.|$)/g, "")}`))].sort();
    expect(placed(keyed)).toEqual(placed(plain));
    expect(placed(keyed)).toEqual([
      "CONTRACT_INPUTS_MISMATCH steps[2].inputs",
      "CONTRACT_INPUTS_MISMATCH targets[1].inputs",
      "SCHEMA_VIOLATION steps[1]",
      "SCHEMA_VIOLATION steps[1].invoke",
      "SCHEMA_VIOLATION steps[1].invoke.value",
      "SCHEMA_VIOLATION steps[1].name",
      "TEMPLATE_TARGET_MISMATCH result.a",
    ]);
  }, 120_000);
});

/** A step whose target is declared only where a flag holds: the step exists in
 *  every configuration, its target resolving in one of them. */
const TARGET_PRESENCE = [
  "kind: Telo.Application",
  "metadata: { name: StepTargetPresence }",
  "imports:",
  `  Run: ${RUN}`,
  "variables:",
  "  flag1: { env: FLAG_1, type: boolean, default: false }",
  "targets:",
  "  - !ref main",
  "--- !if",
  "metadata: { name: target }",
  'if: !cel "variables.flag1"',
  "then:",
  "  kind: Telo.Value",
  "  inputType: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false } }",
  "  value: 1",
  "---",
  "kind: Telo.Sequence",
  "metadata: { name: main }",
  "steps:",
  "  - name: call",
  "    invoke: !ref target",
  "    inputs: { x: 1 }",
  "",
].join("\n");

describe("a relation site reading a reference", () => {
  // What a reference resolves to is a read wherever it resolves: a key read
  // where the target is absent must not stand for where it is declared.
  it("is keyed by what its target resolves to, where it resolves to nothing too", async () => {
    const loaded = await loadGenerated("relation-target-presence.yaml", TARGET_PRESENCE);
    const found = new StaticAnalyzer()
      .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments })
      .filter((d) => d.code === "CONTRACT_INPUTS_MISMATCH")
      .map((d) => [(d.data as { path?: string }).path, d.message]);
    expect(found).toEqual([
      [
        "steps[0].inputs",
        "Telo.Sequence/main: inputs at 'steps[0].inputs' do not satisfy target's declared inputType: / must NOT have additional properties ('x' is not allowed) (when variables.flag1 is true)",
      ],
    ]);
  }, 120_000);
});

describe("a relation key reading a boundary's fill", () => {
  /** The live keys of the relation site of the fixture's step's inputs. */
  const liveKeys = async (file: string): Promise<number> => {
    const loaded = await loadFile(join(ROOT, "tests/__fixtures__/configurations", file));
    let keys = 0;
    const stop = observeKeyCosts((cost) => {
      if (cost.kind === "key-presence" && cost.family === "relation" && cost.role === "live" && cost.site.startsWith('["relation","stepInputs","Telo.Sequence"')) keys++;
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return keys;
  };
  // Classes differing in what the holder does not read fill alike, and are
  // one key; classes filling what it reads apart are a key each.
  it("splits on the fill, never on the class", async () => {
    expect(await liveKeys("relation-fill-no-split.yaml")).toBe(1);
    expect(await liveKeys("relation-fill-shape-choice.yaml")).toBe(2);
  }, 120_000);
});

describe("an own key reading a boundary's fill", () => {
  /** The live keys of the fixture's `holder` resource's root schema site. */
  const liveKeys = async (file: string): Promise<number> => {
    const loaded = await loadFile(join(ROOT, "tests/__fixtures__/configurations", file));
    let keys = 0;
    const stop = observeKeyCosts((cost) => {
      if (cost.kind !== "key-presence" || cost.family !== "schema" || cost.role !== "live" || cost.unionKeys?.length !== 0) return;
      // The resource's own site, not its forward view's.
      const site = JSON.parse(cost.site) as unknown[];
      if (site[1] === "holder" && site[4] !== "view") keys++;
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return keys;
  };
  it("splits on the fill, never on the class", async () => {
    expect(await liveKeys("own-fill-no-split.yaml")).toBe(1);
    expect(await liveKeys("own-fill-shape-choice.yaml")).toBe(2);
  }, 120_000);
});

describe("a template's top-level inputs", () => {
  /** The keys judged for `Wrapper`'s `inputs:` relation. */
  const inputsKeys = async (name: string, text: string): Promise<number> => {
    const loaded = await loadGenerated(name, text);
    let keys = 0;
    const stop = observeKeyCosts((cost) => {
      if (cost.kind !== "door-nodes" || cost.family !== "relation") return;
      const [, group, , declaration, , path] = JSON.parse(cost.site) as unknown[];
      if (group === "templateTargets" && declaration === "Wrapper" && path === "inputs") keys++;
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return keys;
  };
  // The read set depends on which entry is dispatched: only that entry's
  // referent splits its key.
  it("is keyed by the input contract of the entry it dispatches, and no other", async () => {
    expect(await inputsKeys("derived-entry-choice.yaml", derivedEntryChoice())).toBe(2);
    expect(await inputsKeys("derived-entry-sibling.yaml", derivedEntrySibling())).toBe(1);
  }, 120_000);
});

describe("a forward view's relation sites", () => {
  /** The most keys any relation site of a fixture holds, and the most nodes
   *  one key normalizes. */
  const keysPerSite = async (name: string, text: string): Promise<{ keys: number; nodes: number }> => {
    const loaded = await loadGenerated(name, text);
    const keys = new Map<string, number>();
    let nodes = 0;
    const stop = observeKeyCosts((cost) => {
      if (cost.kind !== "door-nodes" || cost.family !== "relation") return;
      keys.set(cost.site, (keys.get(cost.site) ?? 0) + 1);
      nodes = Math.max(nodes, cost.nodes);
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return { keys: Math.max(0, ...keys.values()), nodes };
  };
  // The views are census declarations: a view's relation instances are keyed
  // by what they read, so a consumer's choices split no more keys than the
  // consumer's own sites hold, written at the top level or as a scope member.
  it("hold at most the keys a consumer's own sites hold", async () => {
    const top = await keysPerSite("forwarded-sequence-8.yaml", forwardedSequence(8));
    expect(top.keys).toBeLessThanOrEqual(2);
    const member = await keysPerSite("forwarded-sequence-with-8.yaml", forwardedSequenceNested(8, "with"));
    expect(member.keys).toBeLessThanOrEqual(2);
    expect(member.nodes).toBeLessThanOrEqual(top.nodes);
    // Written inline as a step's target, the consumer is a declaration of its
    // own kind: its holder's relation checks read the reference left in its place.
    const inline = await keysPerSite("forwarded-sequence-inline-8.yaml", forwardedSequenceNested(8, "inline"));
    expect(inline.keys).toBeLessThanOrEqual(top.keys);
  }, 600_000);
  // A key holds a sibling entry's view only where a reference aimed between
  // them joins the two: a body repeating an entry n times costs each key the
  // same whatever n is.
  it("hold no sibling view nothing references", async () => {
    const fan = (n: number) =>
      [
        "kind: Telo.Application",
        "metadata: { name: Fans }",
        "targets: [!ref fan]",
        "---",
        "kind: Telo.Definition",
        "metadata: { name: Fan }",
        "extends: Telo.Task",
        "schema: { type: object, required: [items], properties: { items: { type: array, items: { type: string } } } }",
        "resources:",
        "  - !for-each",
        "    metadata: { name: members }",
        '    in: !cel "self.items"',
        "    emit:",
        "      kind: Telo.Sequence",
        '      steps: [{ name: s, value: !cel "each.value" }]',
        "targets:",
        "  - !for-each",
        '    in: !cel "self.items"',
        "    emit: !ref members[each.index]",
        "---",
        "kind: Fans.Fan",
        "metadata: { name: fan }",
        `items: [${Array.from({ length: n }, (_, i) => `item${i}`).join(", ")}]`,
        "",
      ].join("\n");
    const two = await keysPerSite("fan-2.yaml", fan(2));
    const eight = await keysPerSite("fan-8.yaml", fan(8));
    expect(two.nodes).toBeGreaterThan(0);
    expect(eight.nodes).toBe(two.nodes);
  }, 120_000);
});

describe("a union's schema site", () => {
  /** The schema keys each site of the declaration `sequence` holds, by the
   *  place its region is written at. */
  const schemaKeys = async (name: string, text: string): Promise<Map<string, number>> => {
    const loaded = await loadGenerated(name, text);
    const keys = new Map<string, number>();
    const stop = observeKeyCosts((cost) => {
      if (cost.kind !== "schema") return;
      const [, declaration, , written] = JSON.parse(cost.site) as unknown[];
      if (declaration === "sequence") keys.set(JSON.stringify(written), (keys.get(JSON.stringify(written)) ?? 0) + 1);
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return keys;
  };
  // A union reads each site carved beneath it by its verdict per branch,
  // folded over them all: the choices beneath split its key by verdict, never
  // by their combination.
  it("holds one key per verdict of the choices beneath it", async () => {
    const tried = await schemaKeys("union-site-W-4.yaml", flagSequenceInTry(4));
    expect(Math.max(...tried.values())).toBeLessThanOrEqual(2);
    const outer = JSON.stringify(["steps", 0]);
    const refused2 = await schemaKeys("union-site-Wf-2.yaml", flagSequenceInTryRefused(2));
    const refused4 = await schemaKeys("union-site-Wf-4.yaml", flagSequenceInTryRefused(4));
    expect(refused4.get(outer)).toBe(refused2.get(outer));
  }, 120_000);
});

describe("a kind document's own key", () => {
  // A body entry naming a module declaration reads what the reference resolves
  // to, never that declaration whole: a member nothing reads splits no key.
  it("holds a declaration its body names as what the reference resolves to", async () => {
    const loaded = await loadGenerated("kind-document-referent-choice.yaml", kindDocumentReferentChoice());
    const keys = new Map<string, number>();
    const stop = observeKeyCosts((cost) => {
      if (cost.kind !== "door-nodes" || cost.family !== "schema") return;
      const [, declaration] = JSON.parse(cost.site) as unknown[];
      if (declaration === "Holder") keys.set(cost.site, (keys.get(cost.site) ?? 0) + 1);
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    expect(keys.size).toBeGreaterThan(0);
    expect([...keys.values()].every((n) => n === 1)).toBe(true);
  }, 120_000);
});

describe("the scopes on the way to a site", () => {
  /** Each family's keys and their door nodes at every site of `holder` a
   *  region of `padded` does not hold: neither in it nor its declaration's
   *  root. */
  const outside = async (p: number): Promise<Record<string, string>> => {
    const loaded = await loadGenerated(`scope-padding-${p}.yaml`, scopePadding(p));
    const sites: Record<string, string[]> = {};
    const stop = observeKeyCosts((cost) => {
      if (cost.kind !== "door-nodes") return;
      const id = JSON.parse(cost.site) as unknown[];
      const [name, path] = id[0] === "relation" ? [id[3], id[5]] : [id[1], id[3]];
      const text = Array.isArray(path) ? path.join(".") : String(path);
      if (name !== "holder" || text === "" || text.startsWith("with[1]") || text.startsWith("with.1")) return;
      (sites[`${cost.family} ${text}`] ??= []).push(String(cost.nodes));
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return Object.fromEntries(Object.entries(sites).map(([site, nodes]) => [site, nodes.join(",")]));
  };
  // A member nothing outside it reads is held as its identity alone: its
  // choices split no other site's key and grow no other site's door.
  it("holds a sibling scope member as its identity alone", async () => {
    const keys = (found: Record<string, string>) => Object.fromEntries(Object.entries(found).map(([site, nodes]) => [site, nodes.split(",").length]));
    const [none, one, four] = [await outside(0), await outside(1), await outside(4)];
    expect(Object.keys(none).length).toBeGreaterThan(0);
    expect(keys(four)).toEqual(keys(none));
    // With no choice in the member, the holder's sites are judged through one
    // door, its nodes counted at the first: sizes compare where each has its own.
    expect(four).toEqual(one);
  }, 120_000);
});

/** Compile `source` as `file` beside the sources, returning its messages. */
function compile(file: string, source: string, rootFile = file): string[] {
  const host = ts.createCompilerHost({});
  const read = host.readFile;
  host.readFile = (name) => (resolve(name) === resolve(file) ? source : read(name));
  const exists = host.fileExists;
  host.fileExists = (name) => resolve(name) === resolve(file) || exists(name);
  const program = ts.createProgram({
    rootNames: [rootFile],
    options: {
      noEmit: true,
      strict: true,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      skipLibCheck: true,
      customConditions: ["source"],
    },
    host,
  });
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file !== undefined && resolve(d.file.fileName) === resolve(file))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

describe("the relation reader table", () => {
  it("refuses to compile a table missing a group's reader", () => {
    const file = join(SRC, "__relation-table-probe.ts");
    const source = [
      'import type { RelationReaderTable } from "./relation-sites.js";',
      'declare const partial: Omit<RelationReaderTable, "annotations">;',
      "export const table: RelationReaderTable = partial;",
    ].join("\n");
    expect(compile(file, source).some((m) => m.includes("annotations"))).toBe(true);
  }, 120_000);

  it("refuses to compile a rule input holding a declaration or a manifest list", () => {
    const file = join(SRC, "relation-sites.ts");
    const written = readFileSync(file, "utf8");
    const marker = "export interface RelationRuleInput {\n";
    expect(written).toContain(marker);
    expect(compile(file, written)).toEqual([]);
    for (const field of ["readonly declaration: ResourceManifest;", "readonly manifests: readonly ResourceManifest[];"]) {
      const widened = written.replace(marker, `${marker}  ${field}\n`);
      expect(compile(file, widened).some((m) => m.includes("'true' is not assignable"))).toBe(true);
    }
  }, 120_000);

  it("refuses to compile a door, a rule input or a reader scope holding a validator", () => {
    const file = join(SRC, "relation-sites.ts");
    const written = readFileSync(file, "utf8");
    const validator = "readonly validator: { validate: (data: unknown) => unknown };";
    for (const marker of ["export interface RelationDoor {\n", "export interface RelationRuleInput {\n", "export interface RelationReaderScope {\n"]) {
      expect(written).toContain(marker);
      const widened = written.replace(marker, `${marker}  ${validator}\n`);
      expect(compile(file, widened).some((m) => m.includes("'true' is not assignable"))).toBe(true);
    }
    const registry = written.replace("readonly defs: DefinitionLookup;", "readonly defs: DefinitionRegistry;");
    expect(registry).not.toBe(written);
    const withImport = `import type { DefinitionRegistry } from "./definition-registry.js";\n${registry}`;
    expect(compile(file, withImport).some((m) => m.includes("'true' is not assignable"))).toBe(true);
  }, 120_000);
});
