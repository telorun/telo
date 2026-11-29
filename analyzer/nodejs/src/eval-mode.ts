/**
 * The eval modes `x-telo-eval` gives a field: evaluated at load, evaluated per
 * invocation, named for the resource's consumer and never evaluated
 * (`accessor`), or evaluated by whoever consumes the resource's output
 * (`delegated`).
 *
 * Browser-safe: no Node built-ins.
 */
export type CelEvalMode = "compile" | "runtime" | "accessor" | "delegated";

/** Every eval mode, in the order the vocabulary lists them. */
export const CEL_EVAL_MODES: readonly CelEvalMode[] = ["compile", "runtime", "accessor", "delegated"];
