import type { InvitationListing } from "@telorun/identity";
import { realmOperation } from "./realm-operation.js";

/** Accounts.ListInvitations — the people invited who have not accepted yet, expired invitations included. */
export const create = realmOperation(
  "ListInvitations",
  ["administration", "invitations"],
  async ({ blocks, invokeCtx }, listing: Omit<InvitationListing, "at">) => blocks.invitations.pending.list(listing, invokeCtx),
);

export function register(): void {}
