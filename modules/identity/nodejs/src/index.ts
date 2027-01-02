// The user lookup and store interfaces; recognised by shape, never by class.
export type {
  CreateUserRequest,
  ListUsersRequest,
  LookedUpUser,
  StoredUser,
  UpdateUserRequest,
  UserLookup,
  UserSort,
  UserStore,
} from "./user-contract.js";
export {
  ERR_IDENTITY_STORE_ABI_UNSUPPORTED,
  isUserLookup,
  isUserStore,
  resolveUserStore,
  USER_STORE_ABI,
} from "./user-contract.js";

// The invitation store interface and its reader.
export type {
  InvitationKey,
  RealmInvitationKey,
  InvitationSender,
  InvitationSort,
  InvitationStore,
  ListInvitationsRequest,
  SaveInvitationRequest,
  StoredInvitation,
} from "./invitation-contract.js";
export { INVITATION_STORE_ABI, resolveInvitationStore } from "./invitation-contract.js";
export { StoredInvitations } from "./stored-invitations.js";
export type { InvitationListing, SentInvitation } from "./stored-invitations.js";
// A store read and written by what a person typed, its failures raised under identity's codes.
export { StoredUsers } from "./stored-users.js";
// Whether a text can be an identifier at all, as the operations' input contracts judge it.
export { isValidIdentifier } from "./identifier-validity.js";

// The folded form of a searched text, for a store filling rows it already holds.
export { foldForSearch } from "./search-fold.js";

// Controller entry points, one per kind, selected by PURL fragment.
export * as DeclaredUsersController from "./declared-users-controller.js";
export * as PasswordVerifierController from "./verifier-controller.js";
export * as CreateUserController from "./create-user-controller.js";
export * as GetUserController from "./get-user-controller.js";
export * as ListUsersController from "./list-users-controller.js";
export * as UpdateUserController from "./update-user-controller.js";
export * as SetPasswordController from "./set-password-controller.js";
export * as DeleteUserController from "./delete-user-controller.js";
export * as MemoryUserStoreController from "./memory-user-store-controller.js";
export * as MemoryInvitationStoreController from "./memory-invitation-store-controller.js";
