import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { doorCare, invariantDeclarations } from "../src/key-door.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";
import {
  observeAnalysisRuns,
  observeCelSiteJudgements,
  observeIdentifierPasses,
  observeKeyCosts,
  type AnalysisRunPurpose,
  type CelSiteJudgement,
  type KeyCost,
} from "../src/cel-site-judgements.js";
import { ConditionedNameIndex } from "../src/conditioned-name-index.js";
import { KeyParts } from "../src/key-parts.js";
import { costApplication, flagSequence, flagTargets, forwardedSequence, loadGenerated, RUN } from "./configuration-cost-fixtures.js";
import { configurationsWithin } from "./configuration-enumeration.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../src");

/** What the type checker makes of step k's result in configuration `flags`
 *  (1-based): text where its flag is off, the literal where the first is on,
 *  else what `steps.step<k-1>.result + 1` yields over the step before. */
function stepType(flags: readonly boolean[], k: number): "off" | "one" | "int" | "dyn" {
  if (!flags[k - 1]) return "off";
  if (k === 1) return "one";
  // A sum the checker refuses (text plus a number) is typed `dyn`, as one over
  // `dyn` is.
  return stepType(flags, k - 1) === "off" || stepType(flags, k - 1) === "dyn" ? "dyn" : "int";
}

/** The keys step k's expression has in fixture V of `n` flags: one per
 *  distinct class of the step it reads, over the configurations holding it. */
function expectedKeys(n: number, k: number): number {
  const classes = new Set<string>();
  for (let bits = 0; bits < 2 ** n; bits++) {
    const flags = Array.from({ length: n }, (_, i) => (bits & (1 << i)) !== 0);
    if (!flags[k - 1]) continue;
    classes.add(stepType(flags, k - 1));
  }
  return classes.size;
}

describe("CEL sites of fixture V", () => {
  for (const n of [2, 3, 4]) {
    it(`judges each step's expression once per key at N=${n}`, async () => {
      const loaded = await loadGenerated(`flag-sequence-${n}.yaml`, flagSequence(n));
      const judgements: CelSiteJudgement[] = [];
      const stop = observeCelSiteJudgements((judgement) => judgements.push(judgement));
      try {
        new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
      } finally {
        stop();
      }
      const bySite = new Map<string, string[]>();
      for (const { site, key } of judgements) bySite.set(site!, [...(bySite.get(site!) ?? []), key!]);
      const counts: Record<string, number> = {};
      for (const [site, keys] of bySite) {
        expect(new Set(keys).size, site).toBe(keys.length);
        const [, name, , path] = JSON.parse(site) as [unknown, unknown, unknown, string];
        if (name === "sequence") counts[path] = keys.length;
      }
      const expected: Record<string, number> = {};
      for (let k = 2; k <= n; k++) expected[`steps[${k - 1}].value.then`] = expectedKeys(n, k);
      expect(counts).toEqual(expected);
      for (const count of Object.values(counts)) expect(count).toBeLessThanOrEqual(3);
    }, 120_000);
  }
});

const fileSource: ManifestSource = {
  supports: (url) => isAbsolute(url),
  async read(url) {
    const file = existsSync(url) && statSync(url).isDirectory() ? join(url, "telo.yaml") : url;
    return { text: readFileSync(file, "utf8"), source: file };
  },
  resolveRelative: (base, relative) => resolve(dirname(base), relative),
};

async function loadFixture(name: string) {
  const file = join(SRC, "../../../tests/__fixtures__/configurations", name);
  const graph = await new Loader([fileSource]).loadGraph(file, { desugarImports: true });
  return { manifests: flattenForAnalyzer(graph), moduleDocuments: collectModuleDocuments(graph) };
}

