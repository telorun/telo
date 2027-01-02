import type { Actor, AdministeredPolicy } from "@telorun/authz";
import { InvokeError, type InvokeContext } from "@telorun/sdk";

export function actorOf(by: Actor): Actor {
  return { issuer: by.issuer ?? null, subject: by.subject };
}

/** Refuses an actor disabling or deleting themselves, before anything is written. */
export function refuseSelfLockout(describe: string, by: Actor, subject: string): void {
  if ((by.issuer ?? null) !== null || by.subject !== subject) return;
  throw new InvokeError(
    "ERR_ACCOUNTS_SELF_LOCKOUT",
    `${describe}: nobody disables or deletes their own account. Nothing was changed.`,
  );
}

/**
 * The bound on administration: nobody changes the account of somebody holding a
 * permission they lack, both resolved by the realm's policy.
 */
export async function refuseBeyondActor(
  describe: string,
  policy: AdministeredPolicy,
  by: Actor,
  subject: string,
  invokeCtx?: InvokeContext,
): Promise<void> {
  const { permissions } = await policy.effectiveOf({ issuer: null, subject }, invokeCtx);
  if (permissions.length === 0) return;
  const held = new Set((await policy.effectiveOf(actorOf(by), invokeCtx)).permissions);
  const lacking = permissions.filter((permission) => !held.has(permission));
  if (lacking.length === 0) return;
  throw new InvokeError(
    "ERR_ACCOUNTS_PERMISSION_NOT_HELD",
    `${describe}: the person holds ${lacking.map((p) => `"${p}"`).join(", ")}, which the actor does not. Nothing was changed.`,
    { permissions: lacking },
  );
}
