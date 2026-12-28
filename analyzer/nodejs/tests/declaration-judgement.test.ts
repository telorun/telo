import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { makeTaggedSentinel } from "@telorun/templating";
import type { ResourceManifest } from "@telorun/sdk";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { DeclarationCrossing } from "../src/declaration-crossing.js";
import { judgementPopulation, type DeclarationFinding, type JudgedLoad } from "../src/declaration-judgement.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import { Loader } from "../src/manifest-loader.js";
import { validatorCompiles } from "../src/validator-cache.js";
import { fileSource, ROOT } from "./configuration-corpus.js";

// One declaration judged alone, inside a load's analysis: what it finds is
// what the whole module's analysis finds at the same declaration written in
// the manifest (`twin/telo.yaml` is the application with each judged
// declaration written beside the others).

const FIXTURES = join(ROOT, "tests/__fixtures__/declaration-judgement");
const PLACEMENT = { module: "JudgeApp" };

interface Loaded {
  load: JudgedLoad;
  crossing: DeclarationCrossing;
  analyzer: StaticAnalyzer;
  manifests: ResourceManifest[];
}

/** `file` loaded; with `analyzed` false, as a load reading its verdict back
 *  leaves it: registered, and judged by nothing yet. */
async function loaded(file: string, analyzed = true): Promise<Loaded> {
  const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, file), { desugarImports: true });
  const registry = new AnalysisRegistry();
  const { registration, manifests, moduleDocuments, applicationSources } = registerLoadedGraph(graph, registry);
  const analyzer = new StaticAnalyzer();
  if (analyzed) analyzer.analyzeRegistered(manifests, { moduleDocuments, applicationSources }, registration);
  return {
    load: { manifests, registration, moduleDocuments, applicationSources },
    crossing: registry.analysisOf(manifests).crossing,
    analyzer,
    manifests,
  };
}

let app: Loaded;
let twin: Loaded;
/** What the whole twin's analysis finds at each of its declarations. */
const wholeFindings = new Map<string, string[]>();
/** The message it reports at each, by name and code. */
const wholeMessages = new Map<string, string>();

/** A reference bound as the crossing binds the one `name` holds at `pointer`. */
function boundAt(at: Loaded, name: string, pointer: string): unknown {
  const holder = at.manifests.find((m) => m.metadata?.name === name)!;
  const answer = at.crossing.cross(holder, pointer);
  if (answer.kind !== "reached") throw new Error(`nothing reached at ${name}${pointer}`);
  return answer.reference;
}

/** The twin's declaration `name` as a host hands it in: its references bound,
 *  its metadata its name alone. */
function handedIn(name: string, at: Loaded = app): ResourceManifest {
  const { metadata, ...written } = twin.manifests.find(
    (m) => m.metadata?.name === name && (m.metadata as { module?: string }).module === "JudgeApp",
  ) as ResourceManifest;
  return {
    ...written,
    metadata: { name: metadata.name },
    handler: boundAt(at, "nightly", "/handler"),
    board: boundAt(at, "nightly", "/board"),
  } as ResourceManifest;
}

const summary = (found: DeclarationFinding[]) => found.map((f) => `${f.code} ${f.pointer ?? "(elsewhere)"}`).sort();

beforeAll(async () => {
  app = await loaded("app/telo.yaml");
  twin = await loaded("twin/telo.yaml");
  const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, "twin/telo.yaml"), { desugarImports: true });
  for (const d of (await analyzeLoadedGraph(graph)).diagnostics) {
    const name = (d.data as { resource?: { name?: string } } | undefined)?.resource?.name;
    if (!name) continue;
    wholeFindings.set(name, [...(wholeFindings.get(name) ?? []), String(d.code)].sort());
    wholeMessages.set(`${name} ${d.code}`, d.message);
  }
}, 120_000);

describe("a declaration judged alone", () => {
  it("finds at it what the whole module's analysis finds at it", () => {
    const cases: Record<string, string> = {
      misspelled: "/when",
      misfit: "/args/id",
      wordy: "",
      untitled: "/title",
      reserved: "/board",
    };
    for (const [name, pointer] of Object.entries(cases)) {
      const found = app.analyzer.judgeDeclaration(app.load, handedIn(name), PLACEMENT);
      expect(found.map((f) => f.code).sort(), name).toEqual(wholeFindings.get(name));
      expect(found.map((f) => f.pointer), name).toEqual([pointer]);
    }
  });

  it("finds nothing at a declaration nothing refuses", () => {
    const fresh = { ...handedIn("nightly"), metadata: { name: "fresh" }, name: "fresh" } as ResourceManifest;
    expect(app.analyzer.judgeDeclaration(app.load, fresh, PLACEMENT)).toEqual([]);
  });

  it("reads its kind in canonical spelling, whatever alias its module imports the kind's module under", async () => {
    const aliased = await loaded("alias/telo.yaml");
    const misfit = { ...handedIn("misfit", aliased), metadata: { name: "misfit" } } as ResourceManifest;
    expect(misfit.kind).toBe("Acme.Job");
    expect(summary(aliased.analyzer.judgeDeclaration(aliased.load, misfit, { module: "AliasApp" }))).toEqual([
      "CONTRACT_INPUTS_MISMATCH /args/id",
    ]);
  });

  it("judges a reference bound to a library's own declaration against that declaration", () => {
    const via = {
      ...handedIn("misfit"),
      metadata: { name: "viaInternal" },
      handler: boundAt(app, "libraryJob", "/handler"),
    } as ResourceManifest;
    const found = app.analyzer.judgeDeclaration(app.load, via, PLACEMENT);
    expect(summary(found)).toEqual(["CONTRACT_INPUTS_MISMATCH /args/id"]);
    expect(found[0]!.message).toContain("internalHandler's declared inputType");
  });
});

