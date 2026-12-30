import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { AnalysisDiagnostic, ManifestSource } from "../src/types.js";
import { fileSource, loadFile, ROOT } from "./configuration-corpus.js";

/**
 * `x-telo-context-ref-from` as a path read from the object holding the region —
 * data, then each reference slot crossed — or a list of them as ordered
 * alternatives; beside `x-telo-context-withheld`, withheld where no alternative
 * names anything; the node's own keywords where the path holds nothing.
 */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/context-ref-from");

async function analysis(file: string): Promise<AnalysisDiagnostic[]> {
  const loaded = await loadFile(join(FIXTURES, file));
  return new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
}

const findings = (diagnostics: AnalysisDiagnostic[]) =>
  diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { resource?: { name?: string } }).resource?.name} ${(d.data as { path?: string }).path}: ${d.message}`)
    .sort();

describe("x-telo-context-ref-from", () => {
  it("types a binding where its path names something and withholds it where it names nothing", async () => {
    expect(findings(await analysis("telo.yaml"))).toEqual([
      // The write declares no answer: the node's own keywords, closed and empty.
      "CEL_UNKNOWN_FIELD closedEmpty effects[0]: RefKinds.Editor/closedEmpty: !path: 'result.id' is not defined (available: none)",
      "CEL_UNKNOWN_FIELD misspelt url: RefKinds.Lookup/misspelt: !cel: 'sheet.titel' is not defined (available: id, title)",
      // The first alternative holds a type.
      "CEL_UNKNOWN_FIELD typedFirst effects[1]: RefKinds.Editor/typedFirst: !path: 'result.titel' is not defined (available: id, title)",
      // The first alternative's data prefix is absent: the second types it.
      "CEL_UNKNOWN_FIELD typedSecond effects[1]: RefKinds.Editor/typedSecond: !path: 'result.nmae' is not defined (available: id, name)",
      "CEL_UNKNOWN_IDENTIFIER noSheet url: RefKinds.Lookup/noSheet: !cel: 'sheet' is not available here: the lookup names no sheet in `sheet`.",
    ]);
  }, 120_000);

  it("finds a binding's declaration through the alternative that types it", async () => {
    // The editor's reading: the analysed set, its references resolved.
    const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, "telo.yaml"), { desugarImports: true });
    const registry = new AnalysisRegistry();
    const { manifests } = await analyzeLoadedGraph(graph, { registry });
    const query = registry.analysisOf(manifests).celScope;
    const site = (name: string, member: string) =>
      query.contextDeclarationSite(query.resourceFor("RefKinds.Editor", name)!, "effects[0]", ["sample", member]);
    // Both alternatives name something: the first is read.
    expect(site("bothNamed", "title")).toMatchObject({ kind: "RefKinds.Write", name: "saveInline", path: "sample.properties.title" });
    expect(site("typedSecond", "name")).toMatchObject({ kind: "RefKinds.Table", name: "people", path: "sample.properties.name" });
  }, 120_000);

  it("withholds a binding a nested region shadows where its own path crosses a reference naming nothing", async () => {
    expect(findings(await analysis("board/telo.yaml"))).toEqual([
      "CEL_UNKNOWN_FIELD board nodes[0].content[2].label: Self.Board (RefBoard.Board)/board: !path: 'sheet.titel' is not defined (available: id, title)",
      "CEL_UNKNOWN_IDENTIFIER board nodes[0].content[1].label: Self.Board (RefBoard.Board)/board: !path: 'sheet' is not available here: the node's lookup names no sheet in `sheet`.",
    ]);
  }, 120_000);

  it("leaves the binding open where the slot is a library's kind-only input", async () => {
    expect(findings(await analysis("lib/telo.yaml"))).toEqual([]);
  }, 120_000);

  it("types a binding from a contract projected from the declaration the slot holds, inline or named", async () => {
    expect(findings(await analysis("projected/telo.yaml"))).toEqual([
      "CEL_TYPE_ERROR inline pageTypes[2].links: PageKinds.Pager/inline: !cel: no \"+\" is declared over int, string",
      "CEL_TYPE_ERROR inline pageTypes[3].links: PageKinds.Pager/inline: !cel: no \"+\" is declared over list<string>, string",
      "CEL_TYPE_ERROR inline pageTypes[4].links: PageKinds.Pager/inline: !cel: no overload of \"upperAscii\" takes string|null.upperAscii(): string.upperAscii(): string; null.upperAscii() is taken by none",
      "CEL_UNKNOWN_FIELD inline pageTypes[1].links: PageKinds.Pager/inline: !cel: 'record.nxt' is not defined (available: next)",
      "CEL_UNKNOWN_FIELD inline pageTypes[5].links: PageKinds.Pager/inline: !cel: 'record.author.nmae' is not defined (available: name)",
      "CEL_UNKNOWN_FIELD named pageTypes[1].links: PageKinds.Pager/named: !cel: 'record.titel' is not defined (available: title)",
      // The instance a library exports, projected in that library's scope.
      "CEL_UNKNOWN_FIELD named pageTypes[3].links: PageKinds.Pager/named: !cel: 'record.skew' is not defined (available: sku)",
      "CEL_UNKNOWN_IDENTIFIER absent pageTypes[0].links: PageKinds.Pager/absent: !cel: 'record' is not available here: the page type names no extraction in `extract`.",
    ]);
  }, 120_000);

  it("types a binding by the projection each configuration of the declaration holds", async () => {
    expect(findings(await analysis("projected/choice/telo.yaml"))).toEqual([
      "CEL_UNKNOWN_FIELD digest line: PageKinds.Digest/digest: !cel: 'answer.fields.title' is not defined (available: summary) (when variables.short is false)",
      "CEL_UNKNOWN_FIELD pager pageTypes[0].label: PageKinds.Pager/pager: !cel: 'answer.fields.title' is not defined (available: summary) (when variables.short is false)",
      "CEL_UNKNOWN_FIELD pager pageTypes[0].links: PageKinds.Pager/pager: !cel: 'record.title' is not defined (available: summary) (when variables.short is false)",
      "CEL_UNKNOWN_FIELD pager pageTypes[1].label: PageKinds.Pager/pager: !cel: 'answer.fields.summary' is not defined (available: title) (when variables.short is true)",
      "CEL_UNKNOWN_FIELD pager pageTypes[1].links: PageKinds.Pager/pager: !cel: 'record.summary' is not defined (available: title) (when variables.short is true)",
      // The extraction's kind inherits the contract.
      "CEL_UNKNOWN_FIELD pager pageTypes[2].label: PageKinds.Pager/pager: !cel: 'answer.fields.title' is not defined (available: summary) (when variables.short is false)",
      "CEL_UNKNOWN_FIELD pager pageTypes[2].links: PageKinds.Pager/pager: !cel: 'record.title' is not defined (available: summary) (when variables.short is false)",
      "CEL_UNKNOWN_FIELD pager pageTypes[3].label: PageKinds.Pager/pager: !cel: 'answer.fields.summary' is not defined (available: title) (when variables.short is true)",
      "CEL_UNKNOWN_FIELD pager pageTypes[3].links: PageKinds.Pager/pager: !cel: 'record.summary' is not defined (available: title) (when variables.short is true)",
    ]);
  }, 120_000);

  it("types a binding from the nearest contract along extends, projected from the declaration reached", async () => {
    expect(findings(await analysis("projected/inherited/merged/telo.yaml"))).toEqual([
      // A path crossing two references.
      "CEL_UNKNOWN_FIELD digest line: PageKinds.Digest/digest: !cel: 'answer.fields.titel' is not defined (available: title)",
      "CEL_UNKNOWN_FIELD pager pageTypes[0].links: PageKinds.Pager/pager: !cel: 'record.titel' is not defined (available: title)",
      "CEL_UNKNOWN_FIELD pager pageTypes[1].links: PageKinds.Pager/pager: !cel: 'record.titel' is not defined (available: title)",
      "CEL_UNKNOWN_FIELD pager pageTypes[2].links: PageKinds.Pager/pager: !cel: 'record.bylin' is not defined (available: byline)",
      "CEL_UNKNOWN_FIELD pager pageTypes[3].links: PageKinds.Pager/pager: !cel: 'record.titel' is not defined (available: title)",
      "CEL_UNKNOWN_FIELD pager pageTypes[4].links: PageKinds.Pager/pager: !cel: 'record.title' is not defined (available: count)",
    ]);
  }, 120_000);

  it("types a base: child by its own entries, and refuses one projecting none at its declaration alone", async () => {
    const found = (await analysis("projected/inherited/based/telo.yaml")).filter((d) => d.severity === 1);
    expect(
      found.map((d) => [d.code, (d.data as { resource?: { name?: string } }).resource?.name, (d.data as { path?: string }).path]).sort(),
    ).toEqual([
      ["CEL_UNKNOWN_FIELD", "projecting", "pageTypes[0].links"],
      ["CEL_UNKNOWN_FIELD", "projecting", "pageTypes[1].links"],
      ["SCHEMA_PROJECTION_FROM_UNRESOLVED", "bare", ""],
      ["SCHEMA_PROJECTION_FROM_UNRESOLVED", "bareInline", "pageTypes[0].extract"],
    ]);
    expect(found.filter((d) => d.code === "CEL_UNKNOWN_FIELD").map((d) => d.message)).toEqual([
      "PageKinds.Pager/projecting: !cel: 'record.mapped' is not defined (available: price)",
      "PageKinds.Pager/projecting: !cel: 'record.mapped' is not defined (available: price)",
    ]);
  }, 120_000);

  it("reads a plain inherited answer as a step's result reads it, from a concrete kind and from an abstract", async () => {
    expect(findings(await analysis("projected/inherited/plain/telo.yaml"))).toEqual([
      "CEL_UNKNOWN_FIELD calling outputs.digest: Telo.Sequence/calling: !cel: 'steps.loose.result.fields.digets' is not defined (available: digest)",
      "CEL_UNKNOWN_FIELD calling outputs.title: Telo.Sequence/calling: !cel: 'steps.reread.result.fields.titel' is not defined (available: title)",
      "CEL_UNKNOWN_FIELD pager pageTypes[0].links: PageKinds.Pager/pager: !cel: 'record.titel' is not defined (available: title)",
      "CEL_UNKNOWN_FIELD pager pageTypes[1].links: PageKinds.Pager/pager: !cel: 'record.digets' is not defined (available: digest)",
    ]);
  }, 120_000);

  it("types a library's kind-only input by its kind's contract, a part its own declaration decides open", async () => {
    const found = findings(await analysis("projected/inherited/lib/telo.yaml"));
    expect(found.filter((line) => !line.startsWith("SCHEMA_PROJECTION_FROM_UNRESOLVED projecting"))).toEqual([
      "CEL_UNKNOWN_FIELD pager pageTypes[0].links: PageKinds.Pager/pager: !cel: 'record.titel' is not defined (available: title)",
    ]);
  }, 120_000);

  it("types a binding by the entries an edited declaration holds, analysed again", async () => {
    const analyzer = new StaticAnalyzer();
    const main = join(FIXTURES, "projected/inherited/merged/telo.yaml");
    const named = async (field: string) => {
      const source: ManifestSource = {
        ...fileSource,
        read: async (url) => {
          const { text, source: at } = await fileSource.read(url);
          return { source: at, text: at === main ? text.replace(/(name: article \}\nfields: \{ )title/, `$1${field}`) : text };
        },
      };
      const graph = await new Loader([source]).loadGraph(main, { desugarImports: true });
      return findings((await analyzeLoadedGraph(graph, { analyzer })).diagnostics).filter((line) => line.includes("pageTypes[1]"));
    };
    expect(await named("titel")).toEqual([
      "CEL_UNKNOWN_FIELD pager pageTypes[1].links: PageKinds.Pager/pager: !cel: 'record.title' is not defined (available: titel)",
    ]);
    expect(await named("title")).toEqual([
      "CEL_UNKNOWN_FIELD pager pageTypes[1].links: PageKinds.Pager/pager: !cel: 'record.titel' is not defined (available: title)",
    ]);
  }, 120_000);

  it("refuses at the kind a path the holder cannot follow, a malformed value, and the mark beside both typings", async () => {
    const diagnostics = (await analysis("invalid/telo.yaml")).filter((d) =>
      ["CONTEXT_REF_FROM_INVALID", "SCHEMA_VIOLATION", "CONTEXT_WITHHELD_INVALID"].includes(d.code),
    );
    const at = (binding: string, annotation: string) =>
      `schema.properties.effects.x-telo-context.properties.${binding}.${annotation}`;
    expect(diagnostics.map((d) => [d.code, (d.data as { path?: string }).path]).sort()).toEqual(
      [
        ["CONTEXT_REF_FROM_INVALID", at("data", "x-telo-context-ref-from")],
        ["CONTEXT_REF_FROM_INVALID", at("endsAtSlot", "x-telo-context-ref-from")],
        ["CONTEXT_REF_FROM_INVALID", at("misspelt", "x-telo-context-ref-from")],
        ["CONTEXT_WITHHELD_INVALID", at("both", "x-telo-context-withheld")],
        ["SCHEMA_VIOLATION", at("empty", "x-telo-context-ref-from")],
        ["SCHEMA_VIOLATION", at("gap", "x-telo-context-ref-from")],
        ["SCHEMA_VIOLATION", at("number", "x-telo-context-ref-from")],
      ].sort(),
    );
  }, 120_000);
});
