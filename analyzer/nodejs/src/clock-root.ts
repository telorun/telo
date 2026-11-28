/**
 * The `clock` root, and what makes a read of it time-varying.
 *
 * `clock` is a CEL root at every site the kernel evaluates per call — a site of eval mode
 * `runtime`, or a step body — and at the creation-time fields of a `with:` member, which is
 * created per run of its scope; it is typed by the built-in fragment
 * `telo://manifest#/$defs/Clock`. Where a value is fixed at load (a compile-eval field of a
 * declaration created at load, a choice, a rule, a function body) it is not in scope, so a
 * read of it there is `CEL_UNKNOWN_IDENTIFIER` like any name nothing binds.
 *
 * **Time-varying is a property of the TYPE, never of the root's name.** A value whose
 * schema was expanded from a time-varying fragment varies with the time it is read at, so
 * a read reaching one — through `clock` or any binding typed by the same fragment — is what
 * `DURABLE_NONDETERMINISM` refuses inside an idempotent region.
 *
 * Browser-safe: no Node built-ins.
 */
import { pathMatchesScope, type CelEvalMode, type CelEvalSites } from "./eval-paths.js";
import { manifestFragment, manifestFragmentOf } from "./manifest-schemas.js";
import { declaringScopeOf } from "./scope-members.js";

/** The name the clock is read through. */
export const CLOCK_ROOT = "clock";

/** The built-in fragments a read of varies with time. */
const TIME_VARYING_FRAGMENTS: ReadonlySet<string> = new Set(["Clock"]);

let clockSchema: Record<string, any> | undefined;

/** The schema the clock root is typed by, the expanded `Clock` fragment. */
export function clockRootSchema(): Record<string, any> {
  return (clockSchema ??= manifestFragment("Clock") as Record<string, any>);
}

/**
 * Whether the clock exists at `path`: only where the kernel evaluates per call. That is a
 * site of mode `runtime`, or — where the caller judges no mode, a structural kind's own
 * fields — a site inside a step body, which the kernel evaluates per call whatever the
 * kind's capability (an Application's boot targets).
 */
export function clockInScope(mode: CelEvalMode | null | undefined, sites?: CelEvalSites, path?: string): boolean {
  if (mode === "runtime") return true;
  if (mode !== undefined && mode !== null) return false;
  return path !== undefined && (sites?.steps ?? []).some((scope) => pathMatchesScope(path, scope));
}

/**
 * Whether `manifest` is created when a scope it is a member of runs — a `with:` member, or a
 * declaration standing for one — rather than at load: its creation-time fields are then
 * evaluated in that creation's pass, and read the clock.
 */
export function createdPerScopeRun(manifest: unknown): boolean {
  return declaringScopeOf(manifest) !== undefined;
}

/** Whether a value of `schema` varies with the time it is read at. */
export function isTimeVarying(schema: unknown): boolean {
  const fragment = manifestFragmentOf(schema);
  return fragment !== undefined && TIME_VARYING_FRAGMENTS.has(fragment);
}

/**
 * Whether a read of `chain` in `context` reaches a time-varying value: some prefix of it
 * names a node whose schema is time-varying. Walked through `properties` alone, the shape a
 * context binding and its members are declared in.
 */
export function chainReadsTimeVarying(chain: readonly string[], context: Record<string, any> | null | undefined): boolean {
  let node: unknown = context;
  for (const segment of chain) {
    const properties = (node as { properties?: Record<string, unknown> } | undefined)?.properties;
    if (!properties || typeof properties !== "object" || !Object.hasOwn(properties, segment)) return false;
    node = properties[segment];
    if (isTimeVarying(node)) return true;
  }
  return false;
}
