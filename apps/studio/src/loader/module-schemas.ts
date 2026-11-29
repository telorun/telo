import { SchemaLinker, type SchemaModule, type SiblingSchema } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import type { ModuleSchemas, ParsedManifest, Workspace } from "../model";
import { canonicalizeSchemaRefs } from "./declaring-scope";

/**
 * The schemas of a workspace's loaded modules, read across module boundaries.
 *
 * A kind's schema points into other modules' shapes under the aliases of the
 * module that DECLARES it, so reading one needs that module's imports and the
 * documents they lead to — which the workspace holds. The analyzer owns what a
 * reference means (`SchemaLinker`); this only answers which module an alias
 * reaches and what it declares.
 */
export class WorkspaceSchemas {
  private readonly linker = new SchemaLinker();
  private readonly modules = new Map<string, SchemaModule>();

  constructor(private readonly workspace: Workspace) {}

  /** The schema of a kind `manifest` declares, as a form reads it: its reference
   *  constraints canonical and every shape it reaches linked in. */
  kindSchema(manifest: ParsedManifest, schema: Record<string, unknown>): Record<string, unknown> {
    return this.linker.link(
      canonicalizeSchemaRefs(this.workspace, manifest, schema),
      this.moduleOf(manifest),
    );
  }

  /** What `manifest`'s own views ask about schemas. */
  forModule(manifest: ParsedManifest): ModuleSchemas {
    const module = this.moduleOf(manifest);
    return {
      link: (schema) => this.linker.link(schema, module),
      schemaFrom: (expression, at): SiblingSchema | undefined =>
        this.linker.schemaFrom(expression, at, module),
    };
  }

  private moduleOf(manifest: ParsedManifest): SchemaModule {
    const known = this.modules.get(manifest.filePath);
    if (known) return known;
    const workspace = this.workspace;
    const declarations = new Map<string, ResourceManifest>();
    let imports: Map<string, SchemaModule> | undefined;
    const module: SchemaModule = {
      id: manifest.filePath,
      name: manifest.metadata.name,
      exportedKinds: names(manifest.exports?.kinds),
      exportedResources: names(manifest.exports?.resources),
      // Read on first use, so a module importing its importer terminates.
      get imports() {
        return (imports ??= importsOf());
      },
      declaration: (name) => {
        const read = declarations.get(name);
        if (read) return read;
        const resource = manifest.resources.find((r) => r.name === name);
        if (!resource) return undefined;
        const { schema } = resource.fields;
        const declaration = {
          ...resource.fields,
          kind: resource.kind,
          metadata: { name, ...(resource.module ? { module: resource.module } : {}) },
          ...(schema && typeof schema === "object"
            ? { schema: canonicalizeSchemaRefs(workspace, manifest, schema as Record<string, unknown>) }
            : {}),
        } as ResourceManifest;
        declarations.set(name, declaration);
        return declaration;
      },
    };
    const importsOf = () => {
      const out = new Map<string, SchemaModule>();
      for (const imp of manifest.imports) {
        const target = imp.resolvedPath ? workspace.modules.get(imp.resolvedPath) : undefined;
        if (target && !target.loadError) out.set(imp.name, this.moduleOf(target));
      }
      return out;
    };
    this.modules.set(manifest.filePath, module);
    return module;
  }
}

/** The names a list holds; undefined for anything that is not a list, which a
 *  manifest being typed may hold. */
function names(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : undefined;
}

const schemasOf = new WeakMap<Workspace, WorkspaceSchemas>();

/** The workspace's schemas, linked once per workspace state. */
export function workspaceSchemas(workspace: Workspace): WorkspaceSchemas {
  let schemas = schemasOf.get(workspace);
  if (!schemas) schemasOf.set(workspace, (schemas = new WorkspaceSchemas(workspace)));
  return schemas;
}
