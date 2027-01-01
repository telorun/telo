# Changelog

## 0.6.1 - 2026-12-31
### Fixed
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.6.0 - 2026-12-29
### Added
* A step's `retry:` raises a store's `ERR_…_STORE_INCONSISTENT` at once, since calling again fails the same way.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-13
### Added
* Authz.Permissions, Authz.DeclaredRoles, Authz.DeclaredAssignments and Authz.RbacPolicy decide a request from permissions, roles and assignments written in the manifest, keyed by issuer and subject and never from the roles a token asserts; a mistyped permission, role or literal action fails telo check. Authz.Authorize checks an action inside a handler, Authz.GetEffectivePermissions lists what a caller holds, Authz.CelPolicy gains rbac and the rule root effective, and the @telorun/authz code specifier carries the role and assignment lookup contracts.
* Role and assignment stores: `Authz.RoleStore` and `Authz.AssignmentStore` abstracts with the operations `CreateRole`, `GetRole`, `ListRoles`, `UpdateRole`, `DeleteRole`, `Assign`, `Unassign` and `ListAssignments`, the `Authz.Role`, `Authz.Actor` and `Authz.Assignment` shapes, and the store contracts in `@telorun/authz`. Role writes and `Assign` are bounded by what the administrator holds under the policy; `AUTHZ_PERMISSIONS_MISMATCH` and `AUTHZ_STORE_OUTSIDE_POLICY` refuse a miswired store at check.

## 0.2.1 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.0 - 2026-11-06
### Added
* New module: authorization policies with ordered CEL rules over the caller, action, resource and context; the first matching rule decides, an unmatched action is denied, and a denial can name the scopes the caller lacks.
