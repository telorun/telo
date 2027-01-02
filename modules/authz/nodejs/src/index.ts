// The lookup interfaces a store implements; recognised by shape, never by class.
export type { AssignmentLookup, DeclaredRole, RoleGrant, RoleLookup, Subject } from "./lookup-contract.js";
export { isAssignmentLookup, isRoleLookup } from "./lookup-contract.js";
// What a policy instance answers: a caller's effective set, its lookups and its roles.
export type { AdministeredPolicy, EffectiveReader, EffectiveSet } from "./effective-permissions.js";
export { isAdministeredPolicy, isEffectiveReader } from "./effective-permissions.js";
export type { PolicyRole } from "./role-listing.js";
export type { DeclaredPermission, PermissionCatalog } from "./permission-catalog.js";
export { isPermissionCatalog } from "./permission-catalog.js";
// The store interfaces a role or assignment store implements; recognised by methods.
export type { Actor, RoleStore, StoredRole } from "./role-store-contract.js";
export { isRoleStore } from "./role-store-contract.js";
export type { AssignmentFilter, AssignmentStore, StoredAssignment } from "./assignment-store-contract.js";
export { isAssignmentStore } from "./assignment-store-contract.js";

// Controller entry points, one per kind, selected by PURL fragment.
export * as CelPolicyController from "./cel-policy-controller.js";
export * as PermissionsController from "./permissions-controller.js";
export * as DeclaredRolesController from "./declared-roles-controller.js";
export * as DeclaredAssignmentsController from "./declared-assignments-controller.js";
export * as RbacPolicyController from "./rbac-policy-controller.js";
export * as AuthorizeController from "./authorize-controller.js";
export * as GetEffectivePermissionsController from "./get-effective-permissions-controller.js";
export * as CreateRoleController from "./create-role-controller.js";
export * as GetRoleController from "./get-role-controller.js";
export * as UpdateRoleController from "./update-role-controller.js";
export * as DeleteRoleController from "./delete-role-controller.js";
export * as ListRolesController from "./list-roles-controller.js";
export * as AssignController from "./assign-controller.js";
export * as UnassignController from "./unassign-controller.js";
export * as ListAssignmentsController from "./list-assignments-controller.js";
export * as ListAssignableRolesController from "./list-assignable-roles-controller.js";
