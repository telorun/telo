import { REF_IDENTITY, type Logger, type ResourceInstance } from "@telorun/sdk";
import { askingBuild } from "./beside-build.js";
import { calledDirectly, type OutgoingGeneration } from "./outgoing-generation.js";
import { dispatching, isReplaceable } from "./in-flight.js";
import { ENTRY_POINT_METHODS, entryMethodOf } from "./instance-entry-point.js";
import { boundOutputOf } from "./invocation-contract-binding.js";
import { bindDispatchHandle, liveInstance, targetOf, type DispatchBinding } from "./live-instance.js";

/** Who holds what a reference slot names. */
export interface SlotHolder {
  /** The holder's kind as its declaration writes it. */
  readonly kind: string;
  /** Whether the kernel's own controller holds it — a boot sequence's entries
   *  among them — which reads nothing of a target beyond dispatching it. */
  readonly kernelOwned: boolean;
  readonly log: () => Logger;
}

/** A dispatch-only reference slot, as a record names it. */
export interface DispatchSlot {
  /** The declared pattern (`routes[].handler`): one per slot of the kind, so what
   *  a handle remembers never grows with resources or scope runs. */
  readonly fieldPath: string;
  /** The concrete site (`routes[1].handler`). */
  readonly path: string;
}

interface HeldHandle {
  readonly handle: ResourceInstance;
  readonly binding: DispatchBinding;
  /** The first site of each slot the handle was placed in, by kind and pattern. */
  readonly slots: Map<string, string>;
}

/** The handles of each instance: the one every controller holds, and the one the
 *  kernel's own do, which no controller's read is ever recorded through. */
const handles = { controllers: new WeakMap<object, HeldHandle>(), kernel: new WeakMap<object, HeldHandle>() };

/** Enumerating a target reads every member it has. */
const EVERY_MEMBER = "*";

/** The symbols the language itself reads of a value. */
const WELL_KNOWN_SYMBOLS: ReadonlySet<PropertyKey> = new Set(
  Object.getOwnPropertyNames(Symbol)
    .map((name) => (Symbol as unknown as Record<string, unknown>)[name])
    .filter((value): value is symbol => typeof value === "symbol"),
);

/**
 * A question put to any value without knowing it is a resource: a well-known
 * symbol, a brand the target does not carry, a member every object has, whether
 * it is a promise or writes its own JSON, Telo's own `__` value markers, and
 * whether it has an entry point it lacks. It says nothing about the target, so
 * its answer is the target's and is never recorded.
 */
function askedOfAnyValue(key: PropertyKey, instance: ResourceInstance): boolean {
  if (typeof key === "symbol") return WELL_KNOWN_SYMBOLS.has(key) || !(key in instance);
  if (ENTRY_POINT_METHODS.has(key)) return !(key in instance);
  return key === "then" || key === "toJSON" || key in Object.prototype || String(key).startsWith("__");
}

function describeRead(member: string, use: "read" | "written", slots: ReadonlyMap<string, string>): string {
  const sites = [...slots.values()];
  const what = member === EVERY_MEMBER ? "every member" : `"${member}"`;
  return sites.length === 1
    ? `${sites[0]} is a dispatch-only reference; ${what} is ${use} outside dispatch. Add \`dependency\` to its \`use\`.`
    : `${sites.slice(0, -1).join(", ")} and ${sites.at(-1)} are dispatch-only references to one resource; ` +
        `${what} is ${use} outside dispatch. Add \`dependency\` to the \`use\` of the slot whose controller reads it.`;
}

