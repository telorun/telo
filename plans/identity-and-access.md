---
status: approved
priority: medium
depends-on: [2026-12-30-accounts-and-sign-in.md, 2026-12-31-provider-sign-in.md]
packages: [modules/identity, modules/accounts, modules/accounts-ui, modules/federation, modules/protection, modules/authz, modules/oauth-client]
---

# Identity & access — roadmap

## Problem

The inbound seam — the `auth` contracts, `authentication:` / `authorization:` on mounts, and
the bearer, API-key, Basic and session verifiers — exists, and so do stored users and roles.
Accounts and their screens are the accounts plan (`2026-12-30-accounts-and-sign-in.md`), and
OpenID Connect sign-in the provider plan (`2026-12-31-provider-sign-in.md`). Everything past
them is absent: strong factors,
organizations, an authorization server and enterprise protocols. An application that needs any
of these has to leave Telo.

The target is the whole identity-and-access surface a hosted identity platform offers — every
authentication method, and everything around it: users, credentials, sessions, organizations,
members, clients, APIs, roles, policies, consents, audit — delivered as modules an application
composes by import.

## Constraints

None.

## Principles

- **One inbound seam, mirroring the outbound one.** `Http.Credential` says "request in → auth
  material out". Inbound is the inverse: an `Auth.Verifier` takes a credential *presentation*
  and returns an `Auth.Principal` or a refusal. Presentations are transport-neutral (a bearer
  token is the same over HTTP, MCP, WebSocket or gRPC metadata), so a verifier never sees a
  `request`; the transport extracts.
- **Contracts are abstracts; every backend is a module.** A user store, a session store, a
  policy engine, a connection type is an abstract with at least one shipped backend, so an
  application picks by import.
- **Composable by import, not by flag.** An application without organizations never imports
  `organization`; `Auth.Principal.org` is null. An application with one client declares it in
  the manifest; one whose customers register clients keeps them as rows. Everything a tenant
  configures — clients, connections, organizations, roles — exists in BOTH forms, manifest-
  declared and store-backed, because self-service SSO means a customer admin creates a SAML
  connection at runtime. The manifest declares which connection TYPES exist and which store
  holds their instances; the rows are the connections.
- **Secure by default, statically checked.** Once a mount declares `authentication:`, every
  route under it is protected unless it says `anonymous: allow`, and `telo check` refuses a
  mount left without `authentication:` beside one that has it. Every token, password and secret slot carries
  `x-telo-sensitive`, so auth material never rides the debug wire.
- **Reuse what exists.** Sessions, pending records, denylists, consents → `KvStore.Store`;
  users, organizations, roles, clients → `Sql.Schema` declarative tables; lockout and
  throttling → `rate-limit`; key rotation and session sweep → `scheduler`; invitation and
  verification waits → `durable`; every auth event → the logging pipeline plus an audit table.
- **Login-pipeline extensibility is the step grammar.** What a hosted platform calls actions,
  rules or hooks (pre-registration, post-login, custom claims) are `onSignup:` / `onLogin:` /
  `onTokenIssue:` step bodies on the login kinds — declared, statically checked, no code.
- **The seam lives on the mount.** `authentication:` and `authorization:` are declared on
  `Http.Server.mounts[]`, with a per-route override on `Http.Api.routes[]`. Declaring them on
  the mount covers every `Telo.Mount` — `Mcp.HttpEndpoint`, `Http.Static`, a third-party
  mount — with no per-kind knowledge, and is what makes secure-by-default a checkable
  property rather than a convention. A wrapping guard mount and handler-level composition were
  rejected: neither gives the analyzer a fact to check.
- **One contracts module.** `auth` holds both the principal and the policy contract; splitting
  authentication from authorization would put the one type both halves share on a boundary.

## Phase 2 — first-party identity

