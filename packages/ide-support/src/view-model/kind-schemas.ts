import {
  declarableBuiltinKinds,
  isModuleKind,
  SchemaLinker,
  sha256Base64Url,
  type AnalysisRegistry,
  type LoadedGraph,
  type LoadedModule,
  type SchemaModule,
} from "@telorun/analyzer";
import type { JsonSchema, KindSchemaResult, ViewModel } from "@telorun/editor-protocol";
import type { ResourceManifest } from "@telorun/sdk";
import { cachedNewDeclaration } from "./new-declaration-cache.js";

/**
 * The author-facing schema of each kind in an owner's import closure, as a form
 * reads it: inherited properties folded in along `extends` and every shape it
 * reaches linked in, so it is self-contained — and of each declarable built-in
 * kind. Each answer carries what a new declaration of the kind is written with
 * (`AnalysisRegistry.newDeclaration`). One per analysis.
 */
export class KindSchemas {
  private readonly linker = new SchemaLinker();
  private readonly modules = new Map<string, SchemaModule>();
  /** Module name → the module it names, nearest the entry first. */
  private readonly byName = new Map<string, SchemaModule>();
  private readonly schemas = new Map<string, JsonSchema | null>();
  private readonly answers = new Map<string, Promise<KindSchemaResult>>();

  constructor(
    private readonly graph: LoadedGraph,
    private readonly registry: AnalysisRegistry,
  ) {
    const queue = [graph.entry];
    for (let loaded = queue.shift(); loaded; loaded = queue.shift()) {
      const module = this.moduleOf(loaded);
      if (!module || this.byName.has(module.name)) continue;
      this.byName.set(module.name, module);
      for (const edge of graph.importEdges.get(loaded.owner.source)?.values() ?? []) {
        const target = graph.modules.get(edge.targetSource);
        if (target) queue.push(target);
      }
    }
  }

  /** The kind's schema, `kind` canonical (`<module>.<Name>`); undefined for a
   *  kind no module of the closure declares. */
  schema(kind: string): JsonSchema | undefined {
    const known = this.schemas.get(kind);
    if (known !== undefined) return known ?? undefined;
    const dot = kind.lastIndexOf(".");
    const module = dot > 0 ? this.byName.get(kind.slice(0, dot)) : undefined;
    const schema = (module ? this.linker.kindSchema(kind.slice(dot + 1), module) : builtinSchema(kind)) ?? null;
    this.schemas.set(kind, schema);
    return schema ?? undefined;
  }

  /** `telo/kindSchema`'s answer: the schema and the new declaration's members,
   *  with a content digest of both. */
  answer(kind: string): Promise<KindSchemaResult> {
    let answer = this.answers.get(kind);
    if (!answer) {
      const schema = this.schema(kind);
      const newDeclaration = schema ? cachedNewDeclaration(this.registry, kind, schema) : undefined;
      answer = schema
        ? sha256Base64Url(new TextEncoder().encode(JSON.stringify({ schema, newDeclaration }))).then((hash) => ({
            kind,
            digest: `sha256-${hash}`,
            schema,
            ...(newDeclaration ? { newDeclaration } : {}),
          }))
        : Promise.resolve(null);
      this.answers.set(kind, answer);
    }
    return answer;
  }

  /** `model` with each kind of its module graph carrying its schema's digest. */
  async withDigests(model: ViewModel): Promise<ViewModel> {
    const graph = model.moduleGraph;
    if (!graph) return model;
    const kinds = await Promise.all(
      graph.kinds.map(async (kind) => {
        const answer = await this.answer(kind.id);
        return answer ? { ...kind, schemaDigest: answer.digest } : kind;
      }),
    );
    return { ...model, moduleGraph: { ...graph, kinds } };
  }

  private moduleOf(loaded: LoadedModule): SchemaModule | undefined {
    const source = loaded.owner.source;
    const known = this.modules.get(source);
    if (known) return known;
    const root = loaded.owner.manifests.find((m) => m && isModuleKind(m.kind));
    const name = root?.metadata?.name;
    if (typeof name !== "string") return undefined;
    const documents = [loaded.owner, ...loaded.partials].flatMap((file) => file.manifests);
    const declarations = new Map<string, ResourceManifest | undefined>();
    const exports = (root as { exports?: { kinds?: unknown; resources?: unknown } }).exports;
    let imports: Map<string, SchemaModule> | undefined;
    const importsOf = () => {
      const out = new Map<string, SchemaModule>();
      for (const [alias, edge] of this.graph.importEdges.get(source) ?? []) {
        const target = this.graph.modules.get(edge.targetSource);
        const targetModule = target && this.moduleOf(target);
        if (targetModule) out.set(alias, targetModule);
      }
      return out;
    };
    const module: SchemaModule = {
      id: source,
      name,
      exportedKinds: names(exports?.kinds),
      exportedResources: names(exports?.resources),
      // Read on first use, so a module importing its importer terminates.
      get imports() {
        return (imports ??= importsOf());
      },
      declaration(declared) {
        if (declarations.has(declared)) return declarations.get(declared);
        const document = documents.find(
          (m): m is ResourceManifest => !!m && !isModuleKind(m.kind) && m.metadata?.name === declared,
        );
        declarations.set(declared, document);
        return document;
      },
    };
    this.modules.set(source, module);
    return module;
  }
}

/** A declarable built-in kind's schema (`Telo.<Name>`), as the built-in
 *  vocabulary declares it. */
function builtinSchema(kind: string): JsonSchema | undefined {
  if (!kind.startsWith("Telo.")) return undefined;
  const definition = declarableBuiltinKinds().find((builtin) => `Telo.${builtin.metadata.name}` === kind);
  return definition?.schema as JsonSchema | undefined;
}

/** The names a list holds; undefined for anything that is not a list. */
function names(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : undefined;
}
