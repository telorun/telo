/**
 * **`x-telo-schema-from` slots resolved to the schema each derives**, and the
 * refusals of those that name nothing — one of the site shapes `derived-slots.ts`
 * enumerates, kept apart because resolving an anchor is where its diagnostics
 * are worded. Browser-safe.
 */
import { listRequests } from "./declaration-requests.js";
import type { ResourceManifest } from "@telorun/sdk";
import type { DerivedSlotContext } from "./derived-slots.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { navigateJsonPointer } from "./schema-compat.js";
import { resolveTypeFieldToSchema } from "./validate-cel-context.js";
import { readingFor, recordRead } from "./read-ledger.js";
import { isResolvedReference } from "./resolved-reference.js";
import { schemaAtPointer } from "./schema-at-pointer.js";
import { printedKindOf, quoteKind, quoteKindFor } from "./kind-spelling.js";

/** An `x-telo-schema-from` slot resolved to the schema it derives. */
export interface SchemaFromSite {
  readonly path: string;
  readonly value: unknown;
  readonly schema: Record<string, any>;
  /** Names where the schema came from, for a message. */
  readonly source: string;
  /** `anchored` / `kind` report issues inside the value; `instance` at the slot. */
  readonly form: "anchored" | "instance" | "kind";
}

/** An `x-telo-schema-from` slot that could not be resolved. */
export interface SchemaFromFailure {
  readonly code: "INVALID_SCHEMA_FROM" | "SCHEMA_FROM_MISSING_PATH";
  readonly message: string;
  readonly path: string;
}

/** One concrete `x-telo-schema-from` site of a resource, as the reach found it. */
export interface SchemaFromSlotSite {
  /** The declared pattern, for a message about the slot itself. */
  readonly fieldPath: string;
  /** The concrete path and the value written there. */
  readonly path: string;
  readonly value: unknown;
  /** The object holding the value — where a relative anchor's sibling lives. */
  readonly holder?: Record<string, unknown> | unknown[];
}

/** The node `jsonPointer` names in `document`, read where it sits there — one
 *  object per (document, pointer), so every site of it shares one compiled
 *  validator. */
function derivedSchema(document: Record<string, any>, jsonPointer: string): Record<string, any> {
  const keys = jsonPointer
    .split("/")
    .slice(1)
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  return schemaAtPointer(document, keys);
}

/** An `x-telo-schema-from` expression, read: what it is anchored at, and the
 *  JSON Pointer followed from there. */
export interface SchemaFromAnchor {
  /** The kind it names, or the property holding the reference it reads. */
  readonly anchor: string;
  readonly pointer: string;
  /** Whether a property anchor is one of the resource's top-level fields rather
   *  than a sibling of the slot. */
  readonly absolute: boolean;
  /** Whether the anchor is an alias-qualified kind. A property name cannot
   *  contain a dot, so a dot marks one. */
  readonly namesKind: boolean;
}

/** The one parse of the expression; undefined where nothing separates the anchor
 *  from the pointer. */
export function readSchemaFrom(schemaFrom: string): SchemaFromAnchor | undefined {
  const absolute = schemaFrom.startsWith("/");
  const expr = absolute ? schemaFrom.slice(1) : schemaFrom;
  const slash = expr.indexOf("/");
  if (slash === -1) return undefined;
  const anchor = expr.slice(0, slash);
  return { anchor, pointer: `/${expr.slice(slash + 1)}`, absolute, namesKind: !absolute && anchor.includes(".") };
}

/**
 * True when every failure an `x-telo-schema-from` expression can raise is
 * decided by the kind alone — a malformed expression, or an alias-qualified
 * anchor (`Acme.Outcomes/$defs/Returns`) — rather than by what a
 * resource writes at a sibling anchor.
 */
export function schemaFromIsKindDecidable(schemaFrom: string): boolean {
  const anchor = readSchemaFrom(schemaFrom);
  return !anchor || anchor.namesKind;
}

/**
 * One `x-telo-schema-from` site of a resource, resolved.
 *
 * Three anchor forms: an alias-qualified kind path resolved in the scope of the
 * kind that declared the slot; a sibling reference whose TARGET declares the
 * pointed field itself (the instance wins); and a sibling reference whose KIND
 * schema holds it. A relative anchor names a sibling of the slot, an absolute
 * one a top-level field of the resource.
 */
export function schemaFromSites(
  resource: Record<string, any>,
  slot: SchemaFromSlotSite,
  schemaFrom: string,
  ctx: DerivedSlotContext,
): Array<SchemaFromSite | SchemaFromFailure> {
  const found = derivedSites(resource, slot, schemaFrom, ctx);
  readingFor(resource as ResourceManifest, slot.path, () => {
    for (const { target, site } of found) if (isSchemaFromSite(site)) recordRead(target, "schema", site.schema);
  });
  return found.map(({ site }) => site);
}

