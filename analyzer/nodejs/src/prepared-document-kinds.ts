/**
 * The kinds a stored document may declare inline — what `readPreparedDocument`
 * and the judgement after it admit, asked of the kinds alone: at every slot of
 * the document's kind that only reads what it holds, each kind satisfying the
 * slot, and the same of each of those, at any depth.
 *
 * Browser-safe: no Node built-ins.
 */
import { isCelRecord, type ResourceDefinition } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import { kindStandsInForCallable } from "./callable-slot.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { isInstantiableDefinition } from "./instantiable-kind.js";
import { onlyReadsTarget } from "./ref-slot.js";
import { refSlotOfEntry } from "./reference-reach.js";

/** Where a stored document's kinds are read. */
export interface PreparedKindScope {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  /** Whether a document may name the canonical kind. */
  readonly nameable: (canonical: string) => boolean;
}

/** The canonical kinds a stored document of canonical `kind` may declare
 *  inline, at any depth, each once; `kind` itself only where one may hold it. */
export function preparedInlineKinds(kind: string, scope: PreparedKindScope): string[] {
  const held = new Set<string>();
  const pending = [kind];
  for (let holder = pending.pop(); holder !== undefined; holder = pending.pop()) {
    for (const { entries } of scope.defs.declaredReachOf({ kind: holder }, scope.aliases, scope.aliasesByModule)?.references ?? []) {
      const slots = entries.map(refSlotOfEntry);
      if (!onlyReadsTarget(slots)) continue;
      for (const definition of kindsSatisfying(slots.flatMap(({ kinds }) => kinds), scope.defs)) {
        const candidate = `${definition.metadata.module}.${definition.metadata.name}`;
        if (held.has(candidate) || !isInstantiableDefinition(definition) || !scope.nameable(candidate)) continue;
        held.add(candidate);
        pending.push(candidate);
      }
    }
  }
  return [...held];
}

/** Every definition a slot of `refs` accepts: along `extends`, and a function
 *  whose signature stands in for a callable abstract. */
function kindsSatisfying(refs: readonly string[], defs: DefinitionRegistry): ResourceDefinition[] {
  const extending = refs.flatMap((ref) => defs.assignableKinds(defs.resolveRef(ref) ?? ref));
  const standingIn = defs
    .kinds()
    .map((kind) => defs.resolve(kind)!)
    .filter((definition) => kindStandsInForCallable(definition, refs, defs));
  return [...extending, ...standingIn];
}

/**
 * `value` with every tagged value in it, compiled or not, as the plain JSON
 * `{ __tagged, engine, source }` it was written as: a kind of a load that
 * compiles its documents holds, in its rules, what evaluates them.
 */
export function withTagsAsWritten<T>(value: T): T;
export function withTagsAsWritten(value: unknown): unknown {
  if (isTaggedSentinel(value)) return { __tagged: true, engine: value.engine, source: value.source };
  if (Array.isArray(value)) return value.map((item) => withTagsAsWritten(item));
  if (!isCelRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, withTagsAsWritten(member)]));
}
