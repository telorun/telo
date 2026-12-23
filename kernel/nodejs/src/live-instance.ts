import { RuntimeError, type ResourceInstance } from "@telorun/sdk";
import type { BesideBuild } from "./beside-build.js";
import type { OutgoingGeneration } from "./outgoing-generation.js";

/** What a dispatch-only handle (`dispatch-handle.ts`) stands for right now, and
 *  which of its members were read outside dispatch. Replacing one whole replaces
 *  both, since what was read says nothing about another instance. */
export interface DispatchTarget {
  readonly instance: ResourceInstance;
  readonly undeclaredReads: Set<string>;
}

/** A handle's one mutable place: the target it resolves on every access. */
export interface DispatchBinding {
  target: DispatchTarget;
  /** The replacement a build made for `target`, which that build alone reaches
   *  through the handle until it is adopted. */
  beside?: { readonly build: BesideBuild; readonly target: DispatchTarget };
  /** What it stood for before, which the generation replaced with it still reaches. */
  superseded?: readonly { readonly generation: OutgoingGeneration; readonly target: DispatchTarget }[];
  /** Why the target is gone, from its unwind until its replacement stands. */
  withdrawn?: string;
}

/** What the handle of `binding` stands for, for whoever asks. */
export function targetOf(binding: DispatchBinding): DispatchTarget {
  if (binding.beside?.build.asking) return binding.beside.target;
  const before = binding.superseded?.find(({ generation }) => generation.asking);
  if (before) return before.target;
  if (binding.withdrawn !== undefined) {
    throw new RuntimeError("ERR_INVOKE_CANCELLED", `A dispatch was cancelled: ${binding.withdrawn}.`);
  }
  return binding.target;
}

const bindings = new WeakMap<object, DispatchBinding>();

/** Record what `handle` stands for. */
export function bindDispatchHandle(handle: object, binding: DispatchBinding): void {
  bindings.set(handle, binding);
}

/** The target a dispatch-only handle was last given, withdrawn or not — a
 *  question about the handle, never an access through it. */
export function lastTargetOf(value: unknown): DispatchTarget | undefined {
  const binding = typeof value === "object" && value !== null ? bindings.get(value) : undefined;
  return binding?.beside?.build.asking ? binding.beside.target : binding?.target;
}

/** The target of a dispatch-only handle; undefined for any other value. */
export function dispatchTargetOf(value: unknown): DispatchTarget | undefined {
  const binding = typeof value === "object" && value !== null ? bindings.get(value) : undefined;
  return binding && targetOf(binding);
}

/**
 * The live instance a slot's value stands for: the one behind a dispatch-only
 * handle, any other value as it is. Everything the kernel records about an
 * instance is keyed by the instance itself, so each door taking a value a slot
 * may hold reads it through this.
 */
export function liveInstance<T>(value: T): T {
  return (dispatchTargetOf(value)?.instance as T | undefined) ?? value;
}
