import type { ResourceManifest } from "@telorun/sdk";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { declarableBuiltinKinds } from "../src/builtins.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { kindDeclarationOf } from "../src/kind-declaration.js";
import { SchemaLinker, type SchemaModule } from "../src/linked-schemas.js";
import { Loader } from "../src/manifest-loader.js";
import { isModuleKind } from "../src/module-kinds.js";
import type { ManifestSource } from "../src/types.js";

const MODULES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../modules");

const fileSource: ManifestSource = {
  supports: (url) => isAbsolute(url),
  async read(url) {
    const file = statSync(url, { throwIfNoEntry: false })?.isDirectory() ? join(url, "telo.yaml") : url;
    return { text: readFileSync(file, "utf8"), source: file };
  },
  resolveRelative: (base, relative) => resolve(dirname(base), relative),
};

describe("every declarable kind", () => {
  it("is scaffolded, from its linked schema, with no schema issue but a required member it leaves unwritten", async () => {
    const libraries = readdirSync(MODULES).filter((name) => {
      const manifest = join(MODULES, name, "telo.yaml");
      return existsSync(manifest) && /^kind:\s*Telo\.Library\b/m.test(readFileSync(manifest, "utf8"));
    });
    const imports = libraries.map((name, i) => `  M${i}: ${join(MODULES, name)}`).join("\n");
    const entry = "/virtual/stdlib.yaml";
    const source: ManifestSource = {
      supports: (url) => url === entry || fileSource.supports(url),
      read: async (url) =>
        url === entry
          ? { text: `kind: Telo.Application\nmetadata: { name: Stdlib }\nimports:\n${imports}\n`, source: url }
          : fileSource.read(url),
      resolveRelative: fileSource.resolveRelative,
    };
    const loaded = await new Loader([source]).loadGraph(entry, { desugarImports: true });
    const manifests = flattenForAnalyzer(loaded);
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(loaded) }, registry);
    const judge = registry.moduleGraphDeps(manifests).writeJudge!;

    // The modules the way a host hands them to the linker.
    const modules = new Map<string, SchemaModule>();
    const moduleOf = (file: (typeof loaded.modules extends Map<string, infer M> ? M : never)): SchemaModule | undefined => {
      const source = file.owner.source;
      const known = modules.get(source);
      if (known) return known;
      const root = file.owner.manifests.find((m) => m && isModuleKind(m.kind)) as
        | (ResourceManifest & { exports?: { kinds?: string[]; resources?: string[] } })
        | undefined;
      const name = root?.metadata?.name;
      if (typeof name !== "string") return undefined;
      const documents = [file.owner, ...file.partials].flatMap((f) => f.manifests);
      let imported: Map<string, SchemaModule> | undefined;
      const module: SchemaModule = {
        id: source,
        name,
        exportedKinds: root?.exports?.kinds,
        exportedResources: root?.exports?.resources,
        get imports() {
          if (!imported) {
            imported = new Map();
            for (const [alias, edge] of loaded.importEdges.get(source) ?? []) {
              const target = loaded.modules.get(edge.targetSource);
              const targetModule = target && moduleOf(target);
              if (targetModule) imported.set(alias, targetModule);
            }
          }
          return imported;
        },
        declaration: (declared) =>
          documents.find((m): m is ResourceManifest => !!m && !isModuleKind(m.kind) && m.metadata?.name === declared),
      };
      modules.set(source, module);
      return module;
    };

    const linker = new SchemaLinker();
    const linked = new Map<string, Record<string, any>>();
    for (const definition of declarableBuiltinKinds()) {
      linked.set(`Telo.${definition.metadata.name}`, definition.schema as Record<string, any>);
    }
    for (const file of loaded.modules.values()) {
      const module = moduleOf(file);
      if (!module || !file.owner.manifests.some((m) => m?.kind === "Telo.Library")) continue;
      for (const document of [file.owner, ...file.partials].flatMap((f) => f.manifests)) {
        const declared = document && kindDeclarationOf(document);
        if (!declared || declared.kind === "Telo.Abstract") continue;
        const schema = linker.kindSchema(document!.metadata!.name as string, module);
        if (schema) linked.set(`${module.name}.${document!.metadata!.name}`, schema as Record<string, any>);
      }
    }
    expect(linked.size).toBeGreaterThan(100);

    const keyOf = (issue: { path: string; message: string }) => `${issue.path}\0${issue.message}`;
    const offending: string[] = [];
    const scaffolds = new Map<string, Record<string, unknown>>();
    let scaffolded = 0;
    for (const [kind, schema] of linked) {
      const members = registry.newDeclaration(kind, schema);
      if (!members || Object.keys(members).length === 0) continue;
      scaffolded++;
      scaffolds.set(kind, members);
      const declaration = (fields: Record<string, unknown>) =>
        ({ kind, metadata: { name: "sweep" }, ...fields }) as ResourceManifest;
      const before = new Set((judge.issues(declaration({})) ?? []).map(keyOf));
      const after = judge.issues(declaration(members));
      expect(after, kind).toBeDefined();
      for (const issue of after!) {
        if (before.has(keyOf(issue)) || (issue as { keyword?: string }).keyword === "required") continue;
        offending.push(`${kind} ${issue.path}: ${issue.message}`);
      }
    }
    expect(scaffolded).toBeGreaterThan(0);
    expect(offending).toEqual([]);

    // The independent oracle: each scaffold written as a document beside the
    // stdlib's own imports, judged by a whole static analysis rather than the
    // judge the scaffold was filtered with. A kind is written as its import's alias.
    const aliasOf = new Map<string, string>();
    for (const [alias, edge] of loaded.importEdges.get(entry) ?? []) {
      const target = loaded.modules.get(edge.targetSource);
      const name = target && moduleOf(target)?.name;
      if (name) aliasOf.set(name, alias);
    }
    const written = new Map<string, string>();
    const documents: string[] = [];
    for (const [kind, members] of scaffolds) {
      const [module, ...rest] = kind.split(".");
      const spelled = module === "Telo" ? module : aliasOf.get(module!);
      if (!spelled) continue;
      const name = `sweep_${written.size}`;
      written.set(name, kind);
      documents.push(JSON.stringify({ kind: `${spelled}.${rest.join(".")}`, metadata: { name }, ...members }));
    }
    const checkedSource: ManifestSource = {
      ...source,
      read: async (url) => {
        const base = await source.read(url);
        return url === entry ? { ...base, text: `${base.text}---\n${documents.join("\n---\n")}\n` } : base;
      },
    };
    const checked = await new Loader([checkedSource]).loadGraph(entry, { desugarImports: true });
    const checkedManifests = flattenForAnalyzer(checked);
    const diagnostics = new StaticAnalyzer().analyze(
      checkedManifests,
      { moduleDocuments: collectModuleDocuments(checked) },
      new AnalysisRegistry(),
    );
    const refused: string[] = [];
    for (const diagnostic of diagnostics) {
      const data = diagnostic.data as { resource?: { name?: string }; path?: string } | undefined;
      const kind = data?.resource?.name && written.get(data.resource.name);
      // Only schema refusals are held: a required member the scaffold leaves unwritten is
      // the one it may draw, and a rule over a filled-in value is the author's to meet.
      if (!kind || diagnostic.code !== "SCHEMA_VIOLATION" || /required property/.test(diagnostic.message)) continue;
      refused.push(`${kind} ${data?.path}: ${diagnostic.message}`);
    }
    // Every scaffolded kind is reached today; a kind the app imports no alias for would drop out.
    expect(written.size / scaffolded).toBeGreaterThanOrEqual(0.9);
    expect(refused).toEqual([]);
  }, 600_000);
});
