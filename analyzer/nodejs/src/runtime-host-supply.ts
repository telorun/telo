/**
 * Which catalog calls need the running host — the one predicate every analyzer
 * site evaluating CEL before boot reads (rule conditions, choices, template
 * checks, a CEL function's derived flags).
 *
 * A host-backed catalog function needs it unless a library Telo's dialect
 * supplies everywhere holds it (`DIALECT_SUPPLIED_LIBRARIES`, judged by
 * `catalogFunctionSupply`): the dialect answers those itself, so the analyzer's
 * own environment evaluates them. Non-determinism is a separate refusal that
 * supply never lifts.
 *
 * Browser-safe: no Node built-ins.
 */
import { catalogFunctionSupply } from "@telorun/cel";
import { celFunctionCatalog, DIALECT_SUPPLIED_LIBRARIES } from "@telorun/templating";

/** Each catalog function only the running host supplies, by name, to its library. */
const RUNTIME_HOST_LIBRARIES: ReadonlyMap<string, string> = new Map(
  celFunctionCatalog().flatMap((entry): [string, string][] => {
    if (!entry.hostBacked) return [];
    const supply = catalogFunctionSupply(entry.name, DIALECT_SUPPLIED_LIBRARIES);
    // `check:signatures` gives every host-backed function a library.
    if (!entry.library) throw new Error(`host-backed catalog function '${entry.name}' carries no library`);
    if (supply.supplied) return [];
    return [[entry.name, supply.library]];
  }),
);

/** The catalog functions only the running host supplies. */
export function runtimeHostFunctions(): ReadonlySet<string> {
  return new Set(RUNTIME_HOST_LIBRARIES.keys());
}

/** Whether the catalog call `name` needs the running host. */
export function catalogCallNeedsRuntimeHost(name: string): boolean {
  return RUNTIME_HOST_LIBRARIES.has(name);
}

/** Why the catalog call `name` cannot run before boot, or undefined when it can. */
export function runtimeHostReason(name: string): string | undefined {
  const library = RUNTIME_HOST_LIBRARIES.get(name);
  return library === undefined
    ? undefined
    : `'${name}()' belongs to the '${library}' library, which only the running host supplies`;
}