function createHandle(binding: DispatchBinding, slots: ReadonlyMap<string, string>, log: () => Logger): ResourceInstance {
  const record = (key: PropertyKey, use: "read" | "written" = "read"): void => {
    const reads = targetOf(binding).undeclaredReads;
    const member = String(key);
    if (reads.has(member) || (use === "read" && reads.has(EVERY_MEMBER))) return;
    reads.add(member);
    log().debug(
      describeRead(member, use, slots),
      { "telo.ref.member": member, "telo.ref.slots": [...slots.values()] },
      { eventName: "telo.ref.use_undeclared" },
    );
  };

  const dispatchers = new Map<PropertyKey, (...args: unknown[]) => unknown>();
  const dispatcher = (method: PropertyKey) => {
    let known = dispatchers.get(method);
    if (!known) {
      known = (...args) => {
        const { instance } = targetOf(binding);
        const enter = () => (instance as unknown as Record<PropertyKey, (...args: unknown[]) => unknown>)[method]!(...args);
        if (!isReplaceable(instance)) return enter();
        return dispatching(instance, () => boundOutputOf(instance)?.walkGuide(), () => calledDirectly(instance, enter));
      };
      dispatchers.set(method, known);
    }
    return known;
  };

  // A method runs on the instance it was read from, whatever it is called on, so
  // its private fields are there; the function's own members stay its own.
  const bound = new WeakMap<object, WeakMap<object, unknown>>();
  const onInstance = (key: PropertyKey, value: unknown): unknown => {
    if (typeof value !== "function" || key === "constructor") return value;
    // `Object.prototype`'s methods ask the handle itself, so what they read of it is recorded.
    if (value === (Object.prototype as unknown as Record<PropertyKey, unknown>)[key]) return value;
    const { instance } = targetOf(binding);
    let methods = bound.get(instance);
    if (!methods) bound.set(instance, (methods = new WeakMap()));
    if (!methods.has(value)) {
      methods.set(value, new Proxy(value, { apply: (method, _, args) => Reflect.apply(method, instance, args) }));
    }
    return methods.get(value);
  };

  const handle = new Proxy({} as ResourceInstance, {
    get(_, key) {
      const { instance } = targetOf(binding);
      if (key === REF_IDENTITY) return Reflect.get(instance, key, instance);
      if (key === entryMethodOf(instance)) return dispatcher(key);
      if (!askedOfAnyValue(key, instance)) record(key);
      return onInstance(key, Reflect.get(instance, key, instance));
    },
    has(_, key) {
      const { instance } = targetOf(binding);
      if (key !== REF_IDENTITY && key !== entryMethodOf(instance) && !askedOfAnyValue(key, instance)) record(key);
      return Reflect.has(instance, key);
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(targetOf(binding).instance),
    ownKeys() {
      record(EVERY_MEMBER);
      return Reflect.ownKeys(targetOf(binding).instance);
    },
    getOwnPropertyDescriptor(_, key) {
      const { instance } = targetOf(binding);
      if (key !== REF_IDENTITY && !askedOfAnyValue(key, instance)) record(key);
      const own = Reflect.getOwnPropertyDescriptor(instance, key);
      // The language lets a proxy report no member fixed that it does not hold itself.
      return own && { ...own, ...("value" in own ? { value: onInstance(key, own.value) } : {}), configurable: true };
    },
    set(_, key, value) {
      record(key, "written");
      return Reflect.set(targetOf(binding).instance, key, value, targetOf(binding).instance);
    },
    defineProperty(_, key, descriptor) {
      // Nor lets it define a fixed one, so that is refused before it is half done.
      if (descriptor.configurable === false) return false;
      record(key, "written");
      return Reflect.defineProperty(targetOf(binding).instance, key, descriptor);
    },
    deleteProperty(_, key) {
      record(key, "written");
      return Reflect.deleteProperty(targetOf(binding).instance, key);
    },
    preventExtensions: () => false,
  });
  bindDispatchHandle(handle, binding);
  return handle;
}

/**
 * The dispatch-only handle of `held` — an instance or its handle — placed at
 * `slot` of `holder`: its identity and its role's entry points, each dispatch
 * reaching the instance the handle stands for at that moment. Any other member
 * is the live instance's, and its use is recorded on the handle's
 * `DispatchTarget`.
 *
 * One handle per instance, whichever slots and controllers it is placed in, so
 * two slots holding one resource hold one value and a holder may compare or key
 * by it. A read therefore counts for every holder of the handle, and its record
 * names every slot it was placed in. The kernel's own controllers share another,
 * so no controller's read counts for a boot sequence.
 */
export function dispatchHandleOf(held: ResourceInstance, slot: DispatchSlot, holder: SlotHolder): ResourceInstance {
  const instance = liveInstance(held);
  const known = holder.kernelOwned ? handles.kernel : handles.controllers;
  let entry = known.get(instance);
  if (!entry) {
    // A replacement being built takes over the handle of what it replaces, so
    // one resource has one handle whichever load placed it.
    const build = askingBuild();
    const replaced = build?.replaced.get(instance);
    entry = replaced ? (known.get(replaced) ?? newHandle(known, replaced, holder.log)) : newHandle(known, instance, holder.log);
    if (build && replaced) {
      const { binding } = entry;
      binding.beside = { build, target: { instance, undeclaredReads: new Set() } };
      known.set(instance, entry);
      build.onSettled((adopted) => {
        if (adopted) binding.target = binding.beside!.target;
        else known.delete(instance);
        delete binding.beside;
      });
    }
  }
  const key = `${holder.kind} ${slot.fieldPath}`;
  if (!entry.slots.has(key)) entry.slots.set(key, `${holder.kind} ${slot.path}`);
  return entry.handle;
}

function newHandle(known: WeakMap<object, HeldHandle>, instance: ResourceInstance, log: () => Logger): HeldHandle {
  const slots = new Map<string, string>();
  const binding: DispatchBinding = { target: { instance, undeclaredReads: new Set() } };
  const entry = { handle: createHandle(binding, slots, log), binding, slots };
  known.set(instance, entry);
  return entry;
}

/** From here on every handle of `previous` stands for `next`, whose record of
 *  undeclared reads starts empty — to anyone but `leaving`, the generation
 *  `previous` finishes in. */
export function repointHandles(previous: ResourceInstance, next: ResourceInstance, leaving?: OutgoingGeneration): void {
  if (previous === next) return;
  for (const known of Object.values(handles)) {
    const entry = known.get(previous);
    if (!entry) continue;
    const { binding } = entry;
    if (leaving) {
      const before = { generation: leaving, target: binding.target };
      binding.superseded = [...(binding.superseded ?? []), before];
      leaving.onEnded(() => {
        const rest = binding.superseded!.filter((each) => each !== before);
        if (rest.length > 0) binding.superseded = rest;
        else delete binding.superseded;
      });
    }
    // What was read of it as it was built stays read.
    binding.target = binding.beside?.target.instance === next ? binding.beside.target : { instance: next, undeclaredReads: new Set() };
    delete binding.withdrawn;
    known.set(next, entry);
  }
}

/** Every access through a handle of `instance` is refused as cancelled, until
 *  the handle is repointed. */
export function withdrawHandles(instance: ResourceInstance, reason: string): void {
  for (const known of Object.values(handles)) {
    const entry = known.get(instance);
    // One already standing for a replacement is not the instance's any more.
    if (entry?.binding.target.instance === instance) entry.binding.withdrawn = reason;
  }
}
