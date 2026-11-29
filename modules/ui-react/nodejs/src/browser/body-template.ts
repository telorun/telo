import { evaluate, readsRoot, type Binding } from "./delegated.js";
import type { Roots } from "./scope.js";

/** A query's body as the page document carries it: a delegated value, a map or list of them. */
export type BodyTemplate = Binding;

/** What a template resolves to: a value, nothing to send, or a failure — which sends nothing either. */
export type Resolved = { present: true; value: unknown } | { present: false; failure?: string };

/**
 * The body a template resolves to over the roots in scope. A value holding
 * nothing leaves its member or list item out; a literal is sent as written,
 * `null` included; a map is sent even when every member was left out. A whole
 * body holding nothing is nothing to send, and an expression of it that fails
 * is a failure. Held to `conformance/template-bindings.json`.
 */
export function resolveBody(template: BodyTemplate, roots: Roots): Resolved {
  const outcome = evaluate(template, roots);
  if (outcome.kind === "failure") return { present: false, failure: outcome.message };
  return outcome.kind === "value" ? { present: true, value: outcome.value } : { present: false };
}

/** Whether a template reads the named root anywhere within it. */
export const bodyReads = (template: BodyTemplate, root: string): boolean => readsRoot(template, root);
