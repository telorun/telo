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
* identity is now the lookup, store and verifier split. Added Identity.UserLookup and Identity.UserStore abstracts, the Identity.User shape, Identity.PasswordVerifier (ordered lookups and a hasher, an Auth.PasswordVerifier), the operations CreateUser, GetUser, ListUsers, UpdateUser, SetPassword and DeleteUser, the @telorun/identity code specifier carrying the lookup and store method contract, and ERR_IDENTITY_* codes. Breaking: Identity.DeclaredUsers is now a Telo.Provider extending Identity.UserLookup, no longer an invocable password verifier; it loses hasher, roles and scopes, and its keys must be in the normal form of Auth.normalizeIdentifier (IDENTITY_IDENTIFIER_NOT_NORMALIZED). Wrap declared users in an Identity.PasswordVerifier that holds the hasher, and assign roles with Authz.DeclaredAssignments.
* Identity.MemoryUserStore is a user store held in memory: one process, lost at exit, each replica holding its own users, for development, tests and single-instance applications. identity runs the user store contract suite against it.

## 0.2.1 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.0 - 2026-11-06
### Added
* New module: Identity.DeclaredUsers, an Auth.PasswordVerifier over users written in the manifest with password hashes from secrets, checked through Crypto.PasswordHash. An unknown identifier is verified against a dummy hash so it takes as long as a wrong password.
