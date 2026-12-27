import { ERR_INVOKE_CANCELLED, getRefIdentity, isSuspension, RuntimeError } from "@telorun/sdk";

export const ERR_UI_DELIVERY_DEFERRED = "ERR_UI_DELIVERY_DEFERRED";

/** Why, where an answer deferred gives no `reason`. */
export const NO_REASON = "it answers that it cannot be drawn yet";

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What cannot be drawn yet was asked for before any request. Whoever reads a
 *  field knows only why; the holder of the element or entry adds the `subject`. */
export class DeliveryDeferred extends RuntimeError {
  constructor(
    readonly reason: string,
    cause?: unknown,
    readonly subject?: string,
  ) {
    super(
      ERR_UI_DELIVERY_DEFERRED,
      subject === undefined
        ? reason
        : `${subject} cannot be drawn when its holder is resolved, once, at start: ${reason.replace(/\.$/, "")}. Place it in a page's children or a layout region, where it is drawn for each request.`,
    );
    this.cause = cause;
  }
}

/** By code: what is held may come from another module's copy of this one. */
export const isDeliveryDeferred = (error: unknown): error is RuntimeError & { reason?: string; subject?: string } =>
  (error as { code?: unknown } | null | undefined)?.code === ERR_UI_DELIVERY_DEFERRED;

/** `error`, naming `subject` where it is a deferral nothing has named yet. */
export const deferredBy = (error: unknown, subject: string): unknown =>
  isDeliveryDeferred(error) && error.subject === undefined ? new DeliveryDeferred(error.reason ?? error.message, error.cause, subject) : error;

/** What a slot holds, as a refusal names it: the resource, and where it is placed. */
export function placedAt(instance: object, noun: string, where: string): string {
  const identity = getRefIdentity(instance);
  return `${identity ? `${identity.kind} '${identity.name}'` : `the ${noun}`} at ${where}`;
}

/** A cancellation or a parked run, which is no failure of what it leaves. */
export const isSignal = (error: unknown): boolean => isSuspension(error) || (error as { code?: unknown } | null)?.code === ERR_INVOKE_CANCELLED;

/** Marks a failure {@link firstCallFailure} has named, by name since another module may hold its own copy of this one. */
const NAMED = Symbol.for("telo.ui.firstCallFailure");

/** Whether a failure, or what caused it, names its template already: what holds that template is not to blame. */
function isNamed(error: unknown): boolean {
  for (let at = error; at instanceof Error; at = at.cause) if (NAMED in at) return true;
  return false;
}

/**
 * Why the call made with no request, while a holder is prepared, failed. A
 * template whose own `inputs:` reads the request it was not given is told so by
 * name; any other failure says itself what it is.
 */
export function firstCallFailure(error: unknown, subject: string): unknown {
  const reason = messageOf(error);
  if (isSignal(error) || !/\binputs\.request\b/.test(reason) || isNamed(error)) return error;
  const failure = new RuntimeError(
    "ERR_EXECUTION_FAILED",
    `${subject}: its \`inputs:\` reads \`inputs.request\`, which is absent on the call made once while its holder is prepared. Remove \`inputs:\` from the template: what it is called with is then handed on as it is. ${reason}`,
  );
  failure.cause = error;
  return Object.defineProperty(failure, NAMED, { value: true });
}

/** What every one of `deliveries` comes to. A deferral hides no failure of another, which is thrown first. */
export async function together<T>(deliveries: readonly (T | Promise<T>)[]): Promise<T[]> {
  try {
    return await Promise.all(deliveries);
  } catch (error) {
    if (!isDeliveryDeferred(error)) throw error;
    for (const settled of await Promise.allSettled(deliveries)) {
      if (settled.status === "rejected" && !isDeliveryDeferred(settled.reason)) throw settled.reason;
    }
    throw error;
  }
}
