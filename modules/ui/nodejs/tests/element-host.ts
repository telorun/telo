import { isCompiledValue, type CompiledValue, type ResourceContext } from "@telorun/sdk";

type Validated = { type: string; to?: unknown; style?: unknown; items?: { to?: unknown; when?: unknown }[]; [key: string]: unknown };

/** An expression over `request`, as a kind's controller receives one it evaluates per request. */
export const perRequest = (read: (request: { headers: Record<string, string> }) => unknown, source = "request.headers['x-role']"): CompiledValue => ({
  __compiled: true,
  source,
  refs: ["request"],
  call: ({ request }) => read(request as { headers: Record<string, string> }),
});

/** An expression over what never changes once a resource is created. */
export const fixed = (value: unknown): CompiledValue => ({ __compiled: true, source: "variables.x", refs: ["variables"], call: () => value });

/**
 * A host creating elements by hand, recording what it is asked: every node
 * judged, as handed over, and every expression evaluated. Its validator refuses
 * a link with nowhere to go, a menu holding one or an item still carrying
 * `when`, and the style `neon`. `contracts` answers a pointer's `inputType`.
 */
export function elementHost(contracts: Record<string, Record<string, unknown>> = {}) {
  const judged: Validated[] = [];
  const refused: Record<string, unknown>[] = [];
  let evaluated = 0;
  const expand = (value: unknown, scope: Record<string, unknown>): unknown => {
    if (isCompiledValue(value)) return evaluated++, value.call(scope);
    if (Array.isArray(value)) return value.map((each) => expand(each, scope));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, expand(member, scope)]));
  };
  const leads = (to: unknown) => to !== null && typeof to === "object";
  const ctx = {
    resolveRef: (value: unknown) => value,
    lookupSchema: () => undefined,
    expandValue: expand,
    resolveContract: (pointer: string) => ({ kind: "Acme.Element", inputType: contracts[pointer] }),
    createTypeValidator: () => ({
      validate(node: Validated) {
        judged.push(node);
        if (node.type === "link" && !leads(node.to)) throw new Error("must have a to");
        if (node.items?.some((item) => !leads(item.to) || "when" in item)) throw new Error("an item must have a to and no when");
        if ([node.style].flat().includes("neon")) throw new Error("style must be one of the allowed values");
      },
      isValid: () => true,
    }),
    log: { error: (_message: string, attributes: Record<string, unknown>) => refused.push(attributes), debug: () => {} },
  } as unknown as ResourceContext;
  return {
    ctx,
    judged,
    refused,
    evaluated: () => evaluated,
    /** Forget what has been asked so far. */
    forget() {
      judged.length = refused.length = evaluated = 0;
    },
  };
}