/** Each site or failure, with the declaration its schema was read through. */
function derivedSites(
  resource: Record<string, any>,
  slot: SchemaFromSlotSite,
  schemaFrom: string,
  ctx: DerivedSlotContext,
): Array<{ readonly target?: ResourceManifest; readonly site: SchemaFromSite | SchemaFromFailure }> {
  const { fieldPath } = slot;
  const out: Array<{ readonly target?: ResourceManifest; readonly site: SchemaFromSite | SchemaFromFailure }> = [];
  let target: Record<string, any> | undefined;
  const push = (site: SchemaFromSite | SchemaFromFailure): void => {
    out.push({ ...(target ? { target: target as ResourceManifest } : {}), site });
  };
  const label = `${printedKindOf(resource)}/${resource.metadata?.name as string}`;
  const anchor = readSchemaFrom(schemaFrom);
  if (!anchor) {
    push({
      code: "INVALID_SCHEMA_FROM",
      message: `${label}: x-telo-schema-from "${schemaFrom}" must contain at least one "/" to separate anchor from JSON Pointer`,
      path: fieldPath,
    });
    return out;
  }
  const { anchor: anchorName, pointer: jsonPointer, absolute: isAbsolute } = anchor;

  if (anchor.namesKind) {
    const resolvedResourceKind = ctx.aliases.resolveKind(resource.kind) ?? resource.kind;
    const resourceDef = ctx.defs.resolve(resource.kind) ?? ctx.defs.resolve(resolvedResourceKind);
    const ownerScope = moduleAliasScope(resourceDef?.metadata, ctx.aliases, ctx.aliasesByModule);
    const targetKind = ownerScope.resolveKind(anchorName);
    if (!targetKind) {
      const aliasName = anchorName.slice(0, anchorName.indexOf("."));
      push({
        code: "SCHEMA_FROM_MISSING_PATH",
        message:
          `${label}: x-telo-schema-from at '${fieldPath}' → cannot resolve alias ` +
          `'${aliasName}' (in '${anchorName}'). Check the import that declares it.`,
        path: fieldPath,
      });
      return out;
    }
    const targetSchema = ctx.defs.effectiveSchemaOf(ctx.defs.resolve(targetKind));
    if (!targetSchema) {
      push({
        code: "SCHEMA_FROM_MISSING_PATH",
        message: `${label}: x-telo-schema-from at '${fieldPath}' → kind ${quoteKindFor(resource, targetKind)} has no schema`,
        path: fieldPath,
      });
      return out;
    }
    const subSchema = navigateJsonPointer(targetSchema, jsonPointer);
    if (subSchema === undefined) {
      push({
        code: "SCHEMA_FROM_MISSING_PATH",
        message: `${label}: x-telo-schema-from at '${fieldPath}' → kind ${quoteKindFor(resource, targetKind)} has no schema path '${jsonPointer}'`,
        path: fieldPath,
      });
      return out;
    }
    if (slot.value == null) return out;
    push({
      path: slot.path,
      value: slot.value,
      schema: derivedSchema(targetSchema as Record<string, any>, jsonPointer),
      source: `${anchorName}${jsonPointer}`,
      form: "anchored",
    });
    return out;
  }

  const { value, path } = slot;
  if (value == null) return out;
  const enclosing = isAbsolute
    ? resource
    : slot.holder && !Array.isArray(slot.holder)
      ? slot.holder
      : undefined;
  const anchorVal = enclosing?.[anchorName];
  if (!anchorVal || typeof anchorVal !== "object") return out;
  const ref = anchorVal as Record<string, unknown>;
  if (typeof ref.kind !== "string") return out;
  // The instance first, then the kind: a kind whose shape is per instance
  // declares it as a field, and reading only the definition types every
  // instance against nothing.
  target = isResolvedReference(ref) ? ctx.resolveTarget(ref as Record<string, any>, path) : undefined;
  const perInstance =
    target === undefined
      ? undefined
      : navigateJsonPointer(target as Record<string, unknown>, jsonPointer);
  if (perInstance !== undefined) {
    const instanceSchema = resolveTypeFieldToSchema(perInstance, ctx.types, target);
    if (instanceSchema) {
      push({
        path,
        value,
        schema: instanceSchema,
        source: `the schema '${ref.name as string}' declares at '${jsonPointer}'`,
        form: "instance",
      });
      return out;
    }
  }

  const refResolvedKind = ctx.aliases.resolveKind(ref.kind) ?? ref.kind;
  const refSchema = ctx.defs.effectiveSchemaOf(ctx.defs.resolve(ref.kind) ?? ctx.defs.resolve(refResolvedKind));
  if (!refSchema) {
    push({
      code: "SCHEMA_FROM_MISSING_PATH",
      message: `${label}: x-telo-schema-from at '${path}' → kind ${quoteKind(refResolvedKind, ctx.aliases, ref.kind)} has no schema`,
      path,
    });
    return out;
  }
  const subSchema = navigateJsonPointer(refSchema, jsonPointer);
  if (subSchema === undefined) {
    push({
      code: "SCHEMA_FROM_MISSING_PATH",
      message: `${label}: x-telo-schema-from at '${path}' → kind ${quoteKind(refResolvedKind, ctx.aliases, ref.kind)} has no schema path '${jsonPointer}'`,
      path,
    });
    return out;
  }
  push({
    path,
    value,
    schema: derivedSchema(refSchema as Record<string, any>, jsonPointer),
    source: `${ref.kind}${jsonPointer}`,
    form: "kind",
  });
  return out;
}

/** True for a resolved schema-from site, false for a failure. */
export function isSchemaFromSite(
  entry: SchemaFromSite | SchemaFromFailure,
): entry is SchemaFromSite {
  return "schema" in entry;
}
