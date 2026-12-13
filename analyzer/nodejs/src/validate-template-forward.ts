import { joinConcretePath } from "@telorun/sdk";
import { concretePathOf } from "@telorun/sdk";
import { kindScopeOf, printWrittenKind } from "./kind-spelling.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { moduleScopedDefResolver, type AliasResolver } from "./alias-resolver.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { effectiveAuthorSchema } from "./extends-resolution.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { readRefSlot } from "./ref-slot.js";
import { gatherPropertySchemas, resolveLocalRef } from "./schema-walk.js";
import { formatPath, type TemplateForward } from "./template-forward.js";

/**
 * A FORWARDED FIELD MUST BE DECLARED ASSIGNABLE TO WHERE IT GOES.
 *
 * A body entry holding `!cel "self.<path>"` hands the instance's value to the
 * entry verbatim, where it is checked as the entry kind's own field. So the
 * schema a templated kind declares for that path is a promise to its consumers
 * about what the entry will accept — and one that has drifted from the entry
 * admits values the entry refuses: the consumer's `telo check` reports them at
 * its own line, pointing at a constraint the kind's schema never mentioned.
 *
 * Reported at the declaring kind, in its own module's analysis, through the
 * comparison every other contract check uses, so only a DEFINITE mismatch is
 * reported — a type conflict, a field the entry requires that the declaration
 * does not have. Both sides are read the way a resource of their kind is
 * validated: local `$ref`s against their own schema, a static
 * `x-telo-schema-from` against the kind that declares it; a named shape is
 * left a reference, which the comparison judges.
 *
 * Read per forward by the `templateForwards` relation reader. Browser-safe.
 */
export interface TemplateForwardComparison {
  /** The schema the definition declares for the forwarded path. */
  readonly declared: Record<string, any>;
  /** The entry field's schema. */
  readonly target: Record<string, any>;
  /** Where a mismatch is reported in the definition. */
  readonly path: string;
  /** The finding's text, its comparison's issues given. */
  message(issues: readonly string[]): string;
}

/** The definition fields the comparison reads beside its body entry. */
export const TEMPLATE_FORWARD_DEFINITION_FIELDS = ["schema", "extends", "base"] as const;

/**
 * What `forward`, written in the body entry `entry` at `index` of the
 * definition `definition` (its identity and {@link TEMPLATE_FORWARD_DEFINITION_FIELDS}),
 * is held to — undefined where the entry's kind or either side does not
 * resolve.
 */
export function templateForwardComparison(
  definition: Record<string, any>,
  entry: ResourceManifest,
  index: number,
  forward: TemplateForward,
  registry: DefinitionLookup,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: ReadonlySet<string>,
): TemplateForwardComparison | undefined {
  const scopes = { aliasesByModule, rootModules };
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(registry, aliases, scopes);
  if (typeof entry.kind !== "string") return undefined;
  const canonical = moduleAliasScope(definition.metadata, aliases, aliasesByModule)?.resolveKind(entry.kind);
  const entryDefinition = registry.resolve(entry.kind) ?? (canonical ? registry.resolve(canonical) : undefined);
  if (!entryDefinition) return undefined;
  const entrySchema = registry.effectiveSchemaOf(entryDefinition) as Record<string, any> | undefined;
  if (!entrySchema) return undefined;
  const authorSchema = effectiveAuthorSchema(definition as unknown as ResourceDefinition, resolveDef);
  const ownScope = moduleAliasScope(definition.metadata, aliases, aliasesByModule);
  const entryScope = moduleAliasScope(entryDefinition.metadata, aliases, aliasesByModule);
  const declared = schemaAt(authorSchema, forward.self, registry, ownScope);
  const target = schemaAt(entrySchema, forward.at, registry, entryScope);
  if (!declared || !target) return undefined;
  const name = (definition.metadata as { name?: string }).name;
  const entryName = entry.metadata?.name;
  const prefix = `resources[${index}]`;
  const selfPath = forward.self.join(".");
  const at = formatPath(forward.at);
  return {
    declared,
    target,
    path: declaredIn(definition.schema as Record<string, any> | undefined, forward.self)
      ? concretePathOf(["schema", ...forward.self.flatMap((key) => ["properties", key])])
      : joinConcretePath(prefix, at),
    message: (issues) =>
      `Telo.Definition/${name}: '${selfPath}' is forwarded by '!cel "self.${selfPath}"' ` +
      `into the ${printWrittenKind(entry.kind, kindScopeOf(definition))} entry '${typeof entryName === "string" ? entryName : prefix}' ` +
      `at '${at}', but the schema declared for it here is not assignable to that field's: ` +
      `${issues.join("; ")}. A consumer's value is checked against the entry's field, so a ` +
      `declaration disagreeing with it describes values the entry refuses: align it with ` +
      `the entry's field.`,
  };
}