describe("what a finding says", () => {
  const messages = (declaration: ResourceManifest) =>
    app.analyzer.judgeDeclaration(app.load, declaration, PLACEMENT).filter((f) => f.pointer !== undefined).map((f) => [f.pointer, f.message]);

  it("is the sentence true at its pointer, with no kind, name or tag before it", () => {
    const { metadata, ...unnamed } = handedIn("wordy");
    void metadata;
    expect(messages(handedIn("misspelled"))).toEqual([["/when", "'event.sise' is not defined (available: id, size)"]]);
    expect(messages({ ...handedIn("misspelled"), when: "often" } as ResourceManifest)).toEqual([["/when", "/when must be boolean"]]);
    expect(messages(handedIn("wordy"))).toEqual([["", "The name is longer than twelve characters."]]);
    expect(messages(unnamed as ResourceManifest)).toEqual([["", "The name is longer than twelve characters."]]);
    expect(messages(handedIn("reserved"))).toEqual([["/board", "A board reserves the name 'closed'."]]);
  });

  it("names the declaration where the whole module's analysis reports it", () => {
    expect(wholeMessages.get("misspelled CEL_UNKNOWN_FIELD")).toBe("Acme.Job/misspelled: !cel: 'event.sise' is not defined (available: id, size)");
    expect(wholeMessages.get("wordy RESOURCE_RULE_VIOLATED")).toBe("Acme.Job/wordy: The name is longer than twelve characters.");
    expect(wholeMessages.get("reserved REFERRER_RULE_VIOLATED")).toBe("Acme.Job/reserved at 'board': required by Acme.Board — A board reserves the name 'closed'.");
  });
});

describe("the relations it takes part in", () => {
  it("reports a co-referrer it clashes with at that declaration, and itself at its own", () => {
    const found = app.analyzer.judgeDeclaration(app.load, handedIn("clash"), PLACEMENT);
    expect(summary(found)).toEqual(["RESOURCE_RULE_VIOLATED ", "RESOURCE_RULE_VIOLATED (elsewhere)"]);
    expect(found.find((f) => f.pointer === undefined)!.message).toMatch(/^Acme\.Job\/nightly: /);
  });

  it("reports nothing about declarations whose findings it takes no part in", () => {
    // The twin already holds a clash on `board` and every other defect.
    expect(twin.analyzer.judgeDeclaration(twin.load, { ...handedIn("nightly", twin), metadata: { name: "fresh" }, name: "fresh" } as ResourceManifest, PLACEMENT)).toEqual([]);
    const joining = { ...handedIn("clash", twin), metadata: { name: "late" } } as ResourceManifest;
    expect(summary(twin.analyzer.judgeDeclaration(twin.load, joining, PLACEMENT))).toEqual(["RESOURCE_RULE_VIOLATED "]);
  });

  it("reads what an expression reads under `resources` off its parsed tree, never its text", () => {
    const reached = (source: string) =>
      judgementPopulation(app.load, {
        kind: "Acme.Handler",
        metadata: { name: "probe" },
        label: makeTaggedSentinel("cel", source),
      } as ResourceManifest).manifests.flatMap((m) => {
        const name = m.metadata?.name;
        return (m.metadata as { module?: string }).module === "JudgeApp" && (name === "board" || name === "greeter") ? [name] : [];
      });
    // A string literal spelling a read, and a comprehension variable named `resources`.
    expect(reached('"resources.board" + string([1].map(resources, resources.greeter))')).toEqual([]);
    expect(reached("string(resources.board.label)")).toContain("board");
  });
});

describe("the validator cache", () => {
  it("compiles nothing for a judgement whose schemas the registry holds", () => {
    app.analyzer.judgeDeclaration(app.load, handedIn("wordy"), PLACEMENT);
    const before = validatorCompiles();
    app.analyzer.judgeDeclaration(app.load, { ...handedIn("wordy"), metadata: { name: "again" } } as ResourceManifest, PLACEMENT);
    expect(validatorCompiles() - before).toBe(0);
  });

  it("compiles nothing for a second judgement of a load no analysis validated", async () => {
    const warm = await loaded("app/telo.yaml", false);
    const notice = (name: string) => ({ kind: "Acme.Notice", metadata: { name }, title: "Ran again" }) as ResourceManifest;
    expect(warm.analyzer.judgeDeclaration(warm.load, notice("first"), PLACEMENT)).toEqual([]);
    const before = validatorCompiles();
    warm.analyzer.judgeDeclaration(warm.load, notice("second"), PLACEMENT);
    expect(validatorCompiles() - before).toBe(0);
  });

  it("keeps no validator for a schema a judged declaration carries", () => {
    const value = (i: number) =>
      ({
        kind: "Telo.Value",
        metadata: { name: `value${i}` },
        outputType: {
          kind: "Telo.JsonSchema",
          schema: { type: "object", required: [`f${i}`], properties: { [`f${i}`]: { type: "string" } } },
        },
        value: { [`f${i}`]: "x" },
      }) as ResourceManifest;
    const defs = app.load.registration.registry._context().definitions!;
    app.analyzer.judgeDeclaration(app.load, value(0), PLACEMENT);
    const kept = defs.keptValidatorCount();
    const compiles = validatorCompiles();
    for (let i = 1; i <= 20; i++) expect(app.analyzer.judgeDeclaration(app.load, value(i), PLACEMENT)).toEqual([]);
    expect(validatorCompiles() - compiles).toBeGreaterThanOrEqual(20);
    expect(defs.keptValidatorCount()).toBe(kept);
  });
});
