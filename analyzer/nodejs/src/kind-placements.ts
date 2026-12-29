import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { ModuleScopes } from "./alias-resolver.js";
import type { DefResolver } from "./extends-resolution.js";
import { mappingDefinitionOf, withDrawnBody, type MappingBodyScope } from "./mapping-body.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import { templateBodies, type TemplateBody } from "./template-body.js";

/**
 * Where the kinds of a set place a declaration of a module: every slot of a
 * template body's entries, and of what a `base:` mapping builds, holding a
 * reference to it. A kind places what it names whether or not the set holds a
 * resource of the kind.
 *
 * Browser-safe.
 */
export interface KindPlacement {
  /** The kind's document with what it writes inline drawn out, its mapping an entry. */
  readonly definition: ResourceManifest;
  /** The entry holding the slot. */
  readonly body: TemplateBody;
  /** The slot, within the entry. */
  readonly path: string;
  /** The reference as written: a reader resolves it in the entry's scope. */
  readonly reference: unknown;
}

const referenceName = (value: unknown): string | undefined =>
  refSentinelTarget(value)?.name ?? (isResolvedReference(value) ? value.name : undefined);

const namesOf = new WeakMap<object, ReadonlySet<string>>();

/** The names the references of `document`'s body and mapping write. */
function writtenNames(document: ResourceManifest): ReadonlySet<string> {
  let names = namesOf.get(document);
  if (!names) {
    const found = new Set<string>();
    const visit = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      const name = referenceName(value);
      if (name !== undefined) found.add(name);
      else for (const each of Object.values(value)) visit(each);
    };
    const { resources, base } = document as { resources?: unknown; base?: unknown };
    visit(resources);
    visit(base);
    namesOf.set(document, (names = found));
  }
  return names;
}

/** Every slot the kinds of `documents` hold a reference written `name` at. */
export function kindPlacementsOf(
  name: string,
  documents: readonly ResourceManifest[],
  resolveDef: DefResolver,
  scope: MappingBodyScope,
  scopes: ModuleScopes,
): KindPlacement[] {
  const out: KindPlacement[] = [];
  for (const document of documents) {
    if (document.kind !== "Telo.Definition" || !writtenNames(document).has(name)) continue;
    const drawn = withDrawnBody(document as unknown as ResourceDefinition, scope);
    const mapped = (drawn as { base?: unknown }).base != null && !Array.isArray((drawn as { resources?: unknown }).resources);
    const definition = (mapped ? mappingDefinitionOf(drawn, resolveDef, scope) : drawn) as unknown as ResourceManifest;
    const module = (definition.metadata as { module?: string } | undefined)?.module;
    for (const body of templateBodies(definition, scope.defs, scope.aliases, scopes)) {
      const view = { ...body.manifest, metadata: { ...(body.manifest.metadata ?? {}), module } } as ResourceManifest;
      for (const site of scope.defs.referenceSites(view, scope.aliases, scope.aliasesByModule, body.manifest)) {
        if (site.refs.length > 0 && referenceName(site.data) === name) out.push({ definition, body, path: site.path, reference: site.data });
      }
    }
  }
  return out;
}
