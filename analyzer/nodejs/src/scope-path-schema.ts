/**
 * What a SCOPE PATH (`sample/labels`) names at a place of a declaration: the
 * binding the innermost `x-telo-context` region covering the place declares,
 * typed as a CEL site there types it (`resolveContextAnnotations`), and its
 * members read through that type (`type-path.ts`). The one reader of a scope
 * path, read by `x-telo-text-values-from`'s site judgement.
 *
 * Undefined where the type is not known: no region declares the binding, a
 * member names nothing, or the binding types open.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { contextChainAt } from "./eval-paths.js";
import { schemaAtTypePath } from "./type-path.js";
import {
  extractContextsFromSchema,
  getContextHolder,
  getContextHolderPath,
  getManifestItem,
  resolveContextAnnotations,
} from "./validate-cel-context.js";
import type { ValueSchemaHost } from "./value-schema-slot.js";

type Schema = Record<string, any>;

/** What reading a scope path needs beside the declaration. */
export interface ScopePathHost {
  /** The definition `manifest`'s kind names, in its own module's scope. */
  readonly definitionOf: (manifest: ResourceManifest) => ResourceDefinition | undefined;
  readonly defs: DefinitionRegistry;
  readonly aliases?: AliasResolver;
  readonly aliasesByModule?: ReadonlyMap<string, AliasResolver>;
  /** The declarations a reference the binding's typing follows is read from. */
  readonly declarations: DeclarationRequests;
  readonly referenceHost?: ValueSchemaHost;
}

const isSchema = (value: unknown): value is Schema =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a node says nothing of its type: no keyword beside an open map. */
function typesOpen(node: Schema): boolean {
  const typing = Object.keys(node).filter((key) => !["additionalProperties", "description", "title"].includes(key));
  if (typing.length === 0) return true;
  return node.type === "object" && node.additionalProperties === true && Object.keys(node.properties ?? {}).length === 0;
}

/** The schema `segments` name in the scope in force at `path` of `manifest`. */
export function scopePathSchema(
  manifest: ResourceManifest,
  path: string,
  segments: readonly string[],
  host: ScopePathHost,
): Schema | undefined {
  const [binding, ...members] = segments;
  if (binding === undefined) return undefined;
  const definition = host.definitionOf(manifest);
  const kindSchema = definition ? (host.defs.effectiveSchemaOf(definition) as Schema | undefined) : undefined;
  if (!kindSchema) return undefined;
  const shapes = host.defs.shapeLookup;
  const regions = contextChainAt(extractContextsFromSchema(kindSchema, shapes), path);
  const region = [...regions].reverse().find((each) => isSchema(each.schema.properties?.[binding]));
  if (!region) return undefined;
  const root = manifest as unknown as Schema;
  const node = region.schema.properties[binding] as Schema;
  const holderPath = getContextHolderPath(path, region.scope);
  const typed = resolveContextAnnotations(node, getManifestItem(path, region.scope, root), {
    manifestRoot: root,
    contextHolder: getContextHolder(path, region.scope, root),
    contextHolderAt: { root, path: holderPath ?? "" },
    defs: host.defs,
    ...(host.aliases ? { aliases: host.aliases } : {}),
    ...(host.aliasesByModule ? { aliasesByModule: host.aliasesByModule } : {}),
    declarations: host.declarations,
    shapes,
    sitePath: path,
    ...(host.referenceHost ? { referenceHost: host.referenceHost } : {}),
  });
  if (!isSchema(typed) || typesOpen(typed)) return undefined;
  const reached = members.length > 0 ? schemaAtTypePath(typed, members, shapes) : typed;
  return reached && !typesOpen(reached) ? reached : undefined;
}
