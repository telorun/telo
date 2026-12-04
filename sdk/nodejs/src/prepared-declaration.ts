import type { ResourceManifest } from "./resource-manifest.js";

/**
 * A stored manifest document judged as a declaration of the calling resource's
 * module and handed back compiled (`ctx.prepareDeclaration`, the protocol's
 * `Declaration.Prepare` / `Declaration.Release`).
 */

/** How the document's reference slots are filled: each a JSON Pointer into the
 *  document, mapped to a self-relative JSON Pointer into the calling
 *  resource's own declaration (`/rules/0/source` → `/evaluator/sources/metrics`).
 *  A document never names a resource itself. */
export interface PrepareDeclarationOptions {
  readonly references?: Readonly<Record<string, string>>;
}

/** One finding about the document, as `telo check` reports it. */
export interface PreparedDeclarationDiagnostic {
  /** Where in the document (a JSON Pointer, `""` for the whole document);
   *  absent for a finding at another declaration the document takes part in a
   *  relation with. */
  readonly pointer?: string;
  readonly code: string;
  readonly message: string;
  readonly severity: "error" | "warning" | "information" | "hint";
}

/** A prepared declaration, held until released. */
export interface PreparedDeclaration {
  /** The document as a controller of its kind receives its own declaration:
   *  creation-time fields evaluated, each `Text` its record, per-call fields
   *  still compiled. */
  readonly manifest: ResourceManifest;
  /** Evaluate the CEL in `value` — a part of {@link manifest} — with the
   *  bindings `context` supplies, as `ctx.expandValue` evaluates a resource's
   *  own. Only the bindings the kind's regions declare, and `clock`, are in
   *  scope. Refused once released. */
  expandValue(value: unknown, context: Record<string, unknown>): unknown;
  /** Release it: place this in the chain that prepared it, or call it when
   *  done. Teardown of the calling resource releases any left. */
  release(): Promise<void>;
}

export interface PreparedDeclarationResult {
  /** Every finding, warnings included. */
  readonly diagnostics: readonly PreparedDeclarationDiagnostic[];
  /** Present exactly when no finding is an error. */
  readonly declaration?: PreparedDeclaration;
}
