/**
 * The record of one attempt of a retry loop: whether anything dispatched under
 * it may have taken effect, so that the loop must not attempt again. Normative:
 * `kernel/specs/invocation-contract.md` §4.10.
 *
 * It is kept beside the failure rather than read off it because the failure that
 * reaches a loop need not be the call's: a deadline replaces it, and turns an
 * answer that came late into a failure too.
 *
 * A loop opens one per attempt with {@link openAttempt}, dispatches with its
 * `context`, and re-attempts only while `repeatable` — asked last, after the
 * failures the policy never repeats ({@link isRetryable}) and the budget. The
 * kernel enters each call of a kind marking codes `retryable: true`, and takes
 * the entry back once the call proves that nothing took effect, or once a guard
 * around it completed: a repeat then replays what the guard recorded.
 */
import { deriveContext, type InvokeContext, UNCANCELLABLE_CONTEXT } from "./cancellation.js";

/** A call that may have taken effect, as a message names it. */
export interface AttemptedCall {
  readonly kind: string;
  readonly name: string;
  /** The code it failed with; none for one that returned or has not ended. */
  readonly code?: string;
}

/** What the kernel writes into. Carried by {@link InvokeContext.attempt}. */
export interface AttemptRecord {
  /**
   * A call begins that may take effect. The answer settles it, once: `true`
   * takes the entry back, `false` leaves it with the code the call failed with.
   * One never settled is still running, and counts.
   */
  enter(call: { readonly kind: string; readonly name: string }): (provenUnchanged: boolean, code?: string) => void;
  /** A guard's body begins: what it dispatches is entered here as ever, and can
   *  be taken back as one. The kernel's alone. */
  guard(): GuardedAttempt;
}

/** What a guard's body dispatches under. */
export interface GuardedAttempt {
  readonly record: AttemptRecord;
  /** The guard completed: every call entered in {@link record} is taken back,
   *  here and in every enclosing attempt, however it ended or whether it has, and
   *  one entered later is not kept. */
  clear(): void;
}

/** One attempt, as its loop holds it. */
export interface OpenAttempt {
  /** What the attempt is dispatched with. */
  readonly context: InvokeContext;
  /** False once something dispatched under it may have taken effect. */
  readonly repeatable: boolean;
  /** The first such call. */
  readonly blockedBy?: AttemptedCall;
}

interface Entry {
  call: AttemptedCall;
}

/** The calls entered in one attempt, or beneath one guard of it, in the order
 *  they began. */
interface Scope {
  readonly entries: Set<Entry>;
  cleared: boolean;
}

const openScope = (): Scope => ({ entries: new Set(), cleared: false });

/** The record writing into `scopes` — an attempt's, then each guard's inside it,
 *  outermost first — and into the attempt around it. */
function recordOf(scopes: readonly Scope[], enclosing: AttemptRecord | undefined): AttemptRecord {
  return {
    enter({ kind, name }) {
      if (scopes.some((scope) => scope.cleared)) return () => {};
      const entry: Entry = { call: { kind, name } };
      for (const { entries } of scopes) entries.add(entry);
      const settleEnclosing = enclosing?.enter({ kind, name });
      let settled = false;
      return (provenUnchanged, code) => {
        if (settled) return;
        settled = true;
        if (provenUnchanged) for (const { entries } of scopes) entries.delete(entry);
        else if (code !== undefined) entry.call = { kind, name, code };
        settleEnclosing?.(provenUnchanged, code);
      };
    },
    guard() {
      const within = openScope();
      const around = enclosing?.guard();
      return {
        record: recordOf([...scopes, within], around?.record),
        clear() {
          within.cleared = true;
          for (const entry of within.entries) for (const { entries } of scopes) entries.delete(entry);
          around?.clear();
        },
      };
    },
  };
}

/**
 * Open the record of one attempt, whose context derives from `base` — the
 * uncancellable context without one, as a deadline's does. An attempt inside
 * another's is entered in both, so what blocks it blocks every enclosing one.
 */
export function openAttempt(base: InvokeContext = UNCANCELLABLE_CONTEXT): OpenAttempt {
  const scope = openScope();
  return {
    context: deriveContext(base, { attempt: recordOf([scope], base.attempt) }),
    get repeatable() {
      return scope.entries.size === 0;
    },
    get blockedBy() {
      const [first] = scope.entries;
      return first?.call;
    },
  };
}
