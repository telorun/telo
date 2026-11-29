import type { Binding } from "./row-binding.js";

/** One rule of an enablement as written: a delegated boolean and the reason shown while it fails. */
export interface EnablementRule {
  condition: Binding;
  message: unknown;
}

/** An enablement as written: one rule, or a non-empty list of them. */
export type EnablementConfig = EnablementRule | EnablementRule[];

/** The rules of an enablement in the order written, always a list: what a renderer is sent. */
export function enablementRules(enabled: EnablementConfig): EnablementRule[] {
  return Array.isArray(enabled) ? enabled.map(({ condition, message }) => ({ condition, message })) : [{ condition: enabled.condition, message: enabled.message }];
}
