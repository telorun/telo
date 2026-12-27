import { isCompiledValue, type CompiledValue, type ResourceContext } from "@telorun/sdk";
import { DeliveryDeferred, isSignal, messageOf } from "./delivery-deferred.js";
import type { ElementRequest } from "./element.js";
import { headerReads, type HeaderReads } from "./request-header-reads.js";

/** The roots whose values never change once a resource is created. */
const FIXED_ROOTS: ReadonlySet<string> = new Set(["variables", "secrets", "ports", "module", "self"]);

/** Every expression held in `value`, at any depth. */
function* expressionsIn(value: unknown, seen: Set<object> = new Set()): Generator<CompiledValue> {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  if (isCompiledValue(value)) yield value;
  else for (const member of Object.values(value)) yield* expressionsIn(member, seen);
}

/** Whether an expression can answer another value on another delivery. */
function varies({ volatile, refs, calls = [] }: CompiledValue): boolean {
  // A module call may read what its module holds, so it is made each time.
  return volatile === true || refs === undefined || !refs.every((name) => FIXED_ROOTS.has(name)) || calls.length > 0;
}

/**
 * The fields of a resource computed on each delivery, in its own module's
 * context: evaluated for each request where one of their expressions may
 * answer another value, else once. An expression over what never changes that
 * fails is thrown at once, whatever stands beside it.
 */
export class RequestValues<F> {
  readonly perRequest: boolean;
  readonly headerReads: HeaderReads;
  private readonly fixed: F | undefined;

  constructor(
    private readonly fields: F,
    private readonly ctx: ResourceContext,
  ) {
    const expressions = [...expressionsIn(fields)];
    this.perRequest = expressions.some(varies);
    this.headerReads = headerReads(fields);
    this.fixed = this.perRequest ? undefined : (ctx.expandValue(fields, { request: null }) as F);
    if (this.perRequest) for (const expression of expressions) if (!varies(expression)) ctx.expandValue(expression, { request: null });
  }

  /** The fields for `request`, null where there is none: what then fails may not once there is one, and is deferred. */
  for(request: ElementRequest | null): F {
    if (!this.perRequest) return this.fixed!;
    try {
      return this.ctx.expandValue(this.fields, { request }) as F;
    } catch (error) {
      if (request !== null || isSignal(error)) throw error;
      throw new DeliveryDeferred(messageOf(error), error);
    }
  }
}