| Module | Scope |
| --- | --- |
| `identity` (`Identity`), `identity-sql` | Grows beside the user record and search, which the accounts plan ships, and the external identities of the provider plan. Profile metadata (`userMetadata` / `appMetadata`, last login); phone identifiers and their verification; password history and breach check (HIBP range API); import / export as NDJSON; GDPR export and erasure; lazy migration from a legacy store on first login |
| `identity-external` | Bring-your-own user store: `lookup:` and `verify:` step bodies against any system — the platform "custom database script" as declarative steps, statically checked |
| `passwordless` | Magic-link login and email / SMS OTP login over `one-time`'s links and codes (single-use, TTL, bound to the requesting browser, which `one-time` provides), as further blocks of `Accounts.Realm`; phone verification |
| `protection` | Grows beside `Protection.PasswordThrottle`, which ships with the seam. Suspicious-IP throttling (per-client lockout is the mount's `authentication.throttle`); breached-password refusal; `Captcha.Verify` abstract with Turnstile / reCAPTCHA / hCaptcha backends; IP and email-domain allow / deny lists; disposable-domain list; new-device and new-location signals consumed by MFA policy |
| `audit` | Append-only auth events (login success and failure with reason, MFA, token issued and revoked, consent, administrative action, session revocation) with actor, target, IP and user agent; an audit table plus a `Telo.Sink` so events stream through the logging pipeline; retention; a query API |
| Login hooks | `onSignup:` / `onLogin:` / `onTokenIssue:` step bodies on the login kinds |

**Verify:** one audit row per sign-in attempt; a magic link signs in exactly once and only in the
browser that asked for it.

## Phase 3 — federation and strong authentication

| Module | Scope |
| --- | --- |
| `federation` (`Federation`) | Grows beside `Federation.OpenIdProvider`, which the provider plan ships. OAuth 2 providers without OpenID Connect (userinfo mapping); presets as data (Apple with its client-secret JWT, GitHub, Microsoft / Entra, Facebook, LinkedIn, X, Discord, GitLab, Slack); identifier-first login and home-realm routing by email domain; connections as rows |
| `webauthn` (`WebAuthn`) | Passkeys / FIDO2 registration and assertion; credential store (counter, backup flags, transports); discoverable / usernameless login; attestation policy; usable as primary factor and as MFA factor |
| `mfa` (`Mfa`) | TOTP / HOTP (RFC 6238 / 4226, provisioning URI); recovery codes; email / SMS OTP; WebAuthn factor; push abstract (vendor adapters later); policy — always, per organization, adaptive on `protection` signals; step-up through `acr_values` and `amr` on the principal, with policies requiring `mfa` in `amr`; trusted-device cookie; factor management |

**Verify:** a provider without OpenID Connect signs a user in; a passkey signs in without a
password; a policy demanding MFA rejects a session that has none.

## Phase 4 — authorization, organizations, administration

| Module | Scope |
| --- | --- |
| `authz` (`Authz`) | Grows beside the role sources, assignment sources and stores, `Authz.RbacPolicy` and `Authz.Authorize`, which the RBAC plan ships. Roles kept as rows (a role store under `Authz.RoleSource`); permissions per API / resource server; assignments to organization members; a permissions claim in tokens; row-level filters for `sql-repository` |
| `authz-rebac` | Relation tuples with a schema (`viewer: user or editor`); check, expand, list-objects — the fine-grained-authorization equivalent |
| `authz-opa`, `authz-cedar` | `Auth.Policy` over an external engine through `http-client` |
| `organization` (`Organization`) | Organizations, members, member roles, invitations (over the accounts plan's invitation flow), organization-scoped connections (which login methods an organization allows; enterprise connection rows are self-service SSO), organization picker and domain routing at login, `org_id` and organization claims in tokens, branding data. Optional import |
| `accounts`, `accounts-ui` — administration | Grow beside the user administration the accounts plan ships: organizations, clients, connections and audit; delegated administration (organization admins scoped by `authz`); audited, time-boxed impersonation carried as an `act` claim. Screens follow in phase 7 |
| `accounts`, `accounts-ui` — self-service | Grow beside the profile, password and session pages the accounts plan ships, and the connected providers of the provider plan: factors, connected applications and consents, data export and deletion. Screens follow in phase 7 |

**Verify:** two organizations, one user in both with different roles; a CEL policy and a ReBAC
check answer the same question identically. Example application: *B2B SaaS with organizations,
SSO and RBAC*.

## Phase 5 — the authorization server and OpenID provider

`oauth-server` (`OAuthServer`), the role `oauth-client`'s plan reserved the name for.

- **Clients** (manifest or rows): public / confidential, exact redirect URIs, allowed grants,
  authentication methods (`client_secret_basic`, `client_secret_post`, `private_key_jwt`,
  `tls_client_auth`, `none`), first-party consent skip, token lifetimes, allowed origins,
  logout URIs. **Resource servers**: audience, scopes, `jwt | opaque`, signing algorithm,
  RBAC in the token. **Client grants**: which client may call which API with which scopes.
- **Grants**: authorization code with PKCE (S256 required for public clients); refresh with
  rotation and reuse detection revoking the family; client credentials; device (RFC 8628);
  token exchange (RFC 8693); JWT bearer assertion (RFC 7523); CIBA over `mfa` push. Implicit
  and resource-owner password are deliberately absent (OAuth 2.1).
- **Endpoints**: authorize, token, introspect (RFC 7662), revoke (RFC 7009), userinfo, jwks,
  discovery (`openid-configuration` and `oauth-authorization-server`), device authorization,
  pushed authorization requests (RFC 9126), dynamic client registration (RFC 7591 / 7592,
  optional and protectable), end-session with back-channel (logout token) and front-channel
  logout.
- **OIDC core**: ID token, nonce, `prompt` / `max_age` / `login_hint` / `acr_values` /
  `claims`, standard claims from `identity`, `org_id` from `organization`.
- **Advanced profiles**: DPoP (RFC 9449), mTLS-bound tokens (RFC 8705), resource indicators
  (RFC 8707), rich authorization requests (RFC 9396), JWT-secured authorization requests
  (RFC 9101), issuer identification (RFC 9207); **FAPI 2.0** as one preset.
- Consent (stored per client and scope, with scope descriptions); key rotation through `jose`
  under `scheduler`; a headless authentication API for embedded and SPA login.

**Verify:** the OpenID Foundation conformance suite (Basic OP, then FAPI 2.0); this repo's
`oauth-client` is the first relying party. Example applications: *standalone identity provider
serving other applications*; *MCP server protected by its own authorization server*.

## Phase 6 — enterprise and machine identity

| Module | Scope |
| --- | --- |
| `saml` (`Saml`) | Service provider: SP- and IdP-initiated, redirect and POST bindings, metadata, XML-DSig verification, encrypted assertions, single logout, attribute → principal mapping; connections as rows for organization self-service. Identity provider role afterwards, for applications that only speak SAML |
| `ldap` (`Ldap`) | Bind verification as an `Auth.PasswordVerifier`, search, group → role mapping, Active Directory, StartTLS |
| `auth-mtls` | Client-certificate verification (chain to trusted CAs, CRL / OCSP optional), SAN → principal, SPIFFE SVIDs (X.509 and JWT), workload identity federation |
| `scim` (`Scim`) | SCIM 2.0 server (RFC 7643 / 7644): Users, Groups, filter grammar, PATCH, bulk; mapped onto `identity` and `organization`; outbound provisioning client afterwards |
| `auth-negotiate` | Kerberos / SPNEGO — a native dependency, shipped as an env-missing candidate; last and best-effort |

## Phase 7 — screens and production hardening

- **Screens** added to `accounts-ui`: MFA, consent, device code and organization picker on the
  sign-in side; organizations, clients, connections and audit on the administration side; factors,
  connected applications and data export on the account side. Branding through variables.
- Horizontal scale: no in-process state anywhere, every store an abstract; key rotation and
  session sweep under `scheduler`; i18n of pages and messages.
- A threat-model document per module; a security review of every verifier's failure mode
  (fail closed, constant time); load tests on the token and session paths.
- Documentation and hub descriptions per module; the authoring-agent primer updated with the
  seam and the profiles; the example applications kept as tests.

## Verification across the whole roadmap

Each phase ends with a manifest test suite per module, the phase's example application under
`examples/`, and `telo check` clean on every example. The two external oracles are the OpenID
conformance suite for phase 5 and a passing FAPI 2.0 profile after it. A phase is not done
while its example application needs a `JS.Script`.
