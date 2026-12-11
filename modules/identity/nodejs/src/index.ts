// The user lookup and store interfaces; recognised by shape, never by class.
export type {
  CreateUserRequest,
  ListUsersRequest,
  LookedUpUser,
  StoredUser,
  UpdateUserRequest,
  UserLookup,
  UserStore,
} from "./user-contract.js";
export { isUserLookup, isUserStore } from "./user-contract.js";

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
