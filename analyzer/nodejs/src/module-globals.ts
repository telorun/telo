import type { ResourceManifest } from "@telorun/sdk";
import { moduleInputBlock } from "./text-parameter.js";

/**
 * Module globals: the declaring module's config contract carried on a forwarded
 * manifest.
 * `flatten-for-analyzer.ts` re-exports every name here.
 */

/** The declaring module's config contract, carried on a forwarded manifest so
 *  the consumer's analysis can type its CEL globals in the right scope. Only the
 *  namespaces whose typing is scope-dependent: `resources` is deliberately
 *  absent, see {@link readModuleGlobals}. */
export interface ModuleGlobals {
  variables?: Record<string, unknown>;
  secrets?: Record<string, unknown>;
  ports?: Record<string, unknown>;
  /** The declaring module's own `metadata` — what `module.<field>` reads. Its
   *  values, not a schema, because the fields are literals in the manifest and
   *  the module a resource belongs to is fixed at analysis time. */
  module?: Record<string, unknown>;
}

/** Read the schema-map blocks off a module doc, or `undefined` when it declares
 *  none (the globals then stay permissive, exactly as an absent doc does).
 *
 *  `resources` is NOT carried. The flat list holds only this module's EXPORTED
 *  instances, so a name list built from it would omit every internal one — and a
 *  `with:`-scoped resource is declared inline rather than as a doc, so it would
 *  be missing too. Both would read as "no such resource" in a consumer's pass:
 *  a false positive worse than the unchecked read it replaced. The consumer
 *  leaves a forwarded manifest's `resources` node open and the library's own
 *  analysis, which sees every name, does that check. */
export function readModuleGlobals(libDoc: ResourceManifest | undefined): ModuleGlobals | undefined {
  const doc = libDoc as Record<string, any> | undefined;
  if (!doc) return undefined;
  const globals: ModuleGlobals = {};
  for (const key of ["variables", "secrets", "ports"] as const) {
    // A library's text parameter reads as the record its importer hands over.
    const block = key === "ports" ? doc[key] : moduleInputBlock(doc, key);
    if (block && typeof block === "object" && !Array.isArray(block)) globals[key] = block as Record<string, unknown>;
  }
  // `module` is the declaring module's own identity, so it travels with a
  // forwarded manifest for the same reason the config blocks do: a library's
  // `module.version` is the LIBRARY's, and typing it from the consumer's entry
  // doc would report the app's version to the library that asked.
  const metadata = doc.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    globals.module = metadata as Record<string, unknown>;
  }
  return Object.keys(globals).length > 0 ? globals : undefined;
}
