import { resolveSchemaReference, schemaReferenceLabel } from "@telorun/analyzer";
import { createContext, useContext } from "react";
import type { ModuleSchemas } from "../../model";
import { besideReference } from "../../schema-utils";
import type { JsonSchemaProperty } from "./types";

/**
 * What a field's schema is read in. A recursive shape reaches itself by
 * reference, so a reference can only be followed one node at a time, as each
 * field renders.
 */
export interface SchemaScope {
  /** The document a `#/…` reference resolves against. Absent outside a form:
   *  nothing is resolved there. */
  root?: Record<string, unknown>;
  /** The module's schemas, for a field typed by what a sibling names. */
  schemas?: ModuleSchemas;
  /** The resource's own fields, and the object holding the field: where the
   *  sibling a field is typed by is read. */
  resource?: Record<string, unknown>;
  holder?: Record<string, unknown>;
}

export const SchemaScopeContext = createContext<SchemaScope>({});

export function useSchemaScope(): SchemaScope {
  return useContext(SchemaScopeContext);
}

/** Why a field's shape is not known. */
export type ShapeProblem =
  | { readonly state: "unloaded"; readonly source: string }
  /** The sibling whose target decides the shape holds nothing yet. */
  | { readonly state: "unset"; readonly source: string; readonly field: string };

export interface ResolvedField {
  readonly prop: JsonSchemaProperty;
  /** The document `prop`'s own references resolve against. */
  readonly root: Record<string, unknown> | undefined;
  readonly problem?: ShapeProblem;
}

/** Where a field's shape is taken from, as its schema's author wrote it. */
const SCHEMA_FROM = "x-telo-schema-from";

/**
 * A field's schema with every reference it IS followed — a pointer into the
 * document, and the schema a sibling's target declares — and whatever the field
 * declares beside each (a title, a description, an eval mode) laid over. What
 * cannot be followed is the field's problem to show, never a guess at its type.
 */
export function resolveField(written: JsonSchemaProperty, scope: SchemaScope): ResolvedField {
  let prop = written;
  let root = scope.root;
  let followed = new Set<string>();
  const derivedFrom = new Set<string>();
  for (;;) {
    if (typeof prop.$ref === "string") {
      const target = followed.has(prop.$ref) ? undefined : resolveSchemaReference(prop.$ref, root, undefined);
      if (!target) {
        return { prop, root, problem: { state: "unloaded", source: schemaReferenceLabel(prop.$ref) } };
      }
      followed.add(prop.$ref);
      prop = besideReference(prop, target.node as JsonSchemaProperty);
      continue;
    }
    const source = prop[SCHEMA_FROM];
    if (typeof source !== "string") return { prop, root };
    const derived = derivedFrom.has(source)
      ? undefined
      : scope.schemas?.schemaFrom(source, { holder: scope.holder, resource: scope.resource });
    derivedFrom.add(source);
    if (derived?.state !== "found") {
      const problem: ShapeProblem =
        derived?.state === "unset"
          ? { state: "unset", source, field: derived.field }
          : { state: "unloaded", source };
      return { prop, root, problem };
    }
    const { [SCHEMA_FROM]: _derived, ...beside } = prop;
    prop = { ...beside, $ref: derived.ref };
    root = derived.document;
    followed = new Set();
  }
}