describe("a key of a site absent at its witness", () => {
  const presencesOf = async (name: string, text: string) => {
    const loaded = await loadGenerated(name, text);
    const presences: Extract<KeyCost, { kind: "key-presence" }>[] = [];
    const stop = observeKeyCosts((cost) => {
      if (cost.kind === "key-presence") presences.push(cost);
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return presences;
  };
  it("reads no place beyond the site and covers nothing beyond its own region, in every key family", async () => {
    const presences = await presencesOf("flag-targets-2.yaml", flagTargets(2));
    const absent = presences.filter((p) => p.absent);
    expect(absent.some((p) => p.family === "schema")).toBe(true);
    for (const family of ["cel", "schema", "relation"] as const) {
      expect(presences.some((p) => p.family === family)).toBe(true);
    }
    expect(absent.filter((p) => p.reads !== 0 || p.covered !== 0)).toEqual([]);
  }, 120_000);
  it("does so where a forward view holds the sites", async () => {
    const presences = await presencesOf("forwarded-sequence-2.yaml", forwardedSequence(2));
    for (const family of ["cel", "schema", "relation"] as const) {
      expect(presences.some((p) => p.family === family)).toBe(true);
    }
    expect(presences.filter((p) => p.absent && (p.reads !== 0 || p.covered !== 0))).toEqual([]);
  }, 120_000);
});

describe("a key of a site a root context covers", () => {
  /** A provider whose root context types `row` from `model`, and a resource
   *  of it holding `padding` entries no expression reads. */
  const rooted = (padding: number) => `kind: Telo.Application
metadata: { name: Rooted }
variables:
  column: { env: COLUMN, type: string, enum: [text, status], default: text }
---
kind: Telo.JsonSchema
metadata: { name: Todo }
schema: { type: object, properties: { text: { type: string }, status: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Cell }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  x-telo-context:
    type: object
    properties:
      row: { x-telo-context-from-root: model, x-telo-context-eval: accessor }
  properties:
    model: { x-telo-ref: { kind: Telo.Type, use: schema } }
    value: { x-telo-eval: accessor }
    padding: { type: array, items: { type: string } }
---
kind: Self.Cell
metadata: { name: cell }
model: !ref Todo
padding: [${Array.from({ length: padding }, (_, i) => `p${i}`).join(", ")}]
value: !if
  if: !cel "variables.column == 'status'"
  then: !path "row.status"
  else: !path "row.text"
`;
  const extents = async (padding: number) => {
    const loaded = await loadGenerated(`root-context-${padding}.yaml`, rooted(padding));
    const found: number[] = [];
    const stop = observeKeyCosts((cost) => {
      if (cost.kind === "cel-extent" && cost.site.includes('"value')) found.push(cost.nodes);
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    } finally {
      stop();
    }
    return found;
  };
  it("holds the places its bindings read, never the whole declaration", async () => {
    const small = await extents(0);
    expect(small.length).toBeGreaterThan(0);
    expect(await extents(40)).toEqual(small);
  }, 120_000);
});

describe("the analyses one analysis makes", () => {
  const cases: Array<[string, () => ReturnType<typeof loadFixture>]> = [
    ...[1, 2, 4].map((n): [string, () => ReturnType<typeof loadFixture>] => [
      `fixture V at N=${n}`,
      () => loadGenerated(`flag-sequence-${n}.yaml`, flagSequence(n)),
    ]),
    // A branch no configuration takes.
    ["a dead branch", () => loadFixture("dead-branch.yaml")],
    // And an option inside it its baseline does not take.
    ["an option inside a dead branch", () => loadFixture("dead-branch-nested-option.yaml")],
  ];
  for (const [label, load] of cases) {
    it(`builds one environment per key: ${label}`, async () => {
      const loaded = await load();
      const runs: AnalysisRunPurpose[] = [];
      const judgements: CelSiteJudgement[] = [];
      let identifierPasses = 0;
      const stopRuns = observeAnalysisRuns((purpose) => runs.push(purpose));
      const stopJudgements = observeCelSiteJudgements((judgement) => judgements.push(judgement));
      const stopIdentifiers = observeIdentifierPasses(() => (identifierPasses += 1));
      const analyzer = new StaticAnalyzer();
      try {
        analyzer.analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
      } finally {
        stopRuns();
        stopJudgements();
        stopIdentifiers();
      }
      expect(identifierPasses).toBeGreaterThan(0);
      const count = (purpose: AnalysisRunPurpose) => runs.filter((run) => run === purpose).length;
      // One environment per key.
      const keys = new Set(judgements.map((j) => `${j.site}\0${j.key}`));
      expect(count("door")).toBe(keys.size);
    }, 120_000);
  }
});

/** What one analysis of `loaded` costs: every cost reported, and the keys. */
function costsOf(loaded: { manifests: Parameters<StaticAnalyzer["analyze"]>[0]; moduleDocuments: any }) {
  const costs: KeyCost[] = [];
  let doors = 0;
  const stopCosts = observeKeyCosts((cost) => costs.push(cost));
  const stopRuns = observeAnalysisRuns((purpose) => {
    if (purpose === "door") doors++;
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stopCosts();
    stopRuns();
  }
  const normalizations = costs.flatMap((c) => (c.kind === "normalization" ? [c] : []));
  const environments = costs.flatMap((c) => (c.kind === "typed-environment" ? [c.content] : []));
  return { doors, normalizations, environments };
}

describe("what building the keys' environments costs", () => {
  it("normalizes a declaration no configuration varies once per outcome of its references, whatever the key count", async () => {
    const invariantAt: number[] = [];
    const keysAt: number[] = [];
    for (const n of [1, 2, 3]) {
      const { doors, normalizations } = costsOf(await loadGenerated(`flag-sequence-${n}.yaml`, flagSequence(n)));
      const invariant = normalizations.filter((c) => c.invariant);
      const pairs = new Map<object, Set<string>>();
      for (const c of invariant) pairs.set(c.declaration, (pairs.get(c.declaration) ?? new Set()).add(c.outcomes));
      // Never twice for one declaration and one outcome of each reference.
      expect(invariant.length).toBe([...pairs.values()].reduce((sum, outcomes) => sum + outcomes.size, 0));
      invariantAt.push(invariant.length);
      keysAt.push(doors);
    }
    // The same declarations at every N, while the keys grow.
    expect(new Set(invariantAt).size).toBe(1);
    expect(keysAt[2]).toBeGreaterThan(keysAt[0]!);
  }, 120_000);

  it("adds one normalization and no typed environment per padding declaration", async () => {
    const plain = costsOf(await loadGenerated("flag-sequence-2.yaml", flagSequence(2)));
    const padded = costsOf(await loadGenerated("flag-sequence-2-padded.yaml", flagSequence(2, 40)));
    expect(padded.doors - plain.doors).toBe(40);
    expect(padded.normalizations.length - plain.normalizations.length).toBe(40);
    // Forty keys whose expressions read nothing type in one environment.
    expect(padded.environments.length - plain.environments.length).toBeLessThanOrEqual(1);
  }, 120_000);

  const environmentCases: Array<[string, () => ReturnType<typeof loadGenerated>]> = [
    ...[1, 2, 3].map((n): [string, () => ReturnType<typeof loadGenerated>] => [
      `fixture V at N=${n}`,
      () => loadGenerated(`flag-sequence-${n}.yaml`, flagSequence(n)),
    ]),
    ["fixture S at N=2", () => loadGenerated("flag-targets-2.yaml", flagTargets(2))],
  ];
  for (const [label, load] of environmentCases) {
    it(`builds one typed environment per distinct content, at most one per key: ${label}`, async () => {
      const { doors, environments } = costsOf(await load());
      expect(new Set(environments).size).toBe(environments.length);
      expect(environments.length).toBeLessThanOrEqual(doors);
    }, 120_000);
  }

  it("gives two keys whose projections are equal the same normalized objects", async () => {
    const loaded = await loadGenerated(
      "equal-projections.yaml",
      `kind: Telo.Application
metadata: { name: EqualProjections }
imports:
  Run: ${join(SRC, "../../../modules/run")}
variables:
  flag1: { env: FLAG_1, type: boolean, default: false }
  flag2: { env: FLAG_2, type: boolean, default: false }
---
kind: Telo.Value
metadata: { name: a }
value: !if
  if: !cel "variables.flag1"
  then: 1
  else: 2
---
kind: Telo.Value
metadata: { name: b }
value: !cel "'b'"
---
kind: Telo.Value
metadata: { name: c }
value: !if
  if: !cel "variables.flag2"
  then: 3
  else: 4
`,
    );
    const options = { moduleDocuments: loaded.moduleDocuments };
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(loaded.manifests, options, registry);
    const { union, dimensions } = new StaticAnalyzer().configurationsOf(loaded.manifests, options);
    const configurations = configurationsWithin(dimensions);
    const ctx = registry._context();
    const care = doorCare(union, union.space.some(configurations.map((c) => union.space.assignment(c))));
    const parts = new KeyParts({
      union,
      names: new ConditionedNameIndex(union),
      careAt: () => care,
      defs: ctx.definitions!,
      aliases: ctx.aliases!,
      aliasesByModule: ctx.aliasesByModule ?? new Map(),
      templates: undefined,
    });
    const named = (name: string) => union.declarations.find((d) => d.manifest.metadata?.name === name)!;
    const at = (flag1: boolean, flag2: boolean) => ({
      assignment: configurations.find((c) => {
        const value = (flag: string) => Object.entries(c).find(([key]) => key.endsWith(flag))?.[1];
        return value("flag1") === flag1 && value("flag2") === flag2;
      })!,
    });
    expect(configurations).toHaveLength(4);
    // `a` reads flag1 alone: equal wherever flag1 is.
    expect(parts.partAt(named("a"), at(true, false), 0)).toBe(parts.partAt(named("a"), at(true, true), 0));
    expect(parts.partAt(named("a"), at(false, false), 0)).not.toBe(parts.partAt(named("a"), at(true, false), 0));
    // `b` holds no choice: one part, the same at every witness.
    const b = parts.partAt(named("b"), at(false, false), 0);
    expect(b.fixed).toBe(true);
    for (const [x, y] of [[false, true], [true, false], [true, true]] as const) {
      expect(parts.partAt(named("b"), at(x, y), 0)).toBe(b);
    }
  }, 120_000);
});

describe("what deriving the sites' contexts costs", () => {
  // Every site's context holds the kernel globals, which list every resource:
  // derived per site, the analysis is quadratic in the resources.
  it("derives each distinct context once, the same contexts however many sites read them", async () => {
    for (const shape of ["reached", "isolated"] as const) {
      for (const configurations of [0, 1] as const) {
        const at = await Promise.all(
          [20, 40].map(async (resources) => {
            const loaded = await loadGenerated(
              `context-derivations-${shape}-${configurations}-${resources}.yaml`,
              costApplication(shape, configurations, resources),
            );
            const derivations: string[] = [];
            let sites = 0;
            const stop = observeKeyCosts((cost) => {
              if (cost.kind === "context-derivation") derivations.push(cost.content);
              else if (cost.kind === "scope") sites++;
            });
            try {
              new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
            } finally {
              stop();
            }
            expect(new Set(derivations).size).toBe(derivations.length);
            return { sites, derivations: derivations.length };
          }),
        );
        expect(at[1]!.sites).toBeGreaterThan(at[0]!.sites);
        expect(at[1]!.derivations).toBe(at[0]!.derivations);
      }
    }
  }, 120_000);
});

const SHAPES = `kind: Telo.Application
metadata:
  name: ShapeRegistry
variables:
  flag1: { env: FLAG_1, type: boolean, default: false }
---
kind: Telo.JsonSchema
metadata:
  name: Plain
schema:
  type: object
  properties:
    y: { type: string }
---
kind: Telo.JsonSchema
metadata:
  name: Result
schema:
  type: object
  properties:
    x: !if
      if: !cel "variables.flag1"
      then: { type: integer }
---
kind: Telo.JsonSchema
metadata:
  name: Child
extends: Result
schema:
  type: object
---
kind: Telo.Definition
metadata:
  name: Op
extends: Telo.Task
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  properties:
    plain: { $ref: "telo://Self/Plain" }
    result: { $ref: "telo://Self/Child" }
---
kind: Self.Op
metadata:
  name: op
plain: { y: a }
result: { x: 1 }
`;

describe("the shared registry", () => {
  it("holds only the named shapes no configuration varies, and none another run registered", async () => {
    const loaded = await loadGenerated("shape-registry.yaml", SHAPES);
    const options = { moduleDocuments: loaded.moduleDocuments };
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(loaded.manifests, options, registry);
    const shared = [...registry._context().definitions!.sharedNamedShapeIds()].filter((id) =>
      id.startsWith("telo:ShapeRegistry/"),
    );
    const { union } = new StaticAnalyzer().configurationsOf(loaded.manifests, options);
    const invariant = new Set(
      [...invariantDeclarations(union)].map((d) => `telo:ShapeRegistry/${String(d.manifest.metadata?.name)}`),
    );
    for (const id of shared) expect(invariant.has(id), id).toBe(true);
    // `Child` is declared everywhere alike, but folds a parent a choice varies.
    expect(shared).toEqual(["telo:ShapeRegistry/Plain"]);
  }, 120_000);
});

const MEMBER_TARGET = `kind: Telo.Application
metadata:
  name: MemberTarget
imports:
  Run: ${RUN}
variables:
  flag1: { env: FLAG_1, type: boolean, default: false }
targets:
  - !ref main
---
kind: Telo.Sequence
metadata: { name: main }
with:
  - kind: Telo.Value
    metadata: { name: target }
    outputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        additionalProperties: false
        properties:
          x: { type: integer }
          y: !if
            if: !cel "variables.flag1"
            then: { type: integer }
    value: { x: 1 }
steps:
  - name: call
    invoke: !ref target
  - name: read
    value: !cel "steps.call.result.y"
`;

describe("a step invoking a member of its own scope", () => {
  it("is typed from the member as each configuration declares it", async () => {
    const loaded = await loadGenerated("member-target.yaml", MEMBER_TARGET);
    const found = new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    expect(found.map((d) => [d.code, (d.data as { path?: string }).path, d.message])).toEqual([
      [
        "CEL_UNKNOWN_FIELD",
        "steps[1].value",
        "Telo.Sequence/main: !cel: 'steps.call.result.y' is not defined (available: x) (when variables.flag1 is false)",
      ],
    ]);
  }, 120_000);
});

const CALL_SLOT = `
kind: Telo.Application
metadata:
  name: CallSlot
variables:
  flag1: { env: FLAG_1, type: boolean, default: false }
targets:
  - !ref op
---
kind: Telo.Function
metadata:
  name: pick
params: []
returns: !if
  if: !cel "variables.flag1"
  then: { schema: { type: integer } }
  else: { schema: { type: string } }
body: !cel "dyn(1)"
---
kind: Telo.Definition
metadata:
  name: Op
extends: Telo.Task
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  properties:
    payload: { type: integer, x-telo-eval: compile }
---
kind: Self.Op
metadata:
  name: op
payload: !cel "Self.pick()"
`;

describe("a value held to its slot", () => {
  it("is judged by what its expression was typed as in each configuration", async () => {
    const loaded = await loadGenerated("call-slot.yaml", CALL_SLOT);
    const found = new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    expect(found.map((d) => [d.code, (d.data as { path?: string }).path, d.message])).toEqual([
      [
        "CEL_TYPE_ERROR",
        "payload",
        "Self.Op (CallSlot.Op)/op: CEL at 'payload' produces 'Self.pick()', declared 'string', but the field expects 'integer'. (when variables.flag1 is false)",
      ],
    ]);
  }, 120_000);
});

describe("the per-site model's boundary", () => {
  it("lists every module reading the union and its conditions", () => {
    const readers = readdirSync(SRC)
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => /from "\.\/(presence-condition|conditioned-expansion)\.js"/.test(readFileSync(join(SRC, file), "utf8")))
      .sort();
    expect(readers).toEqual([
      // The driver: one analysis, its configurations and the site solution.
      "analyzer.ts",
      // What a body wrote in a forward view of the union, its options taken.
      "body-writer.ts",
      // The one boot walk, lifted over the union: each reach where it holds.
      "boot-targets.ts",
      // Which boundary shapes a CEL key splits on, by where their classes hold.
      "boundary-split.ts",
      // What a native function's data site holds, over every configuration: a
      // pass carrying conditions.
      "callable-data-findings.ts",
      // A lifted body's findings reported with their conditions, for a test.
      "cel-site-judgements.ts",
      // The site model and the witness loop.
      "cel-site-solve.ts",
      // The reading of choices, which produces each branch's condition.
      "choice-reading.ts",
      // Co-referrers in a scope, in a scoped import's instance, or reached by
      // no dispatch, over every configuration: passes carrying conditions.
      "co-referrer-findings.ts",
      // The call graph over every configuration, each element under its
      // condition.
      "conditioned-call-graph.ts",
      "conditioned-expansion.ts",
      // Name resolution's outcomes, each under its condition.
      "conditioned-name-index.ts",
      // Labels: the one cover.
      "configuration-dimensions.ts",
      "configuration-merge.ts",
      // What a consumer's expansion of a template body refuses, over every
      // configuration: a pass carrying conditions.
      "consumer-expansion-findings.ts",
      // Init-order loops over every configuration: a pass carrying conditions.
      "cycle-findings.ts",
      // The document-level stages: the module documents' judged once per class
      // of the choices in the fields each reads, the kind documents' once.
      "document-findings.ts",
      // Edges a selector written in CEL decides, over every configuration: a
      // pass carrying conditions.
      "dynamic-selector-findings.ts",
      // The call a template hands its entry on by, as a class a key holds.
      "entry-call.ts",
      // Eval-mode conflicts between a union's branches, held where reached.
      "eval-mode-branch-findings.ts",
      // A refused construct's consequences, as a cover holding where it does.
      "expansion-sites.ts",
      // The one finishing step: covers, settling and merge over conditions.
      "finishing-pipeline.ts",
      // A declaration's referrers through the union's forward views carrying its reference.
      "forward-view-referrers.ts",
      // The imports a pass judging supplied resources reads, each where present.
      "held-entry-imports.ts",
      // What an import supplies for a host-path input, typed by the key judging its CEL site.
      "import-host-path-findings.ts",
      // An import read once per class of its inputs' options.
      "import-input-classes.ts",
      "index.ts",
      // Which application inputs each configuration requires, as conditions.
      "input-requirements.ts",
      // The class a type's named shapes take in the library instance it names each in.
      "instance-shapes.ts",
      // The door: what one key's environment answers, read off the union.
      "key-door.ts",
      // What a key's environment is built from: each declaration normalized
      // at the key's witness, interned.
      "key-parts.ts",
      // A kind document's annotation refusals, a named shape's per class.
      "kind-annotation-findings.ts",
      // The names a kind's CEL contexts declare, each under its condition.
      "kind-context-names.ts",
      // A kind document's contract refusals, compared per class pair.
      "kind-contract-findings.ts",
      // A kind schema's walk into named shapes, joined by the reach fixpoint.
      "kind-shape-walk.ts",
      // A library instance's own documents over the entry's configurations.
      "library-instance-union.ts",
      // A union pass's reading of a lifted template body, unit by unit.
      "lifted-body-findings.ts",
      // Mark reach over every configuration: a pass carrying conditions.
      "mark-reach-findings.ts",
      // The one function index: each callable's classes, each under its
      // condition, and a name's resolution conditioned in written order.
      "module-function-index.ts",
      // The passes over a module's whole population of declarations: import aliases
      // a kind's contexts shadow, and export entries naming nothing.
      "module-population-findings.ts",
      // Named inline declarations drawn into the union, each held where its
      // slot is reached.
      "named-inline-declarations.ts",
      // The one reader of named shapes: classes, reach and stand-ins.
      "named-shape-reader.ts",
      // The need table over every configuration: a pass carrying conditions.
      "need-table-findings.ts",
      // What is written beneath a declaration, under the options on the way.
      "nested-declarations.ts",
      // Status reads nothing starts, over every configuration: a pass carrying
      // conditions.
      "observed-state-never-run-findings.ts",
      // A dependency's references to an optional input an import omits, held
      // in the library's own space and carried into the importer's.
      "omitted-input-references.ts",
      // What the bodies an application's declarations run need of an import's
      // open bindings, over every configuration: a pass carrying conditions.
      "open-body-reads.ts",
      // Every option a document writes, as views a pass reads.
      "option-views.ts",
      // Where a declaration's own checks are cut into sites.
      "own-check-sites.ts",
      // The one placement: a view's place map moves a finding to its consumer.
      "placement.ts",
      // The port checks over every configuration: passes carrying conditions.
      "port-findings.ts",
      // Where a region of a declaration stands at a witness: what a relation
      // site's key is normalized in.
      "region-part.ts",
      // Resource inputs, shared libraries and optional references over every
      // configuration: passes carrying conditions.
      "resource-input-findings.ts",
      // Rule verdicts settled in written order over their conditions.
      "resource-rule-relation.ts",
      // Rethrow placement over every configuration: a pass carrying conditions.
      "rethrow-findings.ts",
      // Rules no instance exercised, as conditions over every configuration.
      "rule-absence.ts",
      // Kind schema compile failures, a shape class compiled once each.
      "schema-compile-findings.ts",
      // In-place cycles, each labelled by its classes' conditions.
      "schema-in-place-cycle-findings.ts",
      // Scope-member collisions and scoped sinks: passes carrying conditions.
      "scope-member-findings.ts",
      // The scoped imports a module writes, each with its presence.
      "scoped-import-index.ts",
      // A union's declarations at one point of its configurations.
      "settled-module.ts",
      // A supplied resource raising a code its input's kind ties to an input:
      // a pass carrying conditions.
      "substitution-findings.ts",
      // Library values typed through a resource input, judged at each import: a
      // pass carrying conditions.
      "supplied-value-findings.ts",
      // A second start of one instance over every configuration: a pass
      // carrying conditions.
      "target-duplicate-findings.ts",
      // Template body and forward checks over every configuration: passes
      // carrying conditions.
      "template-body-findings.ts",
      // A lifted body walk restricted to one way of deciding it.
      "template-body-projection.ts",
      // A template body's CEL sites, read once off its lifted reading.
      "template-body-sites.ts",
      // A consumer's expansion of a template body, lifted over every
      // configuration for the forward views.
      "template-consumer-expansion.ts",
      // Its variant labels through the cover; converted in card 3c-7.
      "template-definition-check.ts",
      // Calls into a template's dispatch entry, each edge under its condition.
      "template-dispatch-edges.ts",
      // What a lifted body dispatches, each dispatch under its condition.
      "template-dispatches.ts",
      // The one body expansion, lifted for the forward views.
      "template-expansion.ts",
      // The one forward-view builder, lifted over the union.
      "template-forward.ts",
      // The text checks over every configuration: a pass carrying conditions.
      "text-findings.ts",
      // Throws unions, catch ladders and retry policies over every
      // configuration: a pass carrying conditions.
      "throws-findings.ts",
      // The whole-application passes that carry conditions, each run once over
      // the union.
      "union-passes.ts",
      // The union world's placement of the passes' findings, each choice on
      // the way decided where the finding holds.
      "union-placement.ts",
      // Relative host paths in schema defaults, a named shape's per class.
      "validate-host-path-defaults.ts",
      // Scoped imports named like a module alias, held where present.
      "validate-scoped-imports.ts",
      // Named shapes a configuration varies, as the class each takes at a point.
      "varying-shapes.ts",
      // A view's binding: a definition's condition composed into the
      // configurations' for the template-definitions cover.
      "view-binding.ts",
      // How a pass's finding reads where it holds: split by the conditions it
      // reads, or a dead branch's witness.
      "world-reader.ts",
      // What a reference names where its holder wrote it, each answer where it holds.
      "written-references.ts",
      // Zone regions and the checks over them: passes carrying conditions.
      "zone-region-findings.ts",
      // Zone requirements over every configuration: a pass carrying conditions.
      "zone-requirement-findings.ts",
    ]);
  });

  it("refuses to compile a judge whose input holds a manifest list", () => {
    const file = join(SRC, "cel-judge.ts");
    const written = readFileSync(file, "utf8");
    const marker = "export interface CelJudgeWorld {\n";
    expect(written).toContain(marker);
    const compile = (source: string) => {
      const host = ts.createCompilerHost({});
      const read = host.readFile;
      host.readFile = (name) => (resolve(name) === resolve(file) ? source : read(name));
      const program = ts.createProgram({
        rootNames: [file],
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
    };
    expect(compile(written)).toEqual([]);
    const widened = written.replace(marker, `${marker}  readonly manifests: readonly ResourceManifest[];\n`);
    expect(compile(widened).some((m) => m.includes("holdsNoManifestList") || m.includes("'true' is not assignable"))).toBe(true);
  }, 120_000);

  it("refuses to compile a read table missing an annotation", () => {
    const file = join(SRC, "__read-table-probe.ts");
    const source = [
      'import { ANNOTATION_READS, type AnnotationReadTable } from "./annotation-reads.js";',
      'const partial: Omit<AnnotationReadTable, "x-telo-path-params-for"> = ANNOTATION_READS;',
      "export const table: AnnotationReadTable = partial;",
    ].join("\n");
    const host = ts.createCompilerHost({});
    const read = host.readFile;
    host.readFile = (name) => (resolve(name) === resolve(file) ? source : read(name));
    const exists = host.fileExists;
    host.fileExists = (name) => resolve(name) === resolve(file) || exists(name);
    const program = ts.createProgram({
      rootNames: [file],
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
    const messages = ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.file !== undefined && resolve(d.file.fileName) === resolve(file))
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    expect(messages.some((m) => m.includes("x-telo-path-params-for"))).toBe(true);
  }, 120_000);
});
