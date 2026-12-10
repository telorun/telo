# Lookups and stores

Users come from a **lookup**: something that, given a normalized identifier, answers the user's subject, password hash (or none), whether it is disabled and its claims, or that there is no such user.

| Kind | What it is |
| --- | --- |
| `Identity.UserLookup` | The abstract provider that finds a user. |
| `Identity.DeclaredUsers` | A lookup over users written in the manifest ([declared users](./declared-users.md)). |
| `Identity.UserStore` | A lookup whose users can also be created, read, listed, changed and deleted ([operations](./operations.md)). A database engine module provides one. |
| `Identity.MemoryUserStore` | A store held in this process's memory: lost at exit, each replica holding its own users; for development, tests and single-instance applications ([store contract](./store-contract.md#identitymemoryuserstore)). |

`Identity.PasswordVerifier` takes an ordered list of lookups ([verifier](./verifier.md)). This module's own store, `Identity.MemoryUserStore`, keeps users in memory; a durable backend extends `Identity.UserStore` and implements the [store contract](./store-contract.md), which a backend in another repository can do with no dependency on this module's code.

Lookups and stores keep users and answer outcomes. The verifier and the operations own every error code and every security behaviour, so two backends cannot disagree about a password check.
