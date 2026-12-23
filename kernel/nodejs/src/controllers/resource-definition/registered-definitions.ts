import type { ResourceContext } from "@telorun/sdk";
import { policyFingerprint, type ControllerPolicy } from "../../runtime-registry.js";

type DeclaredKind = { metadata?: { name?: unknown; source?: unknown } };

/**
 * Which kinds one load has registered, by the file that declared them and the
 * controller policy they were registered under.
 *
 * A library imported from many places brings the same `Telo.Definition` with
 * every isolated import, and creating each copy re-validates, re-stamps and
 * re-registers what is already there. So an import skips a definition this
 * record already holds. The policy is part of the key because a kind's controller
 * is registered per policy: an import asking for another runtime still registers
 * its own.
 *
 * An entry lives as long as the resource that recorded it: that resource's
 * `init()` inverse forgets it, and never one another resource recorded since.
 */
export class RegisteredDefinitions {
  private readonly owners = new Map<string, object>();

  record(definition: DeclaredKind, policy: ControllerPolicy | undefined, owner: object): void {
    const key = keyOf(definition, policy);
    if (!key) return;
    this.owners.set(key, owner);
    recordedUnder.set(owner, key);
  }

  has(definition: DeclaredKind, policy: ControllerPolicy | undefined): boolean {
    const key = keyOf(definition, policy);
    return key !== undefined && this.owners.has(key);
  }

  forget(owner: object): void {
    const key = recordedUnder.get(owner);
    if (key !== undefined && this.owners.get(key) === owner) this.owners.delete(key);
  }

  /** Take over what `running` holds, save every entry of a definition `replaced` holds. */
  carry(running: RegisteredDefinitions, replaced: (definition: { readonly source: string; readonly name: string }) => boolean): void {
    this.owners.clear();
    for (const [key, owner] of running.owners) {
      const [source, name] = key.split("\0") as [string, string];
      if (!replaced({ source, name })) this.owners.set(key, owner);
    }
  }
}

/** What each owner recorded its definition under, whichever file holds it now. */
const recordedUnder = new WeakMap<object, string>();

function keyOf(definition: DeclaredKind, policy: ControllerPolicy | undefined): string | undefined {
  const { name, source } = definition.metadata ?? {};
  if (typeof name !== "string" || typeof source !== "string") return undefined;
  return `${source}\0${name}\0${policyFingerprint(policy)}`;
}

/** The kinds the load `ctx` works for has registered. Kernel-only, so off the SDK's context. */
export function registeredIn(ctx: ResourceContext): RegisteredDefinitions {
  return (ctx as unknown as { registeredDefinitions(): RegisteredDefinitions }).registeredDefinitions();
}
