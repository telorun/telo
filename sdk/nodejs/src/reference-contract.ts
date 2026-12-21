/**
 * The contract of the target at one of a resource's own reference sites
 * (`ctx.resolveContract`, the protocol's `Ref.Contract`): plain JSON, so one
 * process may store it and another, running other code, judge against it: its
 * `kind`, `inputType` and `outputType` are a `standIns` entry of
 * `ctx.prepareDeclaration`.
 */
export interface ReferenceContract {
  /** The target's kind, canonical (`<Module>.<Kind>`). */
  readonly kind: string;
  /** The built-in role its kind reaches (`Telo.Operation`, …). */
  readonly role: string;
  /** Its input contract — its own, else its kind's nearest along `extends` —
   *  self-contained: every named shape it reaches is held under `$defs`.
   *  Absent when neither declares one. */
  readonly inputType?: Record<string, unknown>;
  /** Its output contract, read as `inputType` is. */
  readonly outputType?: Record<string, unknown>;
}
