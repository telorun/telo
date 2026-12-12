/**
 * The identity of a graph node — of a declaration, whichever call graph holds
 * it: a module-scope declaration by its module, instance, kind and name; a
 * scope member by its scope and itself. What a read of a declaration and an
 * edge reaching it are matched by.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { scopeSiteKey, type ScopeSite } from "./scope-address.js";
import { importPathOf } from "./scoped-name-resolver.js";

export const resourceId = (kind: string, name: string): string => `${kind}\0${name}`;

/**
 * The id a manifest's node is keyed by.
 *
 * **A resource name is MODULE-SCOPED**, so `(kind, name)` is unique inside one
 * module and not across a flattened set: two libraries each exporting an
 * router named `routes` are two declarations, and keying both as
 * `http.Api\0routes` silently made them one — the second overwrote the first,
 * taking its edges and its steps with it. The module is part of the identity
 * wherever the loader stamped one; a manifest with no stamp keeps the bare form,
 * so nothing that never crossed a module boundary moves.
 */
export function nodeIdFor(manifest: ResourceManifest): string {
  const kind = manifest.kind as string;
  const name = manifest.metadata?.name as string;
  const module = (manifest.metadata as { module?: string } | undefined)?.module;
  // One instance of a module imported several times is one copy among them.
  const instance = importPathOf(manifest);
  const scoped = instance ? `${module}/${instance.join("/")}` : module;
  return scoped ? `${scoped}\0${resourceId(kind, name)}` : resourceId(kind, name);
}


/** The id of a scope member over every configuration and in every graph: its
 *  scope and itself. */
export function scopedMemberId(site: ScopeSite, kind: string, name: string): string {
  return `scoped\0${scopeSiteKey(site)}\0${kind}\0${name}`;
}
