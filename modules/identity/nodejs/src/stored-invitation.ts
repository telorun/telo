import { isCelTimestamp } from "@telorun/sdk";
import type { StoredInvitation } from "./invitation-contract.js";

/** Whether a store's answer is an invitation its contract allows. */
export function isStoredInvitation(value: unknown): value is StoredInvitation {
  if (typeof value !== "object" || value === null) return false;
  const invitation = value as Record<string, unknown>;
  const by = invitation.invitedBy as Record<string, unknown> | null | undefined;
  return (
    typeof invitation.realm === "string" &&
    typeof invitation.id === "string" &&
    typeof invitation.email === "string" &&
    (invitation.name === null || typeof invitation.name === "string") &&
    typeof invitation.tokenDigest === "string" &&
    typeof by === "object" &&
    by !== null &&
    (by.issuer === null || typeof by.issuer === "string") &&
    typeof by.subject === "string" &&
    isCelTimestamp(invitation.createdAt) &&
    isCelTimestamp(invitation.sentAt) &&
    isCelTimestamp(invitation.expiresAt)
  );
}
