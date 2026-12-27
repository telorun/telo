/**
 * `throws.codes.<CODE>.retryable` — the single reader.
 *
 * `true` promises that after this failure nothing took effect, so calling again
 * is safe, and that it may succeed. A retry re-attempts a call of a kind
 * declaring `repeated` (`x-telo-violates-zone`) after such a failure alone. The
 * mark counts on a kind whose chain declares `repeated`, and on any other means
 * nothing: every failure of it is repeated already. An abstract may write it
 * whatever its hazard, since an implementation may declare one.
 *
 * `false` promises that calling again with the same inputs fails the same way,
 * so a retry raises the failure at once. It needs no hazard.
 *
 * Both are read per code along `extends`: a code marked on an ancestor stays
 * marked, whatever `throws:` block replaces the ancestor's, and one marked both
 * ways is refused.
 *
 * Both halves read it: `telo check` reports `THROWS_RETRYABLE_INVALID`, the
 * kernel refuses the definition at registration and reads the effective sets once
 * there (`EffectiveKind.retryableCodes`, `EffectiveKind.unretryableCodes`).
 * Browser-safe.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import { ancestorChain, kindRole, type DefResolver } from "./extends-resolution.js";
import { throwsDeclarerName, type ThrowsBlock } from "./throws-ceiling.js";
import { kindViolations } from "./zone-slot.js";

/** The codes a definition's own `throws:` gives `mark`, in the order it lists them. */
function ownMarks(def: ResourceDefinition, mark: boolean): string[] {
  const codes = (def as unknown as { throws?: ThrowsBlock }).throws?.codes ?? {};
  return Object.entries(codes).flatMap(([code, entry]) => ((entry as { retryable?: unknown } | null)?.retryable === mark ? [code] : []));
}

/** The codes given `mark` along `extends`, nearest first. */
const marksAlong = (def: ResourceDefinition, resolveDef: DefResolver, mark: boolean): string[] => [
  ...new Set([def, ...ancestorChain(def, resolveDef)].flatMap((each) => ownMarks(each, mark))),
];

/** The codes after which an instance of `def` proves that nothing took effect:
 *  every one marked `true` along `extends`, nearest first; none on a chain that
 *  declares no `repeated`. */
export function retryableCodes(def: ResourceDefinition, resolveDef: DefResolver): readonly string[] {
  const marked = marksAlong(def, resolveDef, true);
  return marked.length > 0 && kindViolations(def, resolveDef).repeated !== undefined ? marked : [];
}

/** The codes a repeat of the same call of `def` fails with again: every one
 *  marked `false` along `extends`, nearest first. */
export function unretryableCodes(def: ResourceDefinition, resolveDef: DefResolver): readonly string[] {
  return marksAlong(def, resolveDef, false);
}

/** The codes `def` marks `true` with no `repeated` on its chain; none for an
 *  abstract, or where the chain does not resolve and so says nothing. */
export function misplacedRetryableCodes(def: ResourceDefinition, resolveDef: DefResolver): readonly string[] {
  if (def.kind !== "Telo.Definition") return [];
  const marked = ownMarks(def, true);
  if (marked.length === 0 || kindRole(def, resolveDef) === undefined) return [];
  return kindViolations(def, resolveDef).repeated === undefined ? marked : [];
}

/** A code `def` marks one way and an ancestor the other. */
export interface ConflictingRetryableMark {
  readonly code: string;
  /** What `def` writes. */
  readonly mark: boolean;
  /** `<module>.<Name>` of the nearest ancestor marking it the other way. */
  readonly declarer: string;
}

/** Each code `def` itself marks against an ancestor's mark, in the order it lists them. */
export function conflictingRetryableMarks(def: ResourceDefinition, resolveDef: DefResolver): readonly ConflictingRetryableMark[] {
  const codes = (def as unknown as { throws?: ThrowsBlock }).throws?.codes ?? {};
  const ancestors = ancestorChain(def, resolveDef);
  return Object.entries(codes).flatMap(([code, entry]) => {
    const mark = (entry as { retryable?: unknown } | null)?.retryable;
    if (typeof mark !== "boolean") return [];
    const against = ancestors.find((ancestor) => ownMarks(ancestor, !mark).includes(code));
    return against ? [{ code, mark, declarer: throwsDeclarerName(against) }] : [];
  });
}

/** One reason a definition's marks are refused, at the first code it is about. */
export interface RetryableMarkProblem {
  readonly code: string;
  readonly message: string;
}

/** Everything `THROWS_RETRYABLE_INVALID` says of `def`: the marks no hazard gives
 *  a meaning, then each one an ancestor marks the other way. */
export function retryableMarkProblems(def: ResourceDefinition, resolveDef: DefResolver): readonly RetryableMarkProblem[] {
  const misplaced = misplacedRetryableCodes(def, resolveDef);
  return [
    ...(misplaced.length > 0 ? [{ code: misplaced[0]!, message: misplacedMessage(def, misplaced) }] : []),
    ...conflictingRetryableMarks(def, resolveDef).map((conflict) => ({ code: conflict.code, message: conflictMessage(def, conflict) })),
  ];
}

function misplacedMessage(def: ResourceDefinition, codes: readonly string[]): string {
  return (
    `${def.kind} '${def.metadata?.name}': marks ${codes.map((code) => `'${code}'`).join(", ")} \`retryable: true\`, ` +
    `but neither '${throwsDeclarerName(def)}' nor a kind it extends declares \`x-telo-violates-zone: { repeated: <reason> }\`, ` +
    `so a retry already repeats every failure of it. Declare the hazard where a repeated call may take effect twice, or remove the mark.`
  );
}

function conflictMessage(def: ResourceDefinition, { code, mark, declarer }: ConflictingRetryableMark): string {
  return (
    `${def.kind} '${def.metadata?.name}': marks '${code}' \`retryable: ${mark}\`, but '${declarer}', which it extends, ` +
    `marks it \`retryable: ${!mark}\`. A mark is inherited and cannot be changed: remove this one, or report the failure under another code.`
  );
}
