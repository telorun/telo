import { isRefSlot, withRefSlotKinds } from "@telorun/analyzer";
import type { ParsedManifest, Workspace } from "../model";

/** `extends: <Alias>.<Kind>` → the module that owns the target and the kind
 *  name, resolved in the DECLARING module's own alias table (`Self` being that
 *  module). Undefined when the prefix resolves to nothing — a `Telo.*` built-in
 *  owns no module, and neither does an import the workspace could not load. */
export function resolveExtendsTarget(
  workspace: Workspace,
  declaring: ParsedManifest,
  extendsField: unknown,
): { module: ParsedManifest; kindName: string } | undefined {
  if (typeof extendsField !== "string") return undefined;
  const dot = extendsField.indexOf(".");
  if (dot === -1) return undefined;
  const alias = extendsField.slice(0, dot);
  const kindName = extendsField.slice(dot + 1);

  if (alias === "Self") return { module: declaring, kindName };

  const target = declaring.imports.find((i) => i.name === alias)?.resolvedPath;
  const targetModule = target ? workspace.modules.get(target) : undefined;
  return targetModule ? { module: targetModule, kindName } : undefined;
}

/**
 * Rewrites the `x-telo-ref` constraints inside a kind's schema from the DECLARING
 * module's alias scope into the canonical `<module>.<Kind>` form.
 *
 * An alias is private to the manifest that wrote it, so a constraint like
 * `Self.Connection` on `Postgres.Schema` means nothing to a consumer: `Self` is
 * postgres, not the app reading it. Carried through raw, every such slot in every
 * imported kind resolved to nothing — the picker offered no candidates, reported
 * "No resolved resources match Self.Connection" naming a scope the reader does
 * not have, and could not offer to create one either, because the kinds that
 * satisfy an unresolvable constraint are unknowable. The kernel and the analyzer
 * canonicalize at registration for exactly this reason; the editor's kind
 * projection took the schema straight off the parsed manifest and skipped it.
 *
 * The same alias rule `resolveExtendsTarget` already applies, which is why both
 * go through it: `Self` is the declaring module, anything else is one of its
 * imports. A prefix that resolves to nothing is LEFT ALONE — a `Telo.*` built-in
 * is already canonical, and an unresolvable alias should keep reporting the text
 * its author wrote rather than a guess.
 *
 * Structurally shared: a schema with no alias-scoped constraint is returned as
 * it came in, and only the nodes that change are rebuilt. This runs for every
 * kind of every module on every render, and the overwhelming majority of schema
 * nodes are not ref slots.
 */
export function canonicalizeSchemaRefs(
  workspace: Workspace,
  declaring: ParsedManifest,
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const canonical = (kind: string): string | undefined => {
    const target = resolveExtendsTarget(workspace, declaring, kind);
    if (!target) return undefined;
    const next = `${target.module.metadata.name}.${target.kindName}`;
    return next === kind ? undefined : next;
  };
  return rewriteRefs(schema, canonical) as Record<string, unknown>;
}

function rewriteRefs(node: unknown, map: (kind: string) => string | undefined): unknown {
  if (Array.isArray(node)) {
    let changed = false;
    const next = node.map((item) => {
      const rewritten = rewriteRefs(item, map);
      if (rewritten !== item) changed = true;
      return rewritten;
    });
    return changed ? next : node;
  }
  if (!node || typeof node !== "object") return node;

  const record = node as Record<string, unknown>;
  let next: Record<string, unknown> | null = null;
  if (isRefSlot(record)) {
    // A copy, never the parsed manifest every other consumer shares; through the
    // accessor because the annotation's shapes are its to know, not this walk's.
    const mapped = withRefSlotKinds(record, map);
    if (mapped !== record) next = mapped;
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === "x-telo-ref") continue;
    const rewritten = rewriteRefs(value, map);
    if (rewritten === value) continue;
    next = next ?? { ...record };
    next[key] = rewritten;
  }
  return next ?? node;
}
