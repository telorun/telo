import { useMemo } from "react";
import type { Outcome } from "./delegated.js";

/**
 * What an outcome comes to, compared by value: the same rows read twice over
 * are one outcome, whichever array holds them. What lasts as long as the rows
 * (the answers drawn over them) is kept while this text is.
 */
export function useOutcomeKey(outcome: Outcome | undefined): string {
  const held = outcome?.kind === "value" ? outcome.value : outcome?.kind === "failure" ? outcome.message : undefined;
  return useMemo(
    () => (outcome === undefined ? "" : outcome.kind === "value" ? `v${JSON.stringify(outcome.value)}` : outcome.kind === "nothing" ? "n" : `f${outcome.message}`),
    [outcome?.kind, held],
  );
}
