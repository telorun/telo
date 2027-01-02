import { isCelTimestamp } from "@telorun/sdk";
import type { StoredUser } from "./user-contract.js";

/** Whether a store's answer is a user its contract allows. */
export function isStoredUser(value: unknown): value is StoredUser {
  if (typeof value !== "object" || value === null) return false;
  const user = value as Record<string, unknown>;
  return (
    typeof user.subject === "string" &&
    typeof user.identifier === "string" &&
    (user.name === null || typeof user.name === "string") &&
    (user.emailVerifiedAt === null || isCelTimestamp(user.emailVerifiedAt)) &&
    (user.passwordHash === null || typeof user.passwordHash === "string") &&
    typeof user.claims === "object" &&
    user.claims !== null &&
    !Array.isArray(user.claims) &&
    (user.disabledAt === null || isCelTimestamp(user.disabledAt)) &&
    isCelTimestamp(user.createdAt) &&
    isCelTimestamp(user.updatedAt)
  );
}