/** Whether the definition's OWN `schema:` writes this property chain — where a
 *  report can point. An inherited one has no line in this document. */
function declaredIn(schema: Record<string, any> | undefined, path: readonly (string | number)[]): boolean {
  let node: unknown = schema;
  for (const key of path) {
    const properties = (node as { properties?: Record<string, unknown> } | undefined)?.properties;
    if (!properties || typeof properties !== "object" || !(key in properties)) return false;
    node = properties[key as string];
  }
  return true;
}

/** The schema a value at `path` is validated against, with every local `$ref`
 *  and static `x-telo-schema-from` on the way and below it read through. */
function schemaAt(
  root: Record<string, any>,
  path: readonly (string | number)[],
  registry: DefinitionLookup,
  scope: AliasResolver,
): Record<string, any> | undefined {
  let node: Record<string, any> | undefined = root;
  let nodeRoot: Record<string, any> | undefined = root;
  for (const segment of path) {
    const read = readThrough(node, nodeRoot, registry, scope);
    node = read.node;
    nodeRoot = read.root;
    if (!node) return undefined;
    // Past a reference slot the path continues in the kind the slot names.
    const referenced = referencedKindSchema(node, registry);
    if (referenced) {
      node = referenced;
      nodeRoot = referenced;
    }
    if (typeof segment === "number") {
      const items: unknown = node.items;
      const item = Array.isArray(items) ? items[segment] : items;
      node = item && typeof item === "object" ? (item as Record<string, any>) : undefined;
    } else {
      node = gatherPropertySchemas(node, nodeRoot ?? {}).find(([key]) => key === segment)?.[1];
    }
    if (!node) return undefined;
  }
  return materialize(node, nodeRoot, registry, scope, new Set());
}

/** The schema of the one kind a reference slot names. */
function referencedKindSchema(
  node: Record<string, any>,
  registry: DefinitionLookup,
): Record<string, any> | undefined {
  const slot = readRefSlot(node);
  if (!slot || slot.kinds.length !== 1) return undefined;
  return registry.effectiveSchemaOf(registry.resolve(slot.kinds[0]!)) as Record<string, any> | undefined;
}

/**
 * One node read through what it points at. A static `x-telo-schema-from` is
 * replaced by the schema it derives (its siblings kept), whose own local `$ref`s
 * belong to the kind it was read off — so below it no local reference is
 * followed, and one left in place says nothing to the comparison.
 */
function readThrough(
  node: Record<string, any> | undefined,
  root: Record<string, any> | undefined,
  registry: DefinitionLookup,
  scope: AliasResolver,
): { node: Record<string, any> | undefined; root: Record<string, any> | undefined } {
  let current = node;
  let currentRoot = root;
  for (let hop = 0; current && hop < 16; hop++) {
    const ref = current.$ref;
    if (typeof ref === "string") {
      const resolved = resolveLocalRef(current, currentRoot ?? {});
      if (resolved === current) break;
      current = resolved;
      continue;
    }
    const schemaFrom = current["x-telo-schema-from"];
    if (typeof schemaFrom === "string") {
      const derived = registry.resolveSchemaFromNode(schemaFrom, scope);
      if (!derived) break;
      const siblings: Record<string, any> = { ...current };
      delete siblings["x-telo-schema-from"];
      current = { ...derived, ...siblings };
      currentRoot = undefined;
      continue;
    }
    break;
  }
  return { node: current, root: currentRoot };
}

function materialize(
  node: Record<string, any>,
  root: Record<string, any> | undefined,
  registry: DefinitionLookup,
  scope: AliasResolver,
  seen: ReadonlySet<string>,
): Record<string, any> {
  const marker =
    typeof node.$ref === "string"
      ? `ref:${node.$ref}`
      : typeof node["x-telo-schema-from"] === "string"
        ? `from:${node["x-telo-schema-from"]}`
        : undefined;
  if (marker && seen.has(marker)) return node;
  const read = readThrough(node, root, registry, scope);
  const current = read.node ?? node;
  const inner = marker ? new Set([...seen, marker]) : seen;
  const recurse = (child: unknown): unknown =>
    child && typeof child === "object" && !Array.isArray(child)
      ? materialize(child as Record<string, any>, read.root, registry, scope, inner)
      : child;

  const out: Record<string, any> = { ...current };
  if (current.properties && typeof current.properties === "object") {
    out.properties = Object.fromEntries(
      Object.entries(current.properties as Record<string, unknown>).map(([k, v]) => [k, recurse(v)]),
    );
  }
  if (Array.isArray(current.items)) out.items = current.items.map(recurse);
  else if (current.items) out.items = recurse(current.items);
  if (current.additionalProperties && typeof current.additionalProperties === "object") {
    out.additionalProperties = recurse(current.additionalProperties);
  }
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    if (Array.isArray(current[key])) out[key] = (current[key] as unknown[]).map(recurse);
  }
  return out;
}
