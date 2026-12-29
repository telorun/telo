import { CelCostBudget } from "@telorun/cel";
import type { ResourceManifest } from "./resource-manifest.js";

/**
 * A stored manifest document judged as a declaration of the calling resource's
 * module and handed back compiled (`ctx.prepareDeclaration`, the protocol's
 * `Declaration.Prepare` / `Declaration.Release` / `Declaration.Kinds`), and
 * the same text read unjudged (`ctx.readDeclaration`, `Declaration.Read`).
 */

export { CelCostBudget };

/** How the document's reference slots are filled. A document never names a
 *  resource itself. */
export interface PrepareDeclarationOptions {
  /** Each a JSON Pointer into the document, mapped to a self-relative JSON
   *  Pointer into the calling resource's own declaration (`/rules/0/source` →
   *  `/evaluator/sources/metrics`): the slot is filled with what that reaches. */
  readonly references?: Readonly<Record<string, string>>;
  /** Each a JSON Pointer into the document, mapped to a target known only by
   *  kind and contract: the slot is judged against it, and nothing is created
   *  or dispatched for it. A pointer is in at most one of the two maps. */
  readonly standIns?: Readonly<Record<string, DeclarationStandIn>>;
}

/** A target known only by kind and contract — the `kind`, `inputType` and
 *  `outputType` `ctx.resolveContract` answers, or what a process that cannot
 *  reach the target stored of it. Plain JSON. Rules reading through the slot
 *  see its kind alone. */
export interface DeclarationStandIn {
  /** Spelled as the module declaring the calling resource's kind spells it,
   *  or canonical (`<Module>.<Kind>`). */
  readonly kind: string;
  /** Its input contract, self-contained; absent, its kind's. */
  readonly inputType?: Readonly<Record<string, unknown>>;
  /** Its output contract, self-contained; absent, its kind's. */
  readonly outputType?: Readonly<Record<string, unknown>>;
}

/** One finding about the document, as `telo check` reports it. */
export interface PreparedDeclarationDiagnostic {
  /** Where in the document (a JSON Pointer, `""` for the whole document);
   *  absent for a finding at another declaration the document takes part in a
   *  relation with. */
  readonly pointer?: string;
  /** What `telo check` reports the finding under, or one of a stored document's
   *  own: `ERR_EVALUATION_FAILED` at a creation-time expression that failed,
   *  `ERR_EVALUATION_LIMIT_EXCEEDED` past the cost its creation-time expressions
   *  share, `PREPARED_LIMIT_EXCEEDED` past what a document may hold or a rule
   *  of its kind may cost. */
  readonly code: string;
  /** The code of the rule of a kind the finding is about, a resource rule's or
   *  a referrer rule's (`code` then says what became of the rule); absent on
   *  any other finding. */
  readonly rule?: string;
  readonly message: string;
  readonly severity: "error" | "warning" | "information" | "hint";
  /** The limit passed, under the two `…_LIMIT_EXCEEDED` codes. */
  readonly data?: PreparedDeclarationLimit;
}

/** A limit a stored document passed. */
export interface PreparedDeclarationLimit {
  /** What was counted: the document's `bytes` (UTF-8), `values`, `expressions`
   *  or `declarations`; the cost of judging its `rules`; or the cost of the
   *  `evaluation` of its creation-time expressions. */
  readonly limit: "bytes" | "values" | "expressions" | "declarations" | "rules" | "evaluation";
  readonly maximum: number;
  /** How much there was, where all of it was counted: the bytes of a text too
   *  long to be read. */
  readonly actual?: number;
}

/** What a stored document's text holds, unjudged (`ctx.readDeclaration`). */
export interface DeclarationReading {
  /** What keeps the text from being read, each at `""`: a text that is not one
   *  YAML mapping, and one past a limit of its bytes, values, expressions or
   *  nesting. */
  readonly diagnostics: readonly PreparedDeclarationDiagnostic[];
  /** The mapping it writes as plain data, no two places sharing an object: each
   *  alias a copy of what it names, each value behind a tag a
   *  {@link DeclarationTag}. Present exactly when `diagnostics` is empty. */
  readonly document?: Record<string, unknown>;
}

/** A value a stored document writes behind a tag. */
export interface DeclarationTag {
  readonly __tagged: true;
  /** The tag without its leading `!`: `cel`, `interpolate`, `literal`, `ref`;
   *  any other is one no stored document may hold. */
  readonly engine: string;
  /** The text behind it; absent under a tag no stored document may hold. */
  readonly source?: string;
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
   *  scope. Refused once released.
   *
   *  An evaluation costing more than its budget is stopped with an
   *  `InvokeError` `ERR_EVALUATION_LIMIT_EXCEEDED`, its `data`
   *  `{ limit: "evaluation", maximum }`. A call given no `budget` has 1,000,000
   *  units of its own; one handed to several calls is shared by them. */
  expandValue(value: unknown, context: Record<string, unknown>, budget?: CelCostBudget): unknown;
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

/** A kind a stored document may declare inline (`ctx.resolveDeclarationKinds`,
 *  the protocol's `Declaration.Kinds`). Plain JSON. */
export interface DeclarationKind {
  /** As the document writes it. */
  readonly kind: string;
  /** The kinds it extends, nearest first and written as `kind` is, without its
   *  built-in role; a slot naming any of these accepts it. */
  readonly extends: readonly string[];
  /** What the kind does, where its module says. */
  readonly description?: string;
  /** The JSON Schema of its fields beside `kind` and `metadata`, self-contained:
   *  every named shape it reaches is held under `$defs`. Its annotations are
   *  kept, the kinds they name written as `kind` is; a tagged value in it is
   *  `{ __tagged: true, engine, source }`. */
  readonly schema: Record<string, unknown>;
}
