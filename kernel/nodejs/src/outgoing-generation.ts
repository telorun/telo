/**
 * The instances one reconcile replaced, while they finish what they are serving.
 * What such an instance does meanwhile goes on reaching what it was built with —
 * a sibling replaced with it, by name, through a handle or through a module
 * call — so a dispatch in flight across the swap ends as it began.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ResourceInstance } from "@telorun/sdk";
import { ambientInvokeContext } from "./evaluation-context.js";
import { streamOwnerOf, type StreamOwner } from "./held-streams.js";

/** Work done for a generation outside any dispatch the kernel made, or in a
 *  dispatch a holder made by calling a handle itself. */
interface Acting {
  readonly generation?: OutgoingGeneration;
  /** The instance the call entered. */
  readonly serves?: object;
  /** The kernel's dispatch it began in. */
  readonly within: StreamOwner | undefined;
  readonly outer: Acting | undefined;
}

const acting = new AsyncLocalStorage<Acting>();

function actingAs<T>(as: Pick<Acting, "generation" | "serves">, body: () => T): T {
  return acting.run({ ...as, within: streamOwnerOf(ambientInvokeContext()), outer: acting.getStore() }, body);
}

const generations = new WeakMap<object, OutgoingGeneration>();

export class OutgoingGeneration {
  private readonly ended: (() => void)[] = [];
  private readonly remaining: Set<object>;

  /** `declared` tells an instance a module declares from one made within
   *  another, whose work is the other's. */
  constructor(
    private readonly instances: ReadonlySet<ResourceInstance>,
    private readonly declared: (instance: object) => boolean,
  ) {
    this.remaining = new Set(instances);
    for (const instance of instances) generations.set(instance, this);
  }

  /** Whether the caller works for an instance of this generation: the nearest
   *  declared instance whose dispatch it runs in is one. */
  get asking(): boolean {
    let at = acting.getStore();
    for (let owner = streamOwnerOf(ambientInvokeContext()); ; owner = owner.parent) {
      for (; at && (!owner || at.within === owner); at = at.outer) {
        const found = at.generation ? at.generation === this : this.holds(at.serves!);
        if (found !== undefined) return found;
      }
      if (!owner) return false;
      const found = owner.serves && this.holds(owner.serves);
      if (found !== undefined) return found;
    }
  }

  /** Whether `instance` is one of this generation; undefined for one made within
   *  another, which says nothing of whose work it does. */
  private holds(instance: object): boolean | undefined {
    if (this.instances.has(instance as ResourceInstance)) return true;
    return this.declared(instance) ? false : undefined;
  }

  /** `body`, done for this generation. */
  run<T>(body: () => T): T {
    return actingAs({ generation: this }, body);
  }

  /** `instance` is unwound; with the last of them the generation ends. */
  gone(instance: ResourceInstance): void {
    generations.delete(instance);
    if (this.remaining.delete(instance) && this.remaining.size === 0) for (const listener of this.ended.splice(0)) listener();
  }

  onEnded(listener: () => void): void {
    if (this.remaining.size === 0) listener();
    else this.ended.push(listener);
  }
}

/** `body`, which goes on with something `instance` returned: work of the
 *  generation it left with, where it has. */
export function workingFor<T>(instance: object | undefined, body: () => T): T {
  const generation = instance && generations.get(instance);
  return generation ? generation.run(body) : body();
}

/** `call`, a dispatch of `instance` its holder makes by calling a handle itself:
 *  what it goes on to do is `instance`'s, as in a dispatch the kernel makes. */
export function calledDirectly<T>(instance: object, call: () => T): T {
  return actingAs({ serves: instance }, call);
}
