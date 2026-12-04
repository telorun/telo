import { RESERVED_LABEL_NAMES } from "./stored-series.js";
import { RuntimeError, type InstrumentScope, type ResourceContext } from "@telorun/sdk";

export const ERR_METRICS_INSTRUMENT_NAME_DUPLICATE = "ERR_METRICS_INSTRUMENT_NAME_DUPLICATE";
export const ERR_METRICS_INSTRUMENT_RESERVED = "ERR_METRICS_INSTRUMENT_RESERVED";
export const ERR_METRICS_ATTRIBUTE_RESERVED = "ERR_METRICS_ATTRIBUTE_RESERVED";

const RESERVED_PREFIX = "telo.";

interface Claim {
  readonly owner: string;
  count: number;
}

/** Instrument names claimed per application and instrumentation scope, keyed by kernel
 *  instance — never module-global. */
const claimed = new Map<string, Map<string, Map<string, Claim>>>();

const scopeKey = (scope: InstrumentScope): string => JSON.stringify([scope.name, scope.version ?? null]);

/**
 * Claims `name` within `scope` for the declaration `owner`: the runtime twin of the static
 * `METRICS_INSTRUMENT_RESERVED` rule and of the one-name-per-instrument rule of a module.
 * Names compare ASCII case-insensitively, as the runtime's own instruments do. A claim
 * belongs to the declaration, not the instance, and is counted: two instances of one
 * declaration (a library imported twice) share it, and it is released with the last.
 * Returns the claim's inverse.
 */
export function claimInstrumentName(ctx: ResourceContext, scope: InstrumentScope, name: string, owner: string): () => void {
  const key = asciiLower(name);
  if (key.startsWith(RESERVED_PREFIX)) {
    throw new RuntimeError(
      ERR_METRICS_INSTRUMENT_RESERVED,
      `${owner}: the instrument name '${name}' is under the reserved '${RESERVED_PREFIX}' prefix, which the runtime keeps for its own instruments.`,
    );
  }
  let scopes = claimed.get(ctx.kernelInstanceId);
  if (!scopes) claimed.set(ctx.kernelInstanceId, (scopes = new Map()));
  const at = scopeKey(scope);
  let names = scopes.get(at);
  if (!names) scopes.set(at, (names = new Map()));
  const held = names.get(key);
  if (held !== undefined && held.owner !== owner) {
    throw new RuntimeError(
      ERR_METRICS_INSTRUMENT_NAME_DUPLICATE,
      `${owner}: the instrument name '${name}' is already declared by ${held.owner}; every instrument a module declares needs a name of its own.`,
    );
  }
  const claim = held ?? { owner, count: 0 };
  claim.count++;
  names.set(key, claim);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--claim.count > 0) return;
    const inScope = claimed.get(ctx.kernelInstanceId)?.get(at);
    if (inScope?.get(key) === claim) inScope.delete(key);
    if (inScope?.size === 0) claimed.get(ctx.kernelInstanceId)!.delete(at);
    if (claimed.get(ctx.kernelInstanceId)?.size === 0) claimed.delete(ctx.kernelInstanceId);
  };
}

/** `name` with ASCII letters lower-cased, as CEL's `lowerAscii()` writes it. */
function asciiLower(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** How a duplicate or reserved name refers to its declaration: kind, name and the module that wrote it. */
export function ownerOf(resource: { kind?: string; metadata: { name: string; module?: string } }): string {
  const module = resource.metadata.module ? ` of module '${resource.metadata.module}'` : "";
  return `${resource.kind ?? "Metrics.Instrument"} "${resource.metadata.name}"${module}`;
}

/** Label names an instrument's attributes may not declare: the query label view fills them itself. */
const RESERVED_ATTRIBUTES: readonly string[] = [...RESERVED_LABEL_NAMES, "le"];

/** The JSON Schema an instrument's `attributes` slot names: written in place or held by the registry. */
function attributeSchema(attributes: unknown, ctx: ResourceContext, owner: string): { properties?: Record<string, unknown> } {
  const slot = attributes as Record<string, unknown> | undefined;
  if (slot === undefined) return {};
  if (slot?.schema && typeof slot.schema === "object") return slot.schema;
  const key = typeof slot?.$ref === "string" ? slot.$ref : slot?.name;
  const found = typeof key === "string" ? ctx.lookupSchema(key) : undefined;
  if (found) return found as { properties?: Record<string, unknown> };
  throw new RuntimeError("ERR_REF_UNRESOLVED", `${owner}: 'attributes' does not name a data shape.`);
}

/** The runtime twin of the static `METRICS_ATTRIBUTE_RESERVED` rule. */
export function assertAttributesFree(owner: string, ctx: ResourceContext, attributes: unknown): void {
  const reserved = Object.keys(attributeSchema(attributes, ctx, owner).properties ?? {}).filter((key) =>
    RESERVED_ATTRIBUTES.includes(key),
  );
  if (reserved.length === 0) return;
  throw new RuntimeError(
    ERR_METRICS_ATTRIBUTE_RESERVED,
    `${owner}: declares the attribute ${reserved.map((key) => `'${key}'`).join(", ")}, a label the store's query view fills itself (${RESERVED_ATTRIBUTES.join(", ")}) — rename the attribute.`,
  );
}
