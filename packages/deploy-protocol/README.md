# @telorun/deploy-protocol

The contract between a deploy client and a **control plane**: how an application is put into an environment and kept running there. A client is the `telo` CLI, an editor, or anything else; a control plane is one you host, Telo Cloud, or any host that serves this protocol. Every client works with every host.

This README is the normative specification of generation 1. [`deploy-protocol-schema.json`](./deploy-protocol-schema.json) holds every request and response body, the request table and the codes; the tables below are rendered from it. [`conformance/`](./conformance/README.md) holds the vectors. The package has no runtime dependency, and everything but its test hosts runs in a browser.

"Must", "may" and "never" bind both sides. Out of scope, specified elsewhere: the contents of an application archive and its digest (`@telorun/application-archive`), the signature of a telo release (`@telorun/release-signature`), the commands a telo release builds and prepares with (Telo's deploy contract), and what a control plane and its agents say to each other.

## 1. Vocabulary

| Word | Meaning |
| --- | --- |
| **control plane**, **host** | what serves this protocol at an address |
| **project** | holds stages and apps |
| **stage** | `staging`, `production`: where apps run, in an order, on a placement |
| **app** | an application of the project |
| **environment** | one app in one stage; a client shows the app and the stage, never the word |
| **deployment** | one attempt to make an environment run a version |
| **placement**, **target** | where a stage's environments run; a target is an enrolled machine or cluster |
| **variables** | the values an application reads from its environment, secret ones included |

A project, stage or app is addressed by its id or its **slug**. A slug holds no `_` and so is never an id.

## 2. Addresses and discovery

A control plane has one **address**: `https://host[:port][/path]`, `http` only where the host is the machine itself (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`). One spelling is used everywhere: lowercase host, no default port, no credentials, query, fragment, dot segment, empty path segment or trailing slash. Paths are compared exactly. An account of a hosted platform is the path of its address. `@telorun/service-address` (crate `telorun-service-address`) implements this rule, and the protocol's packages export its `normalizeAddress`, `sameAddress` and `InvalidAddressError`.

`GET /.well-known/telo-deploy`, the segment inserted **before** the address's path (RFC 8615, as RFC 9728 does it): `https://console.telo.cloud/acme` is discovered at `https://console.telo.cloud/.well-known/telo-deploy/acme`. No credential is sent. The answer is `Discovery`:

- `address` must equal the address asked. A client that finds another refuses the host and sends it nothing (`ERR_DEPLOY_CONTROL_PLANE_MISMATCH` in the CLI).
- `generations[].url` must be of the address's origin, else the host is refused (`ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED`), as is an answer that is no `Discovery`. Every path below is relative to it. A client uses the highest generation both know; with none it refuses (`ERR_DEPLOY_PROTOCOL_UNSUPPORTED`).
- `features` and `versionTypes` say what the host serves (§4). `archives` is advertised exactly when `versionTypes` holds `archive`; `source` is advertised only with `archives`, whose routes carry source archives too.
- `runner`, present exactly when `features` holds `sessions`, is where the host serves the runner protocol (`@telorun/runner-protocol`): editor sessions, under the same accounts, so a client needs one address for deploying and editing. It is of the address's origin and ends in `/`. A target takes sessions while its capability `sessions` is available and `Target.sessions.max` is above its running ones; every target starts at `max` 0, so an administrator turns sessions on per target with `updateTarget`'s `sessions`, and lowering `max` stops none.
- A redirect is never followed, by discovery or by any request.

## 3. Credentials

### 3.1 Obtaining one

`authorization` lists ways by `type`, in the host's order; a client takes the first it can use and skips types it does not know.

| `type` | Members | How |
| --- | --- | --- |
| `token` | none | the client holds a deploy token |
| `sign-in-code` | `url` | `POST { code }` (`SignInCodeExchange`) → 200 `IssuedToken`. A code is made on the host, works once, for 15 minutes; one that is used, old or unknown is 401 `unauthorized`. |
| `id-token` | `url` | `POST { token }` (`IdTokenExchange`), an OpenID Connect identity token, one of whose `aud` values is the host's address (compared after §2's normalization) → 200 `IssuedToken`, short-lived. No trust that matches is 401 `unauthorized`. |
| `oauth` | `issuer`, `clientId`, `resource`, `scopes` | authorization code with PKCE, or a device code, at `issuer` for `resource`; the access token is sent as the server bound it (`Bearer`, or `DPoP` with a proof per request, RFC 9449). A host that is its own `issuer` is §3.4's authorization server. |

**A client per program.** A host may list one `oauth` entry per client, `telo-cli` first and then `studio`. The `telo` CLI takes `telo-cli`; an editor, in a browser or packaged for the desktop, takes `studio`; where its entry is not listed, each takes the first. A kept sign-in is looked for under that entry alone. A host with `members` lists its `oauth` entries before `sign-in-code` and `token`: a client takes the first way it can use, and only an account can be a member.

Both `url`s are of the address's origin. The exchanges take no credential and no `Idempotency-Key`: they answer a secret once. **A client sends an identity token only to a host whose address one of its `aud` values names**, as it sends a deploy token only to its own address (§3.2).

### 3.2 Tokens

`<prefix><base64url>`: the unpadded base64url of the UTF-8 JSON object `{ "address", "ca"?, "secret" }`, members in that order.

| Prefix | Kind | For |
| --- | --- | --- |
| `tdt_` | deploy token | every request below |
| `tet_` | enrollment token | an agent enrolling at a target; single-use, 15 minutes |
| `tsc_` | sign-in code | the exchange of §3.1, and the host's sign-in page (§3.4) |
| `tin_` | set-password invite | the host's sign-in page alone, as `/sign-in?invite=`; single-use, 15 minutes |
| `trt_` | refresh token | the host's token and revocation endpoints alone (§3.4), never as `Authorization`: `Bearer trt_…` is 401 `unauthorized` |
| `tpi_` | project invitation | `readInvitation` and `acceptInvitation` alone, in their bodies (§3.5); works once, for 7 days |

- `address` is the one host the token is for, normalized. `ca` is the lowercase hex SHA-256 of that host's CA certificate (DER), for a host no public CA vouches for: a client pins it for that host, and trusts it for nothing else. `secret` is 32 random bytes, unpadded base64url.
- **A client holding a `ca` makes a root of it before it sends anything.** It fetches `GET /.well-known/telo-ca.pem` at the address's origin, verifying nothing and sending no credential: a PEM file of at most 64 KiB. It takes the one certificate in it whose SHA-256 (DER) is `ca` as its only root, and only then connects with the credential, the host's name and the certificate's times verified as ever. A file that holds no such certificate, or cannot be had, is a host that cannot be verified, and it is sent nothing. A host whose tokens carry no `ca` answers 404.
- A reader refuses anything else: padding, another alphabet, text that is cut short, an address that is not normalized, a wrong length. Members it does not know are ignored. No message quotes a token.
- A deploy token is sent whole, as `Authorization: Bearer <token>`. **A token whose `address` is not the host's is never sent to it**, whatever a file or a flag says — a refresh token whose `address` is not its issuer's included. A host keeps only a SHA-256 of `secret`.
- A deploy token stops working at its end, after 90 days unused, or when it is revoked, whichever comes first. Every other kind as a credential is 401 `unauthorized`.
- A variable may hold several tokens, separated by whitespace, one per kind and address; each is sent only to its own.

### 3.3 Roles and limits

`viewer` < `deployer` < `admin`. The request table names the least role of each request.

| | `viewer` | `deployer` | `admin` |
| --- | --- | --- | --- |
| read projects, stages, apps, environments, deployments, events, values without secrets, addresses, domains, volumes, members | yes | yes | yes |
| deploy, promote, roll back, redeploy, restart, cancel, scale, suspend, resume; write variables, needs, addresses, domains, volumes, resources; create and change an app or put it into a stage; read logs and archives, upload archives | no | yes | yes |
| create, change, move and delete projects and stages; delete apps and environments, restore them, delete and move volumes; add, change and remove members; make, list and revoke invitations | no | no | yes |
| targets, base domains, tokens, trusts, audit, default placement | no | no | yes, of the host |

- **Sources.** What gives a caller a role in a project is a **source**: the role the credential itself has, and the account's membership of the project (§3.5). Where a host takes the first from is its own matter. Each source is a role and, optionally, a list of projects and a list of stages that limit it.
- **Limits.** A source with a stage list is a viewer in every other stage and unchanged where it is a `viewer`. In a project as a whole it is at most `deployer`, and that only where the list names a stage of that project; a list that names none of them, an empty one included, leaves a viewer. A source may also be limited to projects: it gives nothing in any other, and where no source gives a role the project does not exist for the caller (404 `not_found`, null in `lookup`, absent in lists). A limit names what is there: an id in `stages` that is no stage of the project (`addMember`, `updateMember`, `createInvitation`), or no stage of the host's, or of none of the `projects` named with it (`createToken`, `createTrust`), is 422 `validation_failed` at `/body/stages/<i>`, and one in their `projects` that is no project at `/body/projects/<i>`; nothing is changed. In a project's requests an unknown id, a deleted stage's and another project's are answered alike.
- **Protected stages.** A request marked † is judged with the stage's protection: a `deployer` source with no stage list is a viewer there, and one whose list names the stage is a deployer. A protected stage is never a default.
- **The highest role in each place.** In each stage, and in the project as a whole, the caller's role is the highest that one source alone gives there. Two limited sources never add up to more than either gives in that place. `effectiveRole` of both twins is this rule, held by `conformance/roles.json`. It takes every source with its limits as they are, and the place: a stage with its project and protection, or a project with the ids of its stages. A host calls it, narrows no limit itself and writes no copy.
- **The stage's role** is what judges a request on an environment or a deployment in it, and what `Stage.role` says. **The project's** judges the rest, requests on a stage itself included, and is `Project.role`: creating and changing apps and storing archives take `deployer` of it; stages, members, invitations, settings and deletion take `admin`, which no source with a stage list is there.
- **A refusal** is 403 `insufficient_role`. `requiredRole` is the role in the project or the stage that may, and `stageId` names the stage where the role would do but for a limit or the protection, null otherwise. Where only the protection stands against a `deployer` with no stage list, `requiredRole` is `admin`. Where no role in a project decides, `requiredRole` is null and `detail` says who may: a request of the host, `createProject` and `listProjectPlacements`.
- **Of the host.** A request marked so takes a credential whose own role is `admin`, limited to nothing; no membership gives it. On a host with accounts it takes whatever the account's own permissions say. A host may refuse a client's credential (§3.1) these requests, and nothing else: `Access.role` is not lowered by it, and `Access.canCreateProjects` is judged by the account.
- **Who may create projects.** `createProject` and `listProjectPlacements` have a scope of their own, `project-creation`: whoever `Access.canCreateProjects` is true for, and an `admin` limited to nothing where a host does not send it. `removeMember` has `project-or-self`: the `admin` of the project, or any member where the account in the path is their own; a deploy token is never "self". **A host refuses a request whose scope it does not know**, with `insufficient_role` and a null `requiredRole`.
- **Requests that name no project** take any credential: `getAccess`, `listProjects`, `lookup`, `listTeloVersions`, `getDefaultPlacement`, `readInvitation` and `acceptInvitation`. `listProjects` and `lookup` answer what the caller may see: an empty page and nulls for somebody with no project yet.
- `getAccess` says what the credential may do. `Access.role` is the role it has outside memberships: null where it has none, and where the account is a member of any project, unless the role is `admin` limited to nothing; `projects` and `stages` are then null too, and `Project.role` and `Stage.role` say what the caller may do. `consoleUrl` is where the account behind the credential administers the host in a browser; it is null for a deploy token, an account that administers nothing, and a host with no such page.
- A host with `members` always sends `Stage.role`. Where it is absent, a client reads `Access` and `protected`.
- What the caller may not see does not exist: 404, never 403, for every request that names a project, whatever its scope. `revokeInvitation` names one through its invitation.

### 3.4 A host that is its own authorization server

A control plane that lists `{ "type": "oauth", "issuer": <its address>, "clientId": "studio", "resource": <its address>, "scopes": [] }` is an OAuth 2.1 authorization server for its own accounts, its metadata at `GET /.well-known/oauth-authorization-server` (RFC 8414, the segment inserted before the address's path), its endpoints below the address: `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` (RFC 7009), `/oauth/device/code` (RFC 8628), `/oauth/jwks` and `/sign-in`.

- **PKCE with `S256` only**; `plain` and a request without a challenge are refused. Grants: `authorization_code`, `refresh_token`, `urn:ietf:params:oauth:grant-type:device_code`.
- **Every token is DPoP-bound** (RFC 9449, `ES256`): each token request carries a proof, and an access token is sent as `Authorization: DPoP <token>` with a proof naming `htm`, `htu` (no query or fragment), `iat` and `ath`. A proof without the host's current nonce is answered `use_dpop_nonce` with `DPoP-Nonce`. A DPoP-bound token sent as `Bearer` is refused.
- **An audience only by resource indicator** (RFC 8707): every token request names one `resource`, the host's address or another origin the host vouches for; an access token is a JWT (`at+jwt`) for that one audience, valid 300 seconds, its keys at `/oauth/jwks` (the signing key in use and the one before).
- **A refresh token is never rotated.** It ends 14 days after its last use, 90 days after its sign-in, when it is revoked, and when its account goes or no longer has a grant; an access token stops with it.
- **Redirects** are the host's own origin, the origins it lists, and an RFC 8252 loopback (`http://127.0.0.1:<port>`, `http://[::1]:<port>`); a request redirecting anywhere else is answered with a page, never a redirect. A request from a page whose `Origin` the host does not admit is 403 `origin_not_allowed` at the token, revocation and device endpoints and below the generation's `url`.
- `/sign-in` takes `request` (an authorization or verification in progress), `code` (a `tsc_` sign-in code, or a device's user code), `user_code` (RFC 8628's `verification_uri_complete`) and `invite` (`tin_`). Neither the page nor any endpoint sets a cookie.
- An account's role, limits and memberships are §3.3's, read again at every request.
- **Redirects by client.** Where the host lists `telo-cli` and `studio`, `telo-cli` redirects to loopback only, or uses a device code, and `studio` redirects as above.

### 3.5 Members and invitations

With the feature `members`, a **member** is an account with a role in one project, and a stage limit as a token has one (§3.3). Naming a protected stage admits a deployer to it. A stage added later is in nobody's list until an admin puts it there, and deleting a stage takes it out of every member's and invitation's list, which never turns a limit into none: a list left empty is a limit. In `updateMember` a field left out is unchanged, `stages: null` clears the limit and a list replaces it; the last write wins. Accounts and identity providers are the host's own: no request looks an account up by address or name, and `addMember` takes the id from whoever knows it — a person reads their own in `getAccess`'s `principal.id`. A `Member`'s `email` is null unless the caller is the project's `admin`.

**Who administers a project.** The account that creates a project becomes its `admin` with no limit, in the same transaction. No request of `members` takes a project's last active `admin` with no stage limit: that is `last_project_admin`, and a blocked one does not count. A project made by a deploy token, or before its host had members, has none, and the host's admin governs it. Any member may remove themselves.

**People are added by a link.** `createInvitation` answers a token and, once, a `url`: the host's page that takes it as the fragment `#invitation=<token>`, so no server logs it, and null where the host serves no such page. `listInvitations` answers those that can still be accepted, neither used, revoked nor expired, without their tokens; one outlives its maker's role and can be revoked. The token is a secret as a deploy token is: it names its host's address, a client sends it nowhere else — from a link a client takes the token and nothing else — the host keeps its hash, and it travels in request bodies only. An invitation gives a role in a project, never a way into the host: whoever the host does not admit is refused at sign-in.

`readInvitation` and `acceptInvitation` are judged in one order:

1. A deploy token, nobody's account: 403 `account_required`.
2. Never made, revoked, or expired before it was used: 404 `invitation_invalid`.
3. The caller is a member of its project already, by whatever route: 409 `member_exists`, and an unused link stays unused.
4. Used: 404 `invitation_invalid`, with nothing to tell it from 2.

A lost answer to `acceptInvitation` is repeated with its `Idempotency-Key`. A host records `member.added`, `member.updated`, `member.removed`, `invitation.created`, `invitation.revoked` and `invitation.accepted` in its audit log.

## 4. Features

A request of no feature is **required**. A minimal host implements ten: discovery and the nine of *Required* in §15. Everything else is advertised, whole: a host that lists a feature serves every request of it, and answers 404 `feature_unsupported` to the others. **A client never sends what is not advertised**: it refuses first, naming the feature (`ERR_DEPLOY_FEATURE_UNSUPPORTED`). The set is open; a client ignores features it does not know. A host that advertises `restore` or `domains` also advertises what they lead to: `suspend`, and `addresses`; one that advertises `scale.toZero` also advertises `scale`; one that advertises `stages.move` also advertises `targets.drain`, whose `listForwards` shows what a moved stage leaves forwarded. `scale.toZero` advertises the request member `/body/scaleToZero` of `scale` only: every host serves `Environment.scaleToZero`, `Environment.scaledToZero` and `Limits.scaleToZero`, and one that does no scale to zero answers `false`, `false` and `unavailable`. A host may force scale to zero (`required`) without listing the feature. `needOfferings` advertises the request member `/body/offering` of `setNeed` as well as its own requests (§13.1): every host serves `Environment.needOfferings` and `NeedValues.offering`, and one that has no offerings answers `[]` and `null`.

<!-- begin features -->

| Feature | Advertises | Requests |
| --- | --- | --- |
| `projects.create` | creating, changing and deleting projects | `createProject`, `getProject`, `updateProject`, `deleteProject`, `listProjectPlacements` |
| `stages.create` | creating, changing and deleting stages, and choosing the default | `createStage`, `getStage`, `updateStage`, `deleteStage`, `setDefaultStage`, `listPlacements` |
| `stages.order` | reordering stages | `setStageOrder` |
| `stages.protected` | protected stages | `/body/protected` of `createStage`, `updateStage` |
| `stages.move` | moving a stage to another target | `moveStage`, `listStageEnvironments` |
| `apps.create` | creating, changing and deleting apps, and adding one to a stage or taking it out | `createApp`, `getApp`, `updateApp`, `deleteApp`, `listEnvironments`, `createEnvironment`, `deleteEnvironment` |
| `archives` | versions of type `archive`, and of type `source` where `versionTypes` holds it: uploading, asking for and reading archives | `headArchive`, `putArchive`, `getArchive`, `/body/version` (`type` `archive`) of `createDeployment`, `/body/version` (`type` `source`) of `createDeployment` |
| `teloVersions` | listing telo releases, and the registry mirror holding them | `listTeloVersions` |
| `variables` | variables | `listVariables`, `writeVariables` |
| `variables.erase` | erasing recorded values | `/body/eraseRecorded` of `writeVariables` |
| `needs` | need values | `listNeeds`, `getNeed`, `setNeed`, `unsetNeed` |
| `events` | following a deployment | `streamDeploymentEvents` |
| `logs` | reading output | `streamLogs` |
| `cancel` | canceling a deployment | `cancelDeployment` |
| `promote` | promoting between stages | `promote` |
| `rollback` | rolling back | `rollback` |
| `redeploy` | redeploying | `redeploy` |
| `restart` | restarting | `restart` |
| `suspend` | suspending and resuming | `suspend`, `resume` |
| `scale` | changing the instance count | `scale` |
| `scale.toZero` | scaling to zero | `/body/scaleToZero` of `scale` |
| `resources` | changing CPU, memory and timeouts | `updateEnvironment` |
| `restore` | restoring what was deleted | `restoreApp`, `restoreEnvironment`, `/query/deleted` of `listApps`, `listEnvironments` |
| `purge` | destroying at once (`purge=true`) | `/query/purge` of `deleteApp`, `deleteEnvironment` |
| `volumes` | volumes of durable directories | `listVolumes`, `setVolume`, `deleteVolume`, `listProjectVolumes` |
| `volumes.move` | moving a volume to another need | `moveVolume` |
| `needOfferings` | need offerings: a host registering the environment of a provisioner, and a need naming the offering that supplies it | `listNeedOfferings`, `createNeedOffering`, `getNeedOffering`, `updateNeedOffering`, `deleteNeedOffering`, `/body/offering` of `setNeed` |
| `needClaims` | need claims: reading and deleting what offerings supply | `listNeedClaims`, `deleteNeedClaim`, `listProjectNeedClaims` |
| `addresses` | public addresses | `listAddresses`, `setAddress` |
| `domains` | custom domains | `listDomains`, `createDomain`, `getDomain`, `deleteDomain`, `verifyDomain`, `connectDomain` |
| `baseDomains` | base domains | `listBaseDomains`, `createBaseDomain`, `getBaseDomain`, `deleteBaseDomain`, `verifyBaseDomain` |
| `targets` | targets and their agents | `listTargets`, `createTarget`, `getTarget`, `updateTarget`, `deleteTarget`, `testTarget`, `createEnrollment`, `revokeAgent` |
| `targets.drain` | draining a target: moving everything that runs there to another | `drainTarget`, `undrainTarget`, `listTargetEnvironments`, `listForwards` |
| `sessions` | editor sessions: the runner protocol at `Discovery.runner`, how many each target takes, and those placed on it | `listTargetSessions`, `/body/sessions` of `updateTarget` |
| `tokens` | deploy tokens | `listTokens`, `createToken`, `revokeToken` |
| `trusts` | identity token trusts | `listTrusts`, `createTrust`, `deleteTrust` |
| `defaultPlacement` | the default placement | `getDefaultPlacement`, `setDefaultPlacement`, `clearDefaultPlacement` |
| `placements.subscription` | placements on subscriptions | `/body/placement` (`kind` `subscription`) of `createProject`, `createStage`, `updateStage`, `setDefaultPlacement` |
| `deploymentState` | one read of everything that runs | `getDeploymentState` |
| `audit` | the audit log | `listAudit` |
| `members` | project members and invitations | `listMembers`, `addMember`, `updateMember`, `removeMember`, `listInvitations`, `createInvitation`, `revokeInvitation`, `readInvitation`, `acceptInvitation` |

<!-- end features -->

## 5. Requests and answers

- **Bodies** are JSON (`application/json`), camelCase. Archives and event streams are the exceptions.
- **Requests are closed**: an unknown member, or an unknown query parameter, is 400 `validation_failed`. A request whose definition is `Empty` may have no body.
- **Responses are open**: a client ignores members it does not know and tolerates values it does not know in every member whose schema lists known values, and variants it does not know of a union. **Absent is null, and every member is always present**, except in `Problem`, `Authorization`, `LogLine`, `Diagnostic` and the members the shapes (§19) mark `?`.
- **Instants** are RFC 3339 in UTC. **Digests** are `sha256:<64 hex>`.
- **Ids** match `^[a-z]{3,4}_[A-Za-z0-9]{8,64}$` and are opaque: nothing is read out of one, and a client never builds one. A control plane you host makes them of a prefix (`prj` `stg` `app` `env` `dpl` `vol` `dom` `bdm` `tgt` `agt` `tok` `tru` `sub` `nof` `acc` `inv`) and 22 base62 characters of 128 random bits; a need claim's id is the exception (§13.1).
- **Path parameters** are percent-encoded as one segment; a need's path (`Orders.databaseAccess`) and a digest are such segments. The project scopes what is addressed by name; everything else stands alone by its id.
- **Collections** that can grow take `cursor` and `limit` (1 to 100; 50 when left out) and answer `{ items, nextCursor }`. A cursor is opaque and of that list and its filters alone; another is 400 `validation_failed`. The list is over when `nextCursor` is null, not when a page is short.
- **Order of refusals.** A host answers the first that applies: 401; 404 `feature_unsupported`; 400 `validation_failed` for the shape of the query and the body; 404 `not_found`; 403; 428 and 412; `idempotency_key_required` and `idempotency_key_reused`; then what the request means (409, 422, `invitation_invalid`, and `feature_unsupported` for what the request names, as moving a stage on a subscription). `account_required` is a 403 of this order. An unknown id is `not_found`, and so is a malformed one in the path, unless its request or §3.3 says otherwise; a malformed one in the body is 400 `validation_failed`.
- A request a host does not know at all, by path or method, is 404 `not_found`.

## 6. Errors

Every refusal is RFC 9457 `application/problem+json` (`Problem`): `type`, `title`, `status`, `code`, optional `detail` and `errors: [{ pointer, code, message }]`, and the extensions the table names. **Clients read `code`, never `type` or `title`**, and the answer's status rather than the member. A `pointer` is a JSON Pointer beginning `/body`, or `/query/<name>`, or `/path/<parameter>`. No refusal quotes a secret, a token or a value.

**Retrying.** 429, 502, 503 and 504 may be sent again, after `Retry-After` (seconds or an HTTP date; always present on 429 and 503). Every other status is terminal. A request that creates a deployment is retried with the same `Idempotency-Key`; so is any creating request that carried one. An answer that is no problem is judged by its status alone.

The set of codes is open: a client that does not know one shows `detail`, else `title`, and acts on the status. A `detail` says what is wrong in this occurrence; how to name or fix it is the client's to say. Statuses mean what they say: 400 malformed, 401 no credential, 403 not permitted, 404 not there or not served, 409 a state in the way, 412 and 428 preconditions, 413 too large, 422 well formed and refused, 429 too often, 503 no room or not available now, 507 no room left to keep it.

<!-- begin problems -->

| Code | Status | Meaning | Extensions | Retry |
| --- | --- | --- | --- | --- |
| `validation_failed` | 400, 422 | The request is malformed (400), or well formed and refused for what it says (422). `errors` names each member. | none | no |
| `idempotency_key_required` | 400 | The request creates a deployment and carries no `Idempotency-Key`, or one that is not 1 to 255 printable ASCII characters. | none | no |
| `unauthorized` | 401 | No credential, or one that is not valid here: unknown, expired, revoked, used. `WWW-Authenticate` says which schemes are. | none | no |
| `insufficient_role` | 403 | The credential may see this and may not do it. | `requiredRole`: the role in the project or the stage that may; null where no role in a project decides, and `detail` then says who may; `stageId`: the stage where the role would do but for a limit or the protection, null otherwise | no |
| `account_required` | 403 | The request is for an account, and the credential is nobody's. | none | no |
| `origin_not_allowed` | 403 | The request came from a page whose `Origin` the host does not admit. | none | no |
| `not_found` | 404 | There is no such thing, or the caller may not see it. | none | no |
| `invitation_invalid` | 404 | The invitation cannot be used: used, revoked, expired or never made. | none | no |
| `feature_unsupported` | 404 | The host does not serve the request, or the member, query parameter or variant it carries, or does not serve it for what it names (moving a stage on a subscription). | `feature`: the feature that would advertise it, null when none would | no |
| `stage_required` | 422 | No stage was named and the project has no default. | `stages`: `[{ id, name, slug }]`, every stage of the project the caller may see | no |
| `slug_taken` | 409 | Another live one of the same parent has the name. | none | no |
| `member_exists` | 409 | The account is a member of the project already. | none | no |
| `last_project_admin` | 409 | It would leave the project without an active `admin` limited to no stage. | none | no |
| `app_source_mismatch` | 409 | The source named is not the one recorded: it looks like another app, moved or renamed. | `apps`: `[{ id, name, slug, source }]`, the apps it may be | no |
| `placement_required` | 422 | No placement was named and the host cannot choose, or the one named cannot take it. | none | no |
| `environment_suspended` | 409 | The environment was suspended by `suspend` or a restore and takes no deployment; one the user closed (`finished`) takes it and opens. | none | no |
| `environment_exists` | 409 | The app is in that stage already; or an environment, or a stage naming a target, stands in the way of a removal. | `environmentIds`: the environments, as far as the caller may see them | no |
| `stage_in_use` | 409 | An app was deployed in the stage, so its placement is changed by moving it. | none | no |
| `target_hosts_control_plane` | 409 | The target is the machine the host runs on, which is removed with the host alone. | none | no |
| `current_deployment_missing` | 409 | Nothing serves yet. | none | no |
| `rollback_candidate_missing` | 409 | There is no earlier healthy deployment, or the one named is none. | none | no |
| `promotion_source_invalid` | 422 | The source is not another environment of the same app. | none | no |
| `source_deployment_changed` | 409 | The source runs another deployment than the caller saw. | `currentDeploymentId`: what it runs now | no |
| `deployment_not_cancelable` | 409 | The deployment is being applied, or is over. | `deploymentStatus`: its status | no |
| `recorded_value_erased` | 409 | A value recorded there was erased. | `names`: the variables; `redeployDeploymentId`: what a redeploy would deploy with the values of now | no |
| `variable_reserved` | 422 | The name is the host's to set: `TELO_*`, or a variable of one of the application's needs or ports. | none | no |
| `variable_name_invalid` | 422 | The name is no environment variable's. | none | no |
| `address_in_use` | 409 | The host name is another environment's, or under a base domain. | none | no |
| `base_domain_in_use` | 409 | The base domain is another's, overlaps one, or still has addresses or a target. | none | no |
| `domain_not_assignable` | 422 | A domain cannot be that need's. `errors` gives each one's reason: `domain_not_found`, `domain_unverified`, `domain_type_mismatch`, `custom_domains_not_declared`, `assigned_to_other_need`. | none | no |
| `volume_attached` | 409 | The volume is attached to a need, or the need named has one. | `need`: the need | no |
| `need_offering_exists` | 409 | The environment already holds a need offering, or one stands in the way of removing the environment, its app or the target it runs on, or of moving its stage. | `needOfferingIds`: the offerings | no |
| `need_claim_exists` | 409 | The offering holds need claims, detached ones included; the `detail` gives each one still being deleted with its message. | `needClaimIds`: the claims | no |
| `need_claim_attached` | 409 | The claim is attached to a need. | none | no |
| `archive_missing` | 409 | The project does not hold the archive, or the source archive, a version names: upload it and send the request again. | `digest`: the archive | no |
| `archive_digest_mismatch` | 422 | The bytes are not the archive named, or no archive at all. | `actualDigest`: what they are, null when no archive | no |
| `archive_too_large` | 413 | The archive exceeds a bound: 100 MiB compressed, 512 MiB unpacked, 20 000 entries. | none | no |
| `version_unavailable` | 422 | The version cannot be found or read, or, where it must be prepared again, is no longer kept. | none | no |
| `version_type_unsupported` | 422 | The host does not deploy versions of this type. | `versionTypes`: the types it does | no |
| `telo_version_required` | 422 | No telo was named and no earlier deployment has one. | none | no |
| `telo_version_unsupported` | 422 | The host cannot run this telo, or the version is a source and the telo answers no deploy contract that builds one. | `minimum`: the lowest it can, null when that is not the reason | no |
| `version_not_wakeable` | 409 | The version is not wakeable (§9), and its environment scales to zero, so no connection could start it. | none | no |
| `release_signature_invalid` | 422 | The telo release named does not verify against Telo's release keys. | none | no |
| `release_older` | 409 | The release is older than what is installed. | none | no |
| `version_mismatch` | 412 | The resource is not at the version `If-Match` names: read it again. | `currentVersion`: where it is, null when it has none | no |
| `precondition_required` | 428 | The request needs `If-Match`. | none | no |
| `idempotency_key_reused` | 422 | The key was used for another request. | none | no |
| `storage_full` | 507 | The host has no room left. | none | no |
| `rate_limited` | 429 | This caller asks too often. `Retry-After` says when. | none | yes |
| `overloaded` | 503 | The host has no room for another request just now, whoever sends it. `Retry-After` says when. | none | yes |
| `internal_error` | 500, 502, 503, 504 | The host failed (500, terminal), or is not available now (502, 503, 504; 503 with `Retry-After`). | none | 502, 503, 504 |

<!-- end problems -->

**An outcome code (§8.4) may also be a refusal**, with the same meaning, when the host knows it before anything starts: 409, and 503 with `Retry-After` for `target_unreachable`. `storage_single_writer` and `version_not_wakeable` on `scale` and `volume_need_renamed` and `claim_need_renamed` on a deployment are such.

## 7. Concurrency and idempotency

- **Versions.** Projects, stages, apps, environments and targets carry an integer `version`, and answer `ETag: "<version>"`. `PATCH` and `PUT` on them, and `moveStage`, require `If-Match` with it: missing is 428 `precondition_required`, another 412 `version_mismatch` (`*` and several tags too). The weak form `W/"<version>"`, which a compressing proxy makes, is accepted. So do `setStageOrder` and `setDefaultStage`, with the project's: creating, deleting or reordering its stages and moving its default each change the project's `version`, and the last two leave the stages' alone.
- **Values** (`variables`, `needs`, `addresses`, volumes by need) take `If-Match` optionally, naming the values' `revision`: without it the last write wins.
- **`Idempotency-Key`**, 1 to 255 printable ASCII characters, is required on every request that creates a deployment and honoured on every other creating `POST`, except those answering a secret once (tokens, enrollments, invitations, the exchanges). Its scope is the principal, the method and the path; it is kept 24 hours, and recorded in the same transaction as the effect. A repeat with an equal body — equal as JSON, whatever the order of members — answers the created resource **as it is now** with the first status; another body is 422 `idempotency_key_reused`. A repeat whose resource is gone, or that the caller may no longer see, is 404 `not_found`; of `acceptInvitation`, `invitation_invalid`. A refused request leaves the key unused.
- `PUT` and `DELETE` are idempotent by nature, and so are `scale`, `suspend`, `resume`, `restore` and every `verify`.
- **Promoting** names the deployment the caller saw (`sourceDeploymentId`); when the source runs another, 409 `source_deployment_changed`.

## 8. Deployments

### 8.1 What creates one

| Operation | Version and runtime | Values | `trigger` | `sourceDeploymentId` |
| --- | --- | --- | --- | --- |
| deploy | named | now | `deploy` | null |
| promote | the source environment's current, as the caller saw it; `runtime` overrides the telo | now, of this stage | `promote` | that deployment |
| redeploy | a deployment's of the environment, default the current | now | `redeploy` | that deployment |
| rollback | an earlier healthy deployment's, default the newest before the current | as recorded there | `rollback` | that deployment |
| restart | the current | as recorded there | `restart` | the current |
| a changed address | the current | as recorded there | `addresses` | the current |
| resume, when nothing is left to start | the current | now | `resume` | the current |
| resume of an environment its target reports `finished` (§9) | the current | as recorded there | `resume` | the current |
| a drain moving it to another target | the current | as recorded there | `drain` | the current |
| a move of its stage to another target (§10) | the current | as recorded there | `move` | the current |
| a changed value set of a need claim (§13.1) | the current | as recorded there | `claims` | the current |

Values are the variables, need values, CPU, memory and timeouts. Addresses, volumes, need claims, the instance count and the scale-to-zero setting are the environment's own, as they are when a deployment is applied, and no operation brings earlier ones back. A deployment into an environment that is scaled to zero starts its instances, whatever its trigger, and they idle out after it is healthy (§9). Writing a value deploys nothing, except that a domain which becomes a need's address is a rollout. `provenance` of the version goes with it.

**Version** is `{ type: "archive", digest }`, an archive the project holds (else `archive_missing`), `{ type: "source", digest }`, a source archive the project holds (else `archive_missing`; one held as the other kind is `version_unavailable`), or `{ type: "oci", version, ref?, integrity? }`, a published application: `version` a tag or a manifest digest, `ref` the app's own when left out, and `integrity` refuses anything else. A type that is not in `versionTypes` is `version_type_unsupported`. Responses carry what a tag resolved to.

**A source version** is the workspace as it is edited (`@telorun/application-archive`'s source archive), built into an application archive by the deployment's telo through Telo's deploy contract generation 2, then prepared as an archive is. A telo that answers no generation 2 is `telo_version_unsupported` (`minimum` null): refused where the host knows the release's contracts at the request, otherwise the deployment's outcome while it is resolving, before anything is built or prepared. The response's `archive` is the application archive built from it, null until it is built; the host keeps it as an archive of the project, so `getArchive` reads it. One source on one telo and kernel is built once per project: another environment, a redeploy, a rollback, a drain or a move of it takes the archive built before. `provenance.path` is held to the app's `source.path` (§8.2); a source names no application, so its name is not.

**Runtime.** A request sends `{ telo, kernel? }`, an exact release or a build's unreleased identity `X+unreleased`; a response carries `{ telo, kernel, artifacts }`, resolved by the host from the signed release, or for `X+unreleased` from the unreleased image the host runs, and fixed for that deployment. A host that runs no unreleased image refuses `X+unreleased` as `telo_version_unsupported` with `minimum` null, and never lists it among `teloVersions`. `kernel` is an open string, `node` when left out and today's only value; `artifacts` is open by `type`, and whoever runs it takes the first it can. Left out of a deploy, the runtime is the environment's latest deployment's, else the app's latest; with neither, `telo_version_required`. A redeploy, a rollback and a restart repeat the runtime of the deployment they name.

**Provenance** is the client's word about the source: `repository` (a client drops credentials from its URL, and a host drops any that are left before it stores it), `commit` (the full object id), `path` (of the Application in the workspace), `dirty` (true only when a refusal of files the commit does not hold was overridden) and `gitIgnoredFiles` (how many files the archive holds that git ignores and the commit therefore does not fix; installed packages are not counted). `gitIgnoredFiles` is stated exactly when `commit` is. A source without git sends neither.

A deployment with `dirty` false and `gitIgnoredFiles` 0 claims one archive digest per commit and telo, given packages installed from the committed lockfile. Every other says which part of that does not hold.

**Origin** is set when the deployment copies one of another host (§11). It is unverified, and nothing is decided by it.

### 8.2 The app it belongs to

An archive whose `telo-archive.json` names an application other than the app's `source.name`, or a `provenance.path` other than its `source.path`, is 409 `app_source_mismatch`: `updateApp` with the new `source` says it is the same app. §10 has the other half.

### 8.3 Life

`queued → resolving → preparing → applying → progressing → healthy`, or `failed`, `canceled`, `superseded`. A host may skip any before `healthy`.

| `status` | Meaning |
| --- | --- |
| `queued` | waiting for the environment's running deployment |
| `resolving` | the version and the runtime are being found |
| `preparing` | the version is being checked and prepared |
| `applying` | it is being put in place |
| `progressing` | instances are starting |
| `healthy` | it serves; the environment's `currentDeploymentId` |
| `failed` | `error` says why; what served before still does |
| `canceled` | by a person, or by suspending the environment |
| `superseded` | a newer one took its place while it was queued |

- **A deployment is over exactly when `finishedAt` is set.** A status a client does not know is in progress until then.
- One deployment runs per environment; a newer one replaces a queued one. Only `queued`, `resolving` and `preparing` can be canceled.
- A failed or canceled deployment changes nothing that serves.

### 8.4 Failures

`error` is `{ code, message, detail, diagnostics }`. `message` is one complete sentence of the host's own, the same for everyone, that names nothing of the placement — no driver, product, machine, address or path — and no value. `detail` is what failed in its own words, at most 1000 characters, withheld (null) from whoever may not see the side of the code: `app`, whoever may see the app; `placement`, whoever may see where it runs. `diagnostics` are `telo check`'s, on `preparation_failed` by the check. Codes are an open set.

<!-- begin outcomes -->

| Code | Side | Meaning | Example sentence |
| --- | --- | --- | --- |
| `inputs_missing` | app | A required variable, secret or need value is not set. | The app needs values its environment does not set. |
| `inputs_invalid` | app | A value is refused by the application's contract, or supplies what the host supplies. | A value of the environment is not one the app accepts. |
| `preparer_missing` | placement | No agent may prepare versions, or none is connected. | Nothing is available to prepare this version. |
| `preparation_failed` | app | The version could not be prepared: an error of its check (`diagnostics`), or of fetching and building what it needs. | The version could not be prepared. |
| `import_unreachable` | app | A module or file the version needs cannot be fetched from where it is prepared. | Something the app imports could not be fetched. |
| `telo_release_unavailable` | placement | The telo release cannot be obtained. | The telo version of this deployment could not be obtained. |
| `telo_version_unsupported` | app | The version is a source, and its telo answers no deploy contract that builds one (generation 2). Told before anything is prepared. | The telo of this deployment cannot build the app from its source. |
| `target_unreachable` | placement | Where it runs does not answer. | The place this environment runs on could not be reached. |
| `agent_unsupported` | placement | The agent there is of a generation the host no longer works with, or cannot do what is asked. | The place this environment runs on needs an update. |
| `apply_failed` | placement | It could not be put in place. | The release could not be put in place. |
| `storage_unavailable` | placement | A volume cannot be had, or not as the need asks. | The storage of this environment's volumes is not available. |
| `storage_single_writer` | app | A `single-writer` directory and more than one instance. | A durable directory of the app may be used by one instance at a time, and the environment is set to run more. |
| `volume_need_renamed` | app | The version drops a durable directory need whose volume is used, and adds one without. | The app no longer declares a durable directory whose volume is used, and declares a new one. Move the volume or choose one. |
| `need_claim_unavailable` | app | A need's offering, or the claim it holds, cannot be had as the need asks: gone, unavailable, out of reach, lacking the version or a feature, refusing the need, not made in time, or closed to the project. | A service this app needs could not be supplied. |
| `claim_need_renamed` | app | The version drops a need whose claim holds data, and declares another of the same type with no values, no offering named and no claim. | The app no longer declares a need whose claim holds data, and declares a new one of the same type. |
| `version_not_wakeable` | app | The version is not wakeable (§9), and its environment scales to zero, so no connection could start it. | Nothing can start this app on demand: it declares no TCP port open to the network. |
| `capacity_exceeded` | app | There is no room for it: memory, instances, apps, storage or a limit of the placement. | There is no room for this where the environment runs. |
| `rollout_failed` | app | An instance exited before it was healthy. The sentence says so when the application finished by itself, and gives the exit code otherwise. | The app's instances keep exiting (exit code 1). |
| `rollout_timeout` | app | No instance became healthy in time. | The app's instances did not become ready in time. |
| `instance_start_failed` | placement | An instance could not be started at all. | An instance of the app could not be started. |
| `routing_unavailable` | placement | A public address cannot be routed there. | The app declares a public address, and it cannot be routed where this environment runs. |
| `sessions_unavailable` | placement | The target takes no editor sessions: it has no base domain, or no certificate that covers every host below it. | This target cannot take editor sessions. |
| `shares_unavailable` | placement | The target serves no shares: it has no base domain, no certificate that covers every host below it, or runs no share relay. | This target cannot serve shared runs. |
| `desktop_host_unavailable` | placement | The app opens windows, and the target runs no desktop apps. | This app opens windows, and the place it would run shows none. |
| `public_url_unreachable` | placement | The address is routed and does not answer from outside: DNS or a certificate. | The app runs, and its public address does not answer. |

<!-- end outcomes -->

`routing_unavailable` and `public_url_unreachable` are also told of an address (`Address.error`, §13); the second is told of an address alone and ends no deployment.

`rollout_failed` says whether the application finished by itself (an exit with status 0: "The app finished by itself; nothing keeps it running.") or keeps exiting, with the status.

## 9. Environments and what is kept

- `configurationChanged` names what is saved and not deployed: variables, need paths, resources, volumes. It is null when the current deployment holds everything, and without one. All lists empty means the host knows that something changed and not what.
- `replicas` and `scaleToZero` change in place (`scale`): no deployment, no restart; a `Scale` names either or both (400 `validation_failed` at `/body` for neither), and the last write wins for each member separately. `scaleStatus` follows them.
- **Scaling to zero.** With `scaleToZero` in force, the environment returns to zero instances after the host's **idle period** with no open TCP connection to any of its network ports, and the next connection starts `replicas` instances. The period is the host's, and it documents it. The application binds its ports as ever and is not told it was started on demand, but scaling to zero stops its background work (timers, schedules, queue consumers) and loses its in-process state, and UDP traffic neither wakes it nor keeps it running. A client sends `scaleToZero` only to a host listing `scale.toZero` (§4).
  - **The waking connection is held**, and so is every other to those ports from when the last instances begin to stop until an instance is ready. Each is then passed to an instance with everything it sent, or closed when the start it waits for fails. How many are held at once is the host's, and so is how long its own edge waits for an answer; it documents both.
  - **The cap.** `Limits.scaleToZero` is `required` (every environment there scales to zero), `optional` (the deployer chooses) or `unavailable` (the host or its agent cannot). A new environment stores `false`; under `required` it serves `true`. `scale` with `false` where `required`, and with `true` where `unavailable`, is 422 `validation_failed` at `/body/scaleToZero`. An environment already there when its placement's cap changes follows it without a refusal: its stored setting is never rewritten, `Environment.scaleToZero` serves the value in force (`true` under `required`, `false` under `unavailable`, the stored one under `optional`), and lifting the cap brings back what was stored.
  - **Wakeable.** A version is wakeable when the application it holds declares at least one port with `transport` `tcp` and `exposure` `network`, as the deploy contract states them. The host judges it from what it built or read; `DeploymentSpec.ports`, its own assignment, says nothing about it. A version whose declarations the host cannot read is not wakeable, and a host that reads no version's declarations serves `Limits.scaleToZero: unavailable`.
  - **A deployment** of a version that is not wakeable, other than a `rollback`, fails with the outcome `version_not_wakeable` where scale to zero is in force and the environment's current version is wakeable or absent; what served before still serves. It is judged once, when the version's declarations are known and before anything is applied. A `rollback` is not judged: its version was already healthy in this environment.
  - **A current version that is itself not wakeable**, because a cap came later, a drain or a stage's move brought it onto a capped placement, or a rollback returned to it, is never stopped: it runs and reports `scaleStatus: failing` with `scaleErrorCode: version_not_wakeable` until a wakeable version is current or scale to zero is off. Every deployment into it goes on, whatever its trigger, so it can be patched, restarted, rolled back and drained. A `scale` of its `replicas` is carried out, and one that fails is reported with its own code, message and detail; `version_not_wakeable` is what is reported while no other failure stands.
  - **`scale` with `scaleToZero: true`** is 409 `version_not_wakeable` when it would turn the setting on while the current version is not wakeable. Where the setting is in force already the value is stored; with no current version it is accepted, and the first deployment is judged.
  - **Transitions.** Zero is entered only by idling out; leaving it is a start like a `replicas` increase. When the setting comes into force while running (`scale` `true`, or a cap becoming `required`), it takes effect after the next idle period: until then `scaledToZero` is `false`, `readyReplicas` the running count and `scaleStatus` `applied`. When it goes out of force while at zero (`scale` `false`, a cap becoming `unavailable`, or a cap lifting to `optional` over a stored `false`), `scaledToZero` turns `false` at once and `replicas` instances start: `scaleStatus` is `pending` until they are ready, then `applied`, or `failing` with `rollout_failed`, `rollout_timeout` or `instance_start_failed`.
  - **State.** `scaledToZero` is `true` from when the last instance stopped for want of connections until an instance is ready again; it is `false` while suspended and where scale to zero is not in force. While it is `true`, `readyReplicas` is 0 and `scaleStatus` is `applied` unless the last start failed. A start on a connection changes no member until it ends: once an instance is ready, `scaledToZero` is `false` and any failure cleared, and `scaleStatus` is `pending` until `replicas` are ready, then `applied`. A start that fails leaves `scaledToZero: true` with `scaleStatus: failing` and `rollout_failed`, `rollout_timeout` or `instance_start_failed`; the next connection tries again, and the failure stays through every retry until one succeeds. A `scale` answers the status as it stands. How often the host tries is the host's.
  - **A failure says why.** While `scaleStatus` is `failing`, whatever failed, `scaleErrorMessage` is one complete sentence as in §8.4 and `scaleErrorDetail` (at most 1000 characters) what failed in its own words, withheld by the side of the code as there and null when the host has nothing to tell. Both are null otherwise.
  - **Output.** `streamLogs` on an environment at zero answers 200: what the host still has of stopped instances, which may be nothing, then `end`; or, following, `live` and then the output of the instances the next connection starts. Following does not wake it. No host has to keep the output of stopped instances.
  - **Suspension wins.** A suspended environment has `scaledToZero: false` and no connection wakes it; `resume` starts instances as ever, which then idle out.
  - **Every deployment starts instances.** Deploy, promote, rollback, redeploy, restart, a drain, a stage's move and a resume deployment wake a scaled-to-zero environment, roll out to `healthy` as ever, then idle out. `scaledToZero` stays `true` until an instance of the deployment is ready, and after a failed one. Nothing is applied while at zero, so `healthy` always means it served.
  - A `scale` changing only `replicas` while at zero changes the count a connection starts and wakes nothing.
  - `health` keeps its last observed value while scaled to zero, and `healthCheckedAt` that check's time.
- **Suspended**, an environment runs nothing, keeps everything and takes no deployment (`environment_suspended`). Its queued deployment is canceled; a running one finishes first. `suspendedReason` says why: `requested` (`suspend`), `restored` (a restore) or `finished`, and is null exactly when `suspended` is false.
- **Finished.** An app that opens windows on a desktop target and ends by itself with status 0 — its user closed it — is reported `finished` by that target. The host then suspends the environment with reason `finished` and raises its desired state to agree with what runs; it does not raise `environment_suspended` for it and tells the agent nothing to undo. It stays closed through a restart of the host and any unrelated change. Deploy, promote, rollback, redeploy and restart are accepted into it and clear the suspension, so the new version opens; `resume`, where the target still reports it `finished`, makes a deployment of the current version (§8.1, trigger `resume`) together with clearing the suspension, since the same deployment would not open the app again; `suspend` on it sets the reason to `requested`, after which deployments are refused again.
- **Deleting** an environment or an app stops it and releases its addresses and domains at once. Data, values and history are restorable for 30 days (`deletedAt`, `restorableUntil`), then destroyed; `purge=true` destroys them now, its need claims and what they hold (§13.1) included, and leaves `restorableUntil` null. An environment that holds a need offering is not deleted, purged or not (`need_offering_exists`). Deleted ones are listed with `deleted=true`. One made again is new: it inherits no data, secret or address, and while it exists the deleted one cannot be restored (`environment_exists`). A restored environment is suspended.
- **Kept versions.** Never collected: what serves, what an unfinished deployment needs, and each environment's previous healthy version. Any other may be, and naming it is then `version_unavailable`.
- Each environment has a label of its own, fixed for its life and never given to another; its addresses are made of it.
- **Its base domain** is the one its default addresses were first given under, its target's default then, and it keeps it wherever it runs while a target has that domain: changing a target's `defaultBaseDomain` gives it to environments that have none, and moves no address.
- **A drain** (§14) and **a stage's move** (§10) move an environment to another target by a deployment with trigger `drain` or `move` and its `placement` there; `placement` of the environment becomes the destination when that deployment is healthy. One that fails leaves the environment serving where it was.

## 10. Projects, stages and apps

**Creating a project** is for whoever may (§3.3), makes an account that does it the project's `admin` on a host with `members` (§3.5), and creates its first stage, `Production` (`production`) or the one named: on `placement` when the request names one, else on the default placement, else on the only one there is. With several and no default it is `placement_required` and nothing is created; with none, a project without a stage is.

With no `slug`, a project's is derived from its `name`; a name that gives none (`日本`) is 422 `validation_failed` at `/body/slug`, and nothing is created.

**The default stage** is a mark on the project, the same for everyone. The first stage a project ever gets has it, unless it is protected; afterwards only `setDefaultStage` moves it. A protected stage cannot be it (422 `validation_failed`), and protecting or deleting it leaves none.

**`lookup`** turns names into things, in one request, so that the rules are decided once. `project` is required; `stage` and `app` are ids or slugs, matched exactly. It answers `{ project, stage, app, environment }`, each null when there is none the caller may see.

- Without `stage` it is the project's default. With no default and at least one stage it is 422 `stage_required`, its `stages` listing them; with no stage at all, `stage` is null.
- `environment` is the app's in that stage, null when it is not in it.
- A client that asks for something missing decides what that means: to create it, or to say so.

**Stages** are in one order, `position` from 1. A promotion that names no source takes the stage before the destination in that order, else the default; the client resolves it and names the source.

**A stage's placement** is where its apps run. `updateStage` naming another target is 409 `stage_in_use` while an environment of the stage that is not deleted has a deployment, whatever came of it: every host serving `stages.move` refuses it so, and any other may. The host decides it in the same transaction that would record a deployment. Otherwise the stage's apps follow it, except deleted ones that can be restored, which stay where they are: a restored one is there until the stage is moved. Another `namespace` on the same target, and a change to or from a subscription, is for environments created from then on, and none moves.

**Moving a stage** (`stages.move`). `moveStage` takes `{ "placement": { "kind": "target", "targetId" } }`, names no `namespace`, needs `admin` and `If-Match`, and answers 202 with the stage. A target that cannot take it is `placement_required`, as for any placement (§14). A stage that is, or has an app, on a subscription is not moved: 404 `feature_unsupported`, `feature` null. While an app to be moved holds a need offering the whole request is refused `need_offering_exists`, and nothing moves.

- **The stage** is on the target at once, so new apps go there. On its own target its `namespace` stays; on another it is the one the host gives where none is named.
- **Each app** not yet on that target, whatever its namespace otherwise, moves as a drain moves one (§14): by a deployment with trigger `move` of what it runs, its values as recorded, created by whoever moved, its instances ready at the destination before the old ones stop, except that an app with volumes stops for their last round. One running nothing moves at once. At most four move at a time. One that cannot move stays, `blocked`, and serves where it was. Volumes and need claims go as in a drain (§13.1), and deleted apps that can be restored stay where they are.
- **Progress** is `listStageEnvironments`: every environment of the stage with its project, app, stage and `move`, as a drain lists them (`TargetEnvironment`), kept until the next move. `move` is null for one the last move did not move.
- **Again and back.** The same request tries the blocked ones again, and nothing does by itself. Naming another target, the old one included, cancels what has neither switched nor stopped for its volumes, and moves everything there. So is a drain's move of one of its apps to any other target than the stage's. One already going to the stage's target is taken over instead: it goes on as that app's `move`, its deployment unchanged with trigger `drain`, and is the drain's no more. What is past that finishes first, counts as bound to the target it was going to meanwhile, and moves on from where it then is. Naming the stage's own target gathers a stage that is spread over several.
- **When the stage's target is drained** (§14), the stage names the drain's destination, and a move with anything still waiting, moving or blocked goes there instead: what has neither switched nor stopped for its volumes is canceled and, with the blocked ones, moves there by the stage's move, created by whoever drained. What already runs on the drained target is moved by the drain, and its `move` stays as it was.
- **Addresses do not change.** Whoever holds a base domain answers every address under it and forwards those that run elsewhere, as a drained target does (§14), and a drain hands that duty over with the base domains. `listForwards` shows what a target forwards.

**Apps.** Creating an app creates its environment in every stage whose placement can take it, and creating a stage one for every app. `source` records where the app comes from: `{ type: "workspace", path, name }` — the Application's workspace-relative directory, `/`-separated and `.` at the root, and its `metadata.name` — or `{ type: "oci", ref }`.

Creating is 409 `app_source_mismatch`, naming the apps it may be, when

- a path in `missingPaths` is another app's recorded path: that app seems to have moved. A client with a checkout always sends the recorded paths its checkout does not have; or
- another app has the same `source.name`.

A client asks a person whether it is the same app — then it sends `updateApp` with the new `source` and creates nothing — or a new one, and then repeats with `acceptSource: true`. It sends `acceptSource` for no other reason.

## 11. Promoting

Within a host, `promote` deploys exactly what the source environment runs, telo included; a source version is promoted as the archive built from it, `{ type: "archive", digest }` of its `archive`. Any other environment of the same app may be the source, whatever the order of the stages (`promotion_source_invalid` otherwise). It is prepared once: where the destination's platform is the source's, the closure is the one that ran there (`spec.closure`). With `runtime` the version is prepared and checked again for that telo.

**Between hosts the client copies.** It reads the source's current deployment there, and then at the destination:

1. the archive, when the version is one, or the archive built from a source version (its `archive`; one not built yet is not copied): `headArchive`, and unless it is held, `getArchive` from the source streamed into `putArchive`, which verifies the digest;
2. `createDeployment` with the same version — a source version's as `{ type: "archive", digest }` of its built archive — the same telo, the same `provenance`, and `origin: { address, deploymentId, stage }` of the source.

Reading an archive takes `deployer` at the source. An `oci` version is only named, with its `integrity` and its manifest digest as `version`. **No value, variable, need or credential crosses**, and no request to the destination carries a credential of the source. Killed anywhere and repeated with the same key, it yields one deployment and no partial archive. A source version that is no longer kept, or that the destination does not deploy, is the client's refusal (`ERR_DEPLOY_PROMOTION_SOURCE_UNAVAILABLE`).

## 12. Archives and telo releases

An archive is stored per project under the digest of its content listing, which `@telorun/application-archive` defines; a digest reveals nothing across projects. Media type `application/vnd.telo.application-archive.v1.tar+gzip`; a source archive is sent to the same routes as `application/vnd.telo.source-archive.v1.tar+gzip`, to a host whose `versionTypes` holds `source`, and is verified by that profile's reader. Any other media type is read as an application archive. `getArchive` answers each with the media type it was stored as.

- `headArchive` is 200 or 404, with no body either way. `putArchive` sends the bytes: 201 when new, 200 when held already. The bytes are verified as they arrive, whatever `Content-Length` says: another digest, or bytes that are no archive, are `archive_digest_mismatch`; a bound exceeded is `archive_too_large`; no room is `storage_full`. Nothing is kept of a refused or cut-off upload. The digest is the key, so it takes no `Idempotency-Key`.
- `getArchive` answers the bytes and honours one `Range` (206 with `Content-Range`).
- A host keeps an archive at least while a deployment names it (§9), and 24 hours after it was stored.

`listTeloVersions` names the telo releases the host can run. A host that advertises `teloVersions` also holds them as it obtained them: `/v2` at the address's origin answers the read half of the OCI distribution API, to a deploy credential and never anonymously, for `ghcr.io/telorun/releases/telo:<version>` with `ns=ghcr.io`. The token is sent as `Bearer`, or as the password of `Basic` under a user name of the client's (`token`), so that a stock registry client stores it as it stores any; a 401 there challenges `Basic realm="telo-deploy"` alone, since a registry client reads a `Bearer` challenge as the address of a token service. What is read there is verified by Telo's release signature before use, so a host never chooses the code a client runs.

## 13. Values

**Variables.** `writeVariables` is one atomic change and one `revision`: `set`, `unset` and `eraseRecorded`, all or nothing. A variable is secret when its author says so, or when left unsaid, as it was before, else as the application's contract declares it. A secret's value is never returned by anything. Names are environment variables' (`variable_name_invalid`); `TELO_*` and the names the application's needs and ports are read from are the host's (`variable_reserved`). A value holds at most 32 KiB, and everything an environment saves 256 KiB (422 `validation_failed`).

`eraseRecorded` destroys the recorded values of those names in every deployment of the environment, the current one's included, and is meant for one that leaked. A rollback or restart that needs one is `recorded_value_erased`, its `redeployDeploymentId` the deployment a redeploy of which works.

**Needs.** The values of a need the host does not supply, by its path. `setNeed` replaces the whole set; values are never returned. Address needs, durable directories and generated keys and passwords are the host's (422 `validation_failed` at `/path/need`, or the outcome `inputs_invalid`). A variable never supplies a need. A need may be set before a version declaring it is deployed. A need may instead name the **offering** that supplies it (`offering`, never beside `values`; §13.1). `setNeed` and `unsetNeed` change the values' `revision` too, as do `setAddress` and `setVolume`.

**Addresses.** Each `Telo.PublicUrl` and `Telo.PublicHostPattern` need of what the environment runs, and what it is given. `value` is what runs; `wanted` is what its assignments make it, the same once they are carried. `error` says why an address is not routed or does not answer; null while it does, or while nothing is known to be wrong. It is `{ code, message, detail }` as a deployment's error is (§8.4), and `wanted.error` is the failed rollout's own. `setAddress` replaces what the need had: `domain` becomes its value (an exact domain for a URL, a `*.` one for a pattern) or null for its default, and `extraDomains` are routed besides, where the need declares `customDomains`. A changed value is rolled out; extra domains change in place. A domain that cannot be the need's is `domain_not_assignable`, one entry of `errors` for each, whose `code` is the reason. Besides the environment's custom domains a need may be given a name under a base domain of the target, where the host allows it; one that is another's is `address_in_use`.

**Domains.** `createDomain` adds one, with the `challenge` that proves it is yours and, in `assign`, what it is for once it is (`need`, the main address when left out; `use`). The host checks it itself until it is verified, and then assigns it and rolls out, whether or not a client is there; `verifyDomain` checks now. `connectDomain` lists every record to create, and `connect` a page of the DNS provider that sets them, where there is one. `createDomain` checks the domain before it answers — its proof and whether it is a zone's apex, asked at once, within one lookup's patience — so a domain whose record is published already is answered verified and assigned, and a lookup that fails refuses nothing (`lastCheck.code` `dns_unavailable`). `connectDomain` and an address's `dnsRecord` then answer one record set: where the environment has a base domain and the domain is no zone's apex, a `CNAME` to its own host (`<label>.<base domain>`), which follows the environment wherever it runs; at an apex, which can hold no `CNAME`, or where there is no base domain, `A` / `AAAA` to where it runs now, which moving it asks you to change — the note at an apex saying that an alias to `<label>.<base domain>` (ALIAS, ANAME or CNAME flattening, where the DNS provider offers one) follows it instead. Until a check tells whether the domain is an apex, `connectDomain` lists both, each with a `note` saying which applies, and `dnsRecord` is the `CNAME` with that note. A domain is one environment's (`address_in_use`). A name that may not be a domain at all is `validation_failed`.

**Volumes.** One per durable directory need. `setVolume` chooses its size and offering before or after the version needing it is deployed; a size only grows, and an offering never changes (422 `validation_failed`). A need a version no longer declares leaves its volume detached, deleted with its data at `deletesAt`, and a version declaring it again takes it back. A renamed need is `volume_need_renamed` until `moveVolume` gives the volume to the new one or `setVolume` gives that one its own. An attached volume cannot be deleted (`volume_attached`), except one no machine holds since the host was restored from a backup older than its deletion there: nothing mounts it (`storage_unavailable`) until the machine the app moved to takes the app with it, or it is deleted and the need starts empty. Volumes are not backed up by this protocol. More than one instance beside a `single-writer` volume is `storage_single_writer`.

### 13.1 Need offerings and claims

A **provisioner** is an ordinary application that serves the provisioner protocol on its one port of protocol `telo.run/provisioner+http`; it supplies the values of a need type, as a database and its role. A **need offering** (`NeedOffering`, feature `needOfferings`) is a host's registration of the provisioner's environment under a name, as a `StorageOffering` is a kind of storage a volume may be made of: it is what a need picks, and a host's admin creates it, since claims span projects. A **need claim** (`NeedClaim`, feature `needClaims`) is one supplied need of one environment, the database and its role, made through the offering's provisioner and removed through it. It belongs to its environment as a volume does, is detached as a volume is, and is deleted 30 days later or at once on `purge`. The calls between a host and a provisioner are the provisioner protocol's, not this one's ([`packages/provisioner-protocol`](../provisioner-protocol/README.md)). **No host routes a port of protocol `telo.run/provisioner+http`, in any environment**, registered as an offering or not: a public address need that names one fails with the outcome `routing_unavailable`.

**Offerings.** `createNeedOffering` names an environment whose current, healthy version declares exactly one `telo.run/provisioner+http` port; any other is 422 `validation_failed` at `/body/environmentId`, and one that already holds an offering is 409 `need_offering_exists`. `name` is unique on the host, a lowercase DNS label of at most 24 characters (409 `slug_taken`). `allowedProjectIds` limits which projects may make new claims from it: null for every project, `[]` for none, which is how an offering that still holds claims is retired. `updateNeedOffering` replaces it, the last write wins; attached claims stay, and a detached one can still be taken back. `type`, `version`, `features` and `external` are what the provisioner last answered to `GET /v1/offering`, read when the offering is created, tried again as a claim is, and after each deployment of its environment; null until the first answer. The type is fixed at the first answer: a later deployment answering another makes the offering unavailable (`message`: `offering <name> supplies <type>; its environment now answers <other>`), and so does one that drops the port. `available` says whether it takes new claims: its type known, its port there, and its environment neither deleted nor suspended; no health moves it. `message` says why not, or what the last read failed with. An environment that holds an offering is not deleted (`need_offering_exists`, purge included), and an offering that holds claims, detached ones included, is not deleted (`need_claim_exists`, its `detail` giving each claim still being deleted with its message). `Environment.needOfferings` gives any viewer the offerings a new claim of the environment could be made from, oldest first, as `Environment.storage.offerings` gives the storage ones: `{ name, type, version, features }`, no environment, target, project or message.

**Claim ids.** The host makes a claim's id as `clm_` and 26 lowercase characters: `c` and 25 random base-36 ones, at least 128 bits. The provisioner protocol's `claimId` is the part after `clm_`. An id is never reused.

**Which offering a need gets.** A need with an attached claim keeps it: a deployment checks that its offering still covers the need and still reaches the environment, and never resolves it again. A **candidate** for a need without one is an offering that exists, is available, is open to the project, is of the need's type, reaches the environment, and covers the need's version range and every feature, by its last answer. Health never counts, so a briefly failing offering makes the claim wait on it and never makes it fall through to another.

- An offering reaches environments on its own target through its `internal` values, and those on other targets through `external` when it has one.
- **By itself**, a deployment makes a claim only for a need whose absence would fail it `inputs_missing`. Any other need, optional or not required by the running configuration, is claimed only from an offering `setNeed` names, so adding an offering changes no running app.
- Among several candidates the oldest offering on the environment's own target is taken, else the oldest elsewhere. Adding an offering therefore changes nothing for new environments either; `setNeed` with `offering` chooses otherwise.
- **Types are equal** when module and name are, compared as text. A need type read from the filesystem (`./...`) has no published identity, so no offering is taken for it by itself; it can be claimed from an offering `setNeed` names when the type names are equal.
- With no offering named and no candidate, the need is `inputs_missing` as before. Its `detail` adds one clause per offering open to the project that supplies the type, or a type of the same name from another module, or has not answered, saying why it is none: `offering postgres carries no feature pgvector`, `offering postgres has not answered yet: connection refused`, `offering queue supplies oci://ghcr.io/acme/queue QueueAccess; this app takes QueueAccess from ./../modules/queue`.
- **`need_claim_unavailable`** is every way a named offering or an attached claim cannot be had as the need asks: the offering is gone, not available, out of reach, lacks the version or a feature, refused the need, did not make it in time or, for a named one with no claim yet, is closed to the project. `detail` says which.
- Values set by `setNeed` always win.
- `setNeed` with `offering` names one, and `getNeed` and `listNeeds` give it back in `offering`. Exactly one of `values` and `offering`: both, or neither, is 422 `validation_failed` at `/body` (a refusal of what the request means, not of its shape). An offering that is unknown, or closed to the project, is 422 `validation_failed` at `/body/offering`, its message listing the open ones. Naming another offering than the need had starts it empty; what it had is kept 30 days.

**A renamed need** never silently starts empty. A version that no longer declares a need with an attached claim, and declares another need of the same type with no values, no named offering and no claim, attached or detached from it, fails `claim_need_renamed`, as a renamed durable directory fails `volume_need_renamed`. Only a claim a healthy deployment has used counts. `detail` names both ways out: keep the need's old name and its data, or name an offering for the new need and start empty. There is no request that moves a claim to another need.

**Values.** Need claims, like addresses and volumes, are the environment's own, as they are when a deployment is applied; a claim's values are never recorded with a deployment, which would store credentials in history and replay dead ones at a rollback. The instance reads them as need values, `TELO_NEED_<PATH>__URL`, as from `setNeed`.

- A deployment whose values are "as recorded there" (rollback, restart, changed address, drain, move, resume) uses a recorded need value where it holds one and the attached claim's current values for every other need, taking back the claim detached from that need or, with none, resolving it as a first need. It never detaches a claim and never applies a saved `offering`; only deployments that take values as they are now do.
- A changed value set makes a deployment of the current version, values as recorded, with trigger `claims`, as a changed address does with `addresses`.
- The answered fields are checked against the claimant need type's fields as `setNeed`'s are, every required field present and none undeclared, or the claim is `failing` and its `message` names the field. Types beyond text are the claimant's check at load (`inputs_invalid`).
- A deployment calls a claim that is not `ready` at once, and fails `need_claim_unavailable`, the claim's message in `detail`, at the first answer that leaves it `failing`. It waits for a `pending` one up to 15 minutes before its rollout deadline starts, then fails the same way; the claim keeps reconciling so that a redeploy takes it.

**Detach and delete.** A claim detaches when a deployment that does not use it becomes healthy (its version no longer declares the need, values are set over it, or another offering is named), or when its environment is deleted, with `deletesAt` 30 days later. Saving a value and a failed or canceled deployment detach nothing. A claim replacing another is made detached from the same need, and the two swap when the deployment is healthy; if it fails, the next attempt takes the replacement back. A deployment that declares the need again, or `unsetNeed` and a deployment, before `deletesAt` takes a detached claim back. At `deletesAt` the claim is deleted through the provisioner protocol's `DELETE`; a closed or unavailable offering is still called, a suspended environment once it is resumed. A provisioner that cannot delete is repaired or redeployed, on empty data if need be, since a claim it does not know is 204. A claim that is being deleted has the state `deleting` and, whatever the provisioner answers, its answer as `message`. `deleteNeedClaim` deletes a detached claim now; an attached one is refused `need_claim_attached`. A `purge` of the environment or its app deletes its claims at once. A claim whose offering's target has no agent, never enrolled or revoked by `revokeAgent`, is deleted by the host at once wherever it would wait for a `DELETE`.

**No data moves between offerings.** An app that names another offering starts with an empty database; the one it had is kept 30 days, and naming the old offering again before then takes it back. `drainTarget` is refused `need_offering_exists` while the target holds an offering's environment, and `moveStage` while an app it would move holds one. A drain, and a stage's move, moves the claimant environment only: the destination gets the value set it reaches, and an environment that would lose reach fails its own move `need_claim_unavailable`, keeps serving where it is and counts as `blocked`.

## 14. Administration

**Targets.** `createTarget` registers one; `createEnrollment` answers a single-use token and the finished commands for the machine, and the driver is then the enrolled agent's. `driver`, `settings` and `credentials` are sent at creation for a driver the host connects to itself. `drivers`, on the first page of `listTargets`, says what each driver is, the JSON Schema of its settings and credentials, and what it requires. `settings` are validated by that schema (422 `validation_failed`); `facts` are what the driver reports. `grants: ["prepare"]` lets its agent prepare versions. `update` says whether its agent moves itself to the host's release. `testTarget` starts a test, over when `checkedAt` passes `requestedAt`. A target an environment is bound to — a deleted one that can still be restored included — a stage names or a volume is on is not deleted (`environment_exists`), nor is the machine the host runs on (`target_hosts_control_plane`). Deleting one whose agent enrolled cleans its machine: the target answers with `deletedAt` set, takes nothing more, is offered as no placement, and its work in hand (preparations) goes to another agent; its agent removes everything the host put there, its volumes, its identity and itself included, and the target is gone (404) in the transaction that learns it did. A target with no agent is gone at once. While it waits, `getTarget`, `listTargets`, `deleteTarget` (answered as it is) and `revokeAgent` (which removes it at once) alone reach it; a host may remove one whose agent has not answered for a long time. Naming a base domain in `baseDomains` that the host does not have adds it, where the host asks for no proof, and is 422 `validation_failed` where it does. A target holds at most 16 base domains (422 `validation_failed`). Where the host's tokens name an authority of its own, no target but the one of the machine the host runs on may hold a base domain equal to the host's own name: 422 `validation_failed` at `/body/baseDomains/<i>` or `/body/defaultBaseDomain` of `createTarget` and `updateTarget`, and at `/body/toTargetId` of `drainTarget` where the drain would hand such a base domain to that target, the message naming the host.

**Base domains** are what default addresses are under: `https://<label>.<base domain>` for the main public need and `https://<label>--<need>.<base domain>` for every other, a host being free to spell the second its own way. They are verified where the host asks for proof (`challenge` is null where it does not).

**Placements.** A stage names one: `{ kind: "target", targetId, namespace? }` or `{ kind: "subscription", subscriptionId }`. `namespace` needs a target whose `allowedNamespaces` admits it. One that cannot be used is `placement_required`, its `errors` pointing at it; a drained target is one (it is offered by no `listPlacements`, `listProjectPlacements`, and is not `DefaultPlacement.usable`).

**Need offerings** are the host's, and an admin of the host alone registers, changes and removes them (§13.1).

**Draining a target** (`targets.drain`). `drainTarget` names the destination in `toTargetId`; left out, it is the default placement's target when that is another one not drained, else the only other target neither drained nor deleted, else `placement_required`. It is `placement_required` too for the target itself, a drained one, one no machine enrolled as, or one whose `allowedProjectIds` excludes a project with environments on the drained target or a stage that names it (`errors` at `/body/toTargetId`); 422 `validation_failed` at `/body/toTargetId` for one that would hold more than 16 base domains once the drained target's are given to it, and for another destination than the drain's own while it is drained. A target that forwards addresses for apps moved off it, by an earlier drain or a stage's move, may be drained to any target: with its base domains the destination takes over answering every address under them and forwarding those that run elsewhere. In one transaction the target takes no new environment and every stage and the default placement naming it name the destination; deployments of what is still there go on. Then every environment bound to it, a deleted one that can still be restored included, moves: at most four at once, each by a deployment with trigger `drain` of what it runs, its values as recorded, created by whoever drained, whose new instances are ready before the old stop; one running nothing (never deployed, deleted or suspended) moves at once with nothing to start. A newer deployment queued behind a move takes its place as any does, and the drain then moves what runs. An environment a stage's move has still to move (`waiting` or `moving`, §10) is left to that move and counted and listed here with it; the drain moves it only if it ends blocked. A move that fails leaves the environment serving where it was, blocked: `drainTarget` sent again tries the blocked ones again, and nothing does by itself. Once nothing of it is left, its base domains join the destination's list, after its own: no address changes. **An environment with addresses is moved without a request lost**: the drained target forwards each of its addresses to the destination's edge (`https://<address>`, verified by the destination machine's own authority, or its listener behind the operator's own proxy), first only asked whether it reaches it, then — once the destination's instances are healthy — with its routes; the move ends `healthy` only when the drained target says it forwards them all, and the drained target stops it only then. A destination whose edge another machine cannot reach (none, or a listener on loopback) blocks such a move `routing_unavailable`, its `detail` naming the listener and `--behind-proxy=<address:port>`, and so does a drained target that cannot reach it. The destination believes `X-Forwarded-For` from the forwarding target alone, so each request keeps its client's address. A forward leads to wherever the environment runs now; the host asks its own DNS where each forwarded name leads every 30 seconds, tries the destination's certificate for a name again at once when it first leads there, and lets go of a name once it has led elsewhere for longer than any answer for it may be kept, plus 30 seconds — a port of the machine is forwarded until that target is deleted. `listForwards` lists each address the target still forwards, drained or not, with the DNS `record` to change (for a drained target `*.<base domain>`, or the name itself at a zone's apex or with no base domain; for one not drained, which still answers the rest under its base domains, always the name itself) and whether it still `resolvesHere`, the host's own DNS answer as last asked; `Target.forwarding` counts what it lists, so a name that leads elsewhere already counts until it is let go. `Target.drain` counts what is left (`remaining`), being moved (`moving`) and blocked (`blocked`); `listTargetEnvironments` lists each environment with its `move`, those the drain moved away included. `undrainTarget` stops it: the target takes new environments again, moves not yet cut over are canceled and the environment serves where it was, except those a stage's move has still to make (§10), which go on, those past it — the drained target told to stop it for its volumes' last round, or given its forward's routes — finish, and what moved and every stage it re-pointed stay. Deleting a target gives each of its base domains to the one target running apps under it, which then forwards the rest. While apps on more than one other target have addresses under one of them it is `environment_exists`, naming those environments; draining it to any of those targets, which has nothing left to move, hands the base domains over. A target a drain moves environments to is not deleted (`environment_exists`). A target that holds the environment of a need offering is not drained (`need_offering_exists`); a drain moves the claimant environments only (§13.1).

**Tokens.** `createToken` answers the secret once. The role and limits are fixed; change them by making another. Only an admin, or a command on the host's machine, makes one.

**Trusts** let a job deploy without a secret. `github` holds a GitHub Actions token to `repository`, compared without regard to case, and to `ref` or `environment` when named; at its first use it is bound to that repository and its owner — `repository_id` and `repository_owner_id`, and `repository` as the token spells it, join its `claims` — so a token of another id, from a repository made again under the name or handed to another owner, is refused from then on. `oidc` holds any issuer's to exact claims — none names every token of the issuer — with its keys (`jwks`) for an issuer the host cannot reach; on a host federating sign-in to that issuer, it also gives that issuer's users an account at sign-in (§3.4), with its role and limits. `projects: []` reaches no project. Every other claim named must be present and equal one of its values; a token is also held to its issuer, to an `aud` naming the host's address, to its time and to its signature. What is obtained is a deploy token with the trust's role and limits.

**Audit** records who did what: every change, every sign-in and every opening of a log stream. `action` is `<resource>.<verb>`, an open set; `metadata` never holds a value or a secret. Need offerings and claims are recorded as `need_offering.created`, `need_offering.updated`, `need_offering.deleted` and `need_claim.deleted`, and `need.set` tells the `offering` a need names, null for values. A stage's move is `stage.moved`, its `toTargetId` the target.

## 15. The requests

`†` raises the role in a protected stage (§3.3). Beyond its own refusals every request may answer `unauthorized`, `insufficient_role`, `not_found`, `feature_unsupported`, `validation_failed`, `rate_limited`, `overloaded` and `internal_error`; one with `If-Match`, `precondition_required` and `version_mismatch`; one with `Idempotency-Key`, `idempotency_key_required` and `idempotency_key_reused`. All but `discover` are relative to the generation's `url`.

<!-- begin requests -->

#### Required

| Request | Id | Role | Sends | Answers | Refuses | Meaning |
| --- | --- | --- | --- | --- | --- | --- |
| `GET` `/.well-known/telo-deploy` | `discover` | no credential | nothing | 200 `Discovery` | none | What the host is. No credential. The well-known segment comes before the address's path, and this one path is not relative to the generation's `url`. |
| `GET` `access` | `getAccess` | any credential | nothing | 200 `Access` | none | What the credential may do. |
| `GET` `lookup` | `lookup` | any credential | `project`, `stage`, `app` | 200 `Lookup` | `stage_required` | What names or ids stand for. What is not there, or not the caller's to see, is null and never a refusal. |
| `GET` `projects` | `listProjects` | any credential | `cursor`, `limit` | 200 `ProjectPage` | none | The projects the caller may see, by id. |
| `GET` `projects/{project}/stages` | `listStages` | `viewer` | nothing | 200 `StageList` | none | The project's stages, in its order. |
| `GET` `projects/{project}/apps` | `listApps` | `viewer` | `cursor`, `limit`, `deleted` | 200 `AppPage` | none | The project's apps, by id. |
| `GET` `environments/{environment}` | `getEnvironment` | `viewer` | nothing | 200 `Environment`, `ETag` | none | One app in one stage. |
| `GET` `environments/{environment}/deployments` | `listDeployments` | `viewer` | `cursor`, `limit` | 200 `DeploymentPage` | none | The environment's deployments, newest first. |
| `POST` `environments/{environment}/deployments` | `createDeployment` | `deployer` † | `CreateDeployment`; `Idempotency-Key` required | 202 `Deployment` | `environment_suspended`, `app_source_mismatch`, `archive_missing`, `version_unavailable`, `version_type_unsupported`, `telo_version_required`, `telo_version_unsupported`, `release_signature_invalid`, `release_older`, `storage_full` | Deploys a version with the environment's values as they are now. |
| `GET` `deployments/{deployment}` | `getDeployment` | `viewer` | nothing | 200 `Deployment` | none | A deployment, with its `spec`. |

#### Projects, stages and apps

| Request | Id | Feature | Role | Sends | Answers | Refuses | Meaning |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` `projects` | `createProject` | `projects.create` | whoever may create projects | `CreateProject`; `Idempotency-Key` honoured | 201 `Project`, `ETag` | `slug_taken`, `placement_required` | Creates a project and, where a placement is found, its first stage, which is its default. With no `slug`, a name that gives none is 422 `validation_failed` at `/body/slug`. On a host with `members`, the account that creates it is its `admin` with no limit. |
| `GET` `projects/{project}` | `getProject` | `projects.create` | `viewer` | nothing | 200 `Project`, `ETag` | none | A project. |
| `PATCH` `projects/{project}` | `updateProject` | `projects.create` | `admin` | `UpdateProject`; `If-Match` required | 200 `Project`, `ETag` | `slug_taken` | Changes its name or slug. |
| `DELETE` `projects/{project}` | `deleteProject` | `projects.create` | `admin` | nothing | 204 no body | `environment_exists` | Deletes a project while no environment of it has a deployment and is not deleted; an environment that never had one is deleted with it, its saved values included. There is no restore. |
| `GET` `project-placements` | `listProjectPlacements` | `projects.create` | whoever may create projects | `cursor`, `limit` | 200 `PlacementOptionPage` | none | The placements a new project's first stage may name. |
| `POST` `projects/{project}/stages` | `createStage` | `stages.create` | `admin` | `CreateStage`; `Idempotency-Key` honoured | 201 `Stage`, `ETag` | `slug_taken`, `placement_required` | Appends a stage, with an environment for every app of the project. The first stage a project ever has becomes its default; no other does. |
| `GET` `stages/{stage}` | `getStage` | `stages.create` | `viewer` | nothing | 200 `Stage`, `ETag` | none | A stage. |
| `PATCH` `stages/{stage}` | `updateStage` | `stages.create` | `admin` | `UpdateStage`; `If-Match` required | 200 `Stage`, `ETag` | `slug_taken`, `placement_required`, `stage_in_use` | Changes a stage. Protecting the default stage leaves the project without one. Another target is refused `stage_in_use` while an environment of it that is not deleted has a deployment (a host that does not serve `stages.move` need not refuse it); otherwise its apps follow the stage. |
| `DELETE` `stages/{stage}` | `deleteStage` | `stages.create` | `admin` | nothing | 204 no body | `environment_exists` | Deletes a stage while no environment of it has a deployment and is not deleted; an environment that never had one is deleted with it, its saved values included, as are the deleted ones that could still be restored. Deleting the default stage leaves the project without one. |
| `POST` `stages/{stage}/move` | `moveStage` | `stages.move` | `admin` | `MoveStage`; `If-Match` required | 202 `Stage`, `ETag` | `placement_required`, `need_offering_exists` | Moves a stage to a target (§10): its placement changes at once, and every app in it moves there, at most four at a time, each as a drain moves one. Sent again it tries the blocked ones again; naming another target cancels what has not switched and moves everything there. A stage that is, or has an app, on a subscription is 404 `feature_unsupported`. |
| `GET` `stages/{stage}/environments` | `listStageEnvironments` | `stages.move` | `viewer` | `cursor`, `limit` | 200 `TargetEnvironmentPage` | none | The environments of the stage, by id, each with its move in the stage's last move, null where that moved none of it. |
| `PUT` `projects/{project}/stages/order` | `setStageOrder` | `stages.order` | `admin` | `SetStageOrder`; `If-Match` required | 200 `StageList` | none | Reorders the stages; `If-Match` names the project's version. A list that is not exactly the project's stages is 422 `validation_failed`. |
| `PUT` `projects/{project}/default-stage` | `setDefaultStage` | `stages.create` | `admin` | `SetDefaultStage`; `If-Match` required | 200 `Project`, `ETag` | none | Makes a stage the default; `If-Match` names the project's version. A protected one, or an id that is no stage of the project, is 422 `validation_failed`. |
| `GET` `projects/{project}/placements` | `listPlacements` | `stages.create` | `admin` | `cursor`, `limit` | 200 `PlacementOptionPage` | none | The placements a stage of the project may name. |
| `POST` `projects/{project}/apps` | `createApp` | `apps.create` | `deployer` | `CreateApp`; `Idempotency-Key` honoured | 201 `App`, `ETag` | `slug_taken`, `app_source_mismatch` | Creates an app, with an environment in every stage whose placement can take it. |
| `GET` `apps/{app}` | `getApp` | `apps.create` | `viewer` | nothing | 200 `App`, `ETag` | none | An app. |
| `PATCH` `apps/{app}` | `updateApp` | `apps.create` | `deployer` | `UpdateApp`; `If-Match` required | 200 `App`, `ETag` | `slug_taken`, `app_source_mismatch` | Changes an app; a new `source` says it is the same app, moved or renamed. |
| `DELETE` `apps/{app}` | `deleteApp` | `apps.create` | `admin` | `purge` | 202 `App` | `environment_exists`, `need_offering_exists` | Deletes an app in every stage: it stops, and its addresses are released. Restorable for 30 days unless purged; `restorableUntil` says whether. A host that destroys apps at once refuses while an environment runs. An app with an environment that holds a need offering is not deleted. |
| `POST` `apps/{app}/restore` | `restoreApp` | `restore` | `admin` | nothing | 200 `App` | `slug_taken` | Brings a deleted app back with the environments deleted with it, each suspended. |
| `GET` `apps/{app}/environments` | `listEnvironments` | `apps.create` | `viewer` | `cursor`, `limit`, `deleted` | 200 `EnvironmentPage` | none | The app's environments, by id. |
| `POST` `apps/{app}/environments` | `createEnvironment` | `apps.create` | `deployer` † | `CreateEnvironment`; `Idempotency-Key` honoured | 201 `Environment`, `ETag` | `environment_exists`, `placement_required` | Adds the app to a stage it is not in. What was deleted there is not inherited. |
| `PATCH` `environments/{environment}` | `updateEnvironment` | `resources` | `deployer` † | `UpdateEnvironment`; `If-Match` required | 200 `Environment`, `ETag` | none | Changes CPU, memory or timeouts; the next deployment applies it. |
| `DELETE` `environments/{environment}` | `deleteEnvironment` | `apps.create` | `admin` † | `purge` | 202 `Environment` | `need_offering_exists` | Takes the app out of the stage: it stops, and its addresses are released. Restorable for 30 days unless purged. An environment that holds a need offering is not deleted, purged or not. |
| `POST` `environments/{environment}/restore` | `restoreEnvironment` | `restore` | `admin` † | nothing | 200 `Environment` | `environment_exists` | Brings a deleted environment back, suspended, with its data, values and history and without its custom domains. |
| `GET` `projects/{project}/deployment-state` | `getDeploymentState` | `deploymentState` | `viewer` | `cursor`, `limit` | 200 `DeploymentStatePage` | none | Every app and what each of its environments runs: one read for an overview. |
| `GET` `default-placement` | `getDefaultPlacement` | `defaultPlacement` | any credential | nothing | 200 `DefaultPlacement` | none | The default placement; 404 `not_found` without one. |
| `PUT` `default-placement` | `setDefaultPlacement` | `defaultPlacement` | `admin` of the host | `SetDefaultPlacement` | 200 `DefaultPlacement` | `placement_required` | Sets it; nothing that exists moves. |
| `DELETE` `default-placement` | `clearDefaultPlacement` | `defaultPlacement` | `admin` of the host | nothing | 204 no body | none | Clears it; 204 also when there is none. |

#### Members

| Request | Id | Feature | Role | Sends | Answers | Refuses | Meaning |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` `projects/{project}/members` | `listMembers` | `members` | `viewer` | `cursor`, `limit` | 200 `MemberPage` | none | The project's members; an address is told to the project's `admin` alone. |
| `POST` `projects/{project}/members` | `addMember` | `members` | `admin` | `AddMember`; `Idempotency-Key` honoured | 201 `Member` | `member_exists` | Makes an account a member. An id no account has is `not_found`. |
| `PATCH` `projects/{project}/members/{account}` | `updateMember` | `members` | `admin` | `UpdateMember` | 200 `Member` | `last_project_admin` | Changes a member's role or limit. |
| `DELETE` `projects/{project}/members/{account}` | `removeMember` | `members` | `admin`, or the member themselves | nothing | 204 no body | `last_project_admin` | Removes a member; any member may remove themselves. |
| `GET` `projects/{project}/invitations` | `listInvitations` | `members` | `admin` | `cursor`, `limit` | 200 `InvitationPage` | none | The invitations that can still be accepted, without their tokens. |
| `POST` `projects/{project}/invitations` | `createInvitation` | `members` | `admin` | `CreateInvitation` | 201 `CreatedInvitation` | none | Makes an invitation, which works once, for 7 days, and shows it once. |
| `DELETE` `invitations/{invitation}` | `revokeInvitation` | `members` | `admin` | nothing | 204 no body | none | Ends an invitation at once. |
| `POST` `invitations/read` | `readInvitation` | `members` | any credential | `InvitationToken` | 200 `InvitationOffer` | `account_required`, `invitation_invalid`, `member_exists` | What an invitation offers; it refuses as `acceptInvitation` does. |
| `POST` `invitations/accept` | `acceptInvitation` | `members` | any credential | `InvitationToken`; `Idempotency-Key` honoured | 200 `Project` | `account_required`, `invitation_invalid`, `member_exists` | Makes the caller's account a member as the invitation says, and uses it up. |

#### Operations

| Request | Id | Feature | Role | Sends | Answers | Refuses | Meaning |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` `environments/{environment}/promote` | `promote` | `promote` | `deployer` † | `Promote`; `Idempotency-Key` required | 202 `Deployment` | `promotion_source_invalid`, `source_deployment_changed`, `current_deployment_missing`, `environment_suspended`, `telo_version_unsupported` | Deploys here exactly what the source environment runs, with this environment's values. |
| `POST` `environments/{environment}/rollback` | `rollback` | `rollback` | `deployer` † | `Rollback`; `Idempotency-Key` required | 202 `Deployment` | `rollback_candidate_missing`, `recorded_value_erased`, `environment_suspended` | Deploys an earlier healthy deployment again, values as recorded there. |
| `POST` `environments/{environment}/redeploy` | `redeploy` | `redeploy` | `deployer` † | `Redeploy`; `Idempotency-Key` required | 202 `Deployment` | `current_deployment_missing`, `version_unavailable`, `environment_suspended` | Deploys a deployment's version and runtime with the values as they are now. |
| `POST` `environments/{environment}/restart` | `restart` | `restart` | `deployer` † | `Empty`; `Idempotency-Key` required | 202 `Deployment` | `current_deployment_missing`, `recorded_value_erased`, `environment_suspended` | Replaces every instance of the current deployment, values as recorded there. |
| `POST` `environments/{environment}/suspend` | `suspend` | `suspend` | `deployer` † | `Empty` | 200 `Environment` | none | Runs no instance until resumed; a queued deployment is canceled. A suspended environment stays so; one suspended as `finished` becomes `requested`. |
| `POST` `environments/{environment}/resume` | `resume` | `suspend` | `deployer` † | `Empty` | 200 `Environment` | `recorded_value_erased` | Runs the current deployment again; where nothing is left to start, or the target reports the app finished, a deployment of it is made (trigger `resume`). One that is not suspended stays so. |
| `POST` `environments/{environment}/scale` | `scale` | `scale` | `deployer` † | `Scale` | 200 `Environment` | `version_not_wakeable` | Changes the instance count, scale to zero or both in place; no deployment is made. Follow `scaleStatus`. The last write wins for each member. |
| `POST` `deployments/{deployment}/cancel` | `cancelDeployment` | `cancel` | `deployer` † | `Empty` | 200 `Deployment` | `deployment_not_cancelable` | Cancels a deployment that is `queued`, `resolving` or `preparing`. |
| `GET` `deployments/{deployment}/events` | `streamDeploymentEvents` | `events` | `viewer` | nothing | 200 events of `DeploymentEvent`; 204 no body | none | The deployment's events, and each new one until it is over. 204 when it is over and nothing follows `Last-Event-ID`. |
| `GET` `environments/{environment}/logs` | `streamLogs` | `logs` | `deployer` † | `follow`, `since`, `until`, `tail`, `instance`, `minSeverity`, `q` | 200 events of `LogEvent`; 204 no body | none | The output of every instance, merged by time. Opening it is recorded in the audit log. 204 only when the environment is suspended or nothing is deployed there; scaled to zero it answers a stream (§9). |

#### Values

| Request | Id | Feature | Role | Sends | Answers | Refuses | Meaning |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` `environments/{environment}/variables` | `listVariables` | `variables` | `viewer` | `cursor`, `limit`, `name` | 200 `VariablePage`, `ETag` | none | Plain values and the names of secrets. |
| `PATCH` `environments/{environment}/variables` | `writeVariables` | `variables` | `deployer` † | `WriteVariables`; `If-Match` optional | 200 `ValuesRevision`, `ETag` | `variable_name_invalid`, `variable_reserved` | Sets, removes and erases, all or nothing, as one revision. Deploys nothing. |
| `GET` `environments/{environment}/needs` | `listNeeds` | `needs` | `viewer` | `cursor`, `limit` | 200 `NeedValuesPage` | none | The needs whose values or offering the environment sets. |
| `GET` `environments/{environment}/needs/{need}` | `getNeed` | `needs` | `viewer` | nothing | 200 `NeedValues` | none | One of them: its fields, or the offering it names. |
| `PUT` `environments/{environment}/needs/{need}` | `setNeed` | `needs` | `deployer` † | `SetNeedValues`; `If-Match` optional | 200 `NeedValues` | none | Sets a need's values, or names the offering that supplies it: `values` or `offering`, never both (422 `validation_failed` at `/body`). One the host supplies itself is 422 `validation_failed`; so is an unknown offering, or one closed to the project, at `/body/offering`, its message listing the open ones. Deploys nothing. |
| `DELETE` `environments/{environment}/needs/{need}` | `unsetNeed` | `needs` | `deployer` † | nothing | 204 no body | none | Removes them. Deploys nothing. |
| `GET` `environments/{environment}/addresses` | `listAddresses` | `addresses` | `viewer` | `cursor`, `limit` | 200 `AddressPage` | none | The public needs of what the environment runs, and what each is given. |
| `PUT` `environments/{environment}/addresses/{need}` | `setAddress` | `addresses` | `deployer` † | `SetAddress`; `If-Match` optional | 200 `Address` | `address_in_use`, `domain_not_assignable` | Assigns domains to a public need. A changed address is rolled out (trigger `addresses`); extra domains change in place. |
| `GET` `environments/{environment}/domains` | `listDomains` | `domains` | `viewer` | `cursor`, `limit` | 200 `DomainPage` | none | The environment's custom domains. |
| `POST` `environments/{environment}/domains` | `createDomain` | `domains` | `deployer` † | `CreateDomain`; `Idempotency-Key` honoured | 201 `Domain` | `address_in_use`, `domain_not_assignable` | Adds a domain and checks it before answering, so `lastCheck` may already say `verified`, `record_missing` or `dns_unavailable`. Unverified, it is checked by the host until it is verified or removed. |
| `GET` `environments/{environment}/domains/{domain}` | `getDomain` | `domains` | `viewer` | nothing | 200 `Domain` | none | A domain. |
| `DELETE` `environments/{environment}/domains/{domain}` | `deleteDomain` | `domains` | `deployer` † | nothing | 204 no body | none | Removes it; a need it was the address of gets its default address back, as a rollout. |
| `POST` `environments/{environment}/domains/{domain}/verify` | `verifyDomain` | `domains` | `deployer` † | `Empty` | 200 `Domain` | `address_in_use` | Checks it now; `lastCheck` says what was found. A verified one is answered as it is. |
| `GET` `environments/{environment}/domains/{domain}/connect` | `connectDomain` | `domains` | `viewer` | nothing | 200 `DomainConnection` | none | The records its DNS provider must hold. |
| `GET` `environments/{environment}/volumes` | `listVolumes` | `volumes` | `viewer` | `cursor`, `limit` | 200 `VolumePage` | none | The environment's volumes, the detached ones until they are deleted. |
| `PUT` `environments/{environment}/volumes/by-need/{need}` | `setVolume` | `volumes` | `deployer` † | `SetVolume`; `If-Match` optional | 200 `Volume` | none | Chooses the volume of a durable directory before or after the version needing it is deployed; the next deployment makes or grows it. |
| `DELETE` `environments/{environment}/volumes/{volume}` | `deleteVolume` | `volumes` | `admin` † | nothing | 202 `Volume` | `volume_attached` | Deletes a detached volume and its data, or an attached one no machine holds since the host was restored from a backup. There is no restore. |
| `POST` `environments/{environment}/volumes/{volume}/move` | `moveVolume` | `volumes.move` | `admin` † | `MoveVolume` | 200 `Volume` | `volume_attached` | Attaches a volume to another need of the same access that has none: how a renamed need keeps its data. The next deployment carries it. |
| `GET` `projects/{project}/volumes` | `listProjectVolumes` | `volumes` | `viewer` | `cursor`, `limit`, `app` | 200 `VolumePage` | none | Every volume of the project, of deleted environments that can be restored too: what deleting destroys. |
| `GET` `environments/{environment}/need-claims` | `listNeedClaims` | `needClaims` | `viewer` | `cursor`, `limit` | 200 `NeedClaimPage` | none | The environment's need claims, the detached ones until they are deleted. |
| `DELETE` `environments/{environment}/need-claims/{claim}` | `deleteNeedClaim` | `needClaims` | `admin` † | nothing | 202 `NeedClaim` | `need_claim_attached` | Deletes a detached claim and what it holds, now, through its provisioner. There is no restore. |
| `GET` `projects/{project}/need-claims` | `listProjectNeedClaims` | `needClaims` | `viewer` | `cursor`, `limit` | 200 `NeedClaimPage` | none | Every need claim of the project, of deleted environments that can be restored too: what deleting destroys. |

#### Content

| Request | Id | Feature | Role | Sends | Answers | Refuses | Meaning |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `HEAD` `projects/{project}/archives/{digest}` | `headArchive` | `archives` | `deployer` | nothing | 200 no body | none | Whether the project holds the archive, an application or a source one; 404 when not. |
| `PUT` `projects/{project}/archives/{digest}` | `putArchive` | `archives` | `deployer` | bytes | 200 no body; 201 no body | `archive_digest_mismatch`, `archive_too_large`, `storage_full` | Stores an archive under its digest, read as its media type says: an application archive, or a source archive (`source`, where `versionTypes` holds it); 201 when new, 200 when the project holds it. Nothing is kept of a refused or cut-off upload. |
| `GET` `projects/{project}/archives/{digest}` | `getArchive` | `archives` | `deployer` | nothing | 200 bytes; 206 bytes | none | The archive's bytes, as the media type it was stored as; `Range` is honoured. |
| `GET` `telo-versions` | `listTeloVersions` | `teloVersions` | any credential | `cursor`, `limit` | 200 `TeloReleasePage` | none | The telo releases the host can run. |

#### Administration

| Request | Id | Feature | Role | Sends | Answers | Refuses | Meaning |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` `targets` | `listTargets` | `targets` | `admin` of the host | `cursor`, `limit` | 200 `TargetPage` | none | Targets, and on the first page every driver one may have. |
| `POST` `targets` | `createTarget` | `targets` | `admin` of the host | `CreateTarget`; `Idempotency-Key` honoured | 201 `Target`, `ETag` | `slug_taken`, `base_domain_in_use` | Registers a target. With an agent's driver, or with none named, it awaits an enrollment. A name another target has is `slug_taken`. |
| `GET` `targets/{target}` | `getTarget` | `targets` | `admin` of the host | nothing | 200 `Target`, `ETag` | none | A target. |
| `PATCH` `targets/{target}` | `updateTarget` | `targets` | `admin` of the host | `UpdateTarget`; `If-Match` required | 200 `Target`, `ETag` | `slug_taken`, `base_domain_in_use` | Changes a target. Settings the driver refuses are 422 `validation_failed`. |
| `DELETE` `targets/{target}` | `deleteTarget` | `targets` | `admin` of the host | nothing | 202 `Target` | `environment_exists`, `target_hosts_control_plane` | Removes a target no environment, restorable or not, is bound to, no stage names and no volume is on. Each of its base domains goes to the one target running apps under it, which forwards the rest; while apps on more than one other target have addresses under one, it is `environment_exists`. With an agent it answers with `deletedAt` set: the target takes nothing more, and its agent is asked to remove everything the host put on its machine, itself included, volumes and identity too; the target is gone once the agent says it did. With none it is gone at once. |
| `POST` `targets/{target}/test` | `testTarget` | `targets` | `admin` of the host | `Empty` | 202 `TargetTest` | none | Tests it; one already running absorbs the request. |
| `POST` `targets/{target}/enrollments` | `createEnrollment` | `targets` | `admin` of the host | `Empty` | 201 `Enrollment` | none | A single-use enrollment token, valid 15 minutes; a host may say otherwise in `expiresAt`. It replaces an unused one; the agent stays until another enrolls. 404 `feature_unsupported` for a target the host connects to itself. |
| `DELETE` `targets/{target}/agent` | `revokeAgent` | `targets` | `admin` of the host | nothing | 204 no body | none | Ends the agent's identity and its unused enrollment. What runs keeps running. A deleted target goes with it, at once. |
| `PUT` `targets/{target}/drain` | `drainTarget` | `targets.drain` | `admin` of the host | `SetDrain` | 200 `Target` | `placement_required`, `need_offering_exists` | Drains a target: it takes no new environment, every stage and the default placement naming it name the destination, and everything bound to it moves there, a few at a time, each a deployment (trigger `drain`) whose new instances are ready before the old stop. A move that fails leaves its environment serving where it was. Sent again, it tries the blocked ones again. A target that forwards addresses for apps moved off it may be drained to any target. Refused while the target holds the environment of a need offering. |
| `DELETE` `targets/{target}/drain` | `undrainTarget` | `targets.drain` | `admin` of the host | nothing | 200 `Target` | none | Stops the drain: the target takes new environments again, moves not yet being put in place are canceled, and what moved stays where it is. |
| `GET` `targets/{target}/environments` | `listTargetEnvironments` | `targets.drain` | `admin` of the host | `cursor`, `limit`, `deleted` | 200 `TargetEnvironmentPage` | none | The environments bound to the target, by id, and while it is drained those its drain moved away, each with its move. |
| `GET` `targets/{target}/forwards` | `listForwards` | `targets.drain` | `admin` of the host | `cursor`, `limit` | 200 `ForwardPage` | none | The addresses the target answers for environments that run elsewhere now, each handed to the edge of the target it runs on, with the DNS record that leads it there and whether it still does. |
| `GET` `targets/{target}/sessions` | `listTargetSessions` | `sessions` | `admin` of the host | `cursor`, `limit` | 200 `TargetSessionPage` | none | The editor sessions placed on the target, oldest first, each with its owner: what deleting the target deletes with it. |
| `GET` `base-domains` | `listBaseDomains` | `baseDomains` | `admin` of the host | `cursor`, `limit` | 200 `BaseDomainPage` | none | Base domains. |
| `POST` `base-domains` | `createBaseDomain` | `baseDomains` | `admin` of the host | `CreateBaseDomain`; `Idempotency-Key` honoured | 201 `BaseDomain` | `base_domain_in_use`, `address_in_use` | Adds one. |
| `GET` `base-domains/{baseDomain}` | `getBaseDomain` | `baseDomains` | `admin` of the host | nothing | 200 `BaseDomain` | none | A base domain. |
| `DELETE` `base-domains/{baseDomain}` | `deleteBaseDomain` | `baseDomains` | `admin` of the host | nothing | 204 no body | `base_domain_in_use` | Removes one no target serves and no environment has an address under. |
| `POST` `base-domains/{baseDomain}/verify` | `verifyBaseDomain` | `baseDomains` | `admin` of the host | `Empty` | 200 `BaseDomain` | `base_domain_in_use` | Checks it now; `lastCheck` says what was found. |
| `GET` `need-offerings` | `listNeedOfferings` | `needOfferings` | `admin` of the host | `cursor`, `limit` | 200 `NeedOfferingPage` | none | The host's need offerings, oldest first. |
| `POST` `need-offerings` | `createNeedOffering` | `needOfferings` | `admin` of the host | `CreateNeedOffering` | 201 `NeedOffering` | `slug_taken`, `need_offering_exists` | Registers the environment of a provisioner under a name. The environment's current, healthy version must declare exactly one port of protocol `telo.run/provisioner+http` (422 `validation_failed` at `/body/environmentId`); one that holds an offering is `need_offering_exists`, a name another has `slug_taken`. |
| `GET` `need-offerings/{offering}` | `getNeedOffering` | `needOfferings` | `admin` of the host | nothing | 200 `NeedOffering` | none | A need offering. |
| `PATCH` `need-offerings/{offering}` | `updateNeedOffering` | `needOfferings` | `admin` of the host | `UpdateNeedOffering` | 200 `NeedOffering` | none | Replaces the projects that may make new claims from it; the last write wins. Claims it holds stay. |
| `DELETE` `need-offerings/{offering}` | `deleteNeedOffering` | `needOfferings` | `admin` of the host | nothing | 204 no body | `need_claim_exists` | Removes an offering that holds no claim, a detached one included. |
| `GET` `tokens` | `listTokens` | `tokens` | `admin` of the host | `cursor`, `limit` | 200 `TokenPage` | none | Deploy tokens, without their secrets. |
| `POST` `tokens` | `createToken` | `tokens` | `admin` of the host | `CreateToken` | 201 `CreatedToken` | none | Makes a token and shows it once. |
| `DELETE` `tokens/{token}` | `revokeToken` | `tokens` | `admin` of the host | nothing | 204 no body | none | Ends a token at once. |
| `GET` `trusts` | `listTrusts` | `trusts` | `admin` of the host | `cursor`, `limit` | 200 `TrustPage` | none | Trusts. |
| `POST` `trusts` | `createTrust` | `trusts` | `admin` of the host | `CreateTrust`; `Idempotency-Key` honoured | 201 `Trust` | none | Trusts an issuer's tokens. |
| `DELETE` `trusts/{trust}` | `deleteTrust` | `trusts` | `admin` of the host | nothing | 204 no body | none | Ends a trust, and every token obtained by it. |
| `GET` `audit` | `listAudit` | `audit` | `admin` of the host | `cursor`, `limit`, `action`, `actorId`, `since`, `until` | 200 `AuditPage` | none | What was done, newest first. |

<!-- end requests -->

### 15.1 Query parameters

<!-- begin query -->

| Parameter | Of | Meaning |
| --- | --- | --- |
| `project` | `lookup` | An id or a slug. Required. |
| `stage` | `lookup` | An id or a slug; the project's default stage when left out. |
| `app` | `lookup` | An id or a slug. |
| `cursor` | 28 collections | The cursor of an earlier page. |
| `limit` | 28 collections | At most this many; 50 when left out. (1 to 100) |
| `deleted` | `listApps` | The deleted apps that can still be restored instead; needs `admin` and the feature `restore`. |
| `purge` | `deleteApp`, `deleteEnvironment` | Destroys its data, values, need claims and history now. Needs the feature `purge`. |
| `deleted` | `listEnvironments` | The deleted environments that can still be restored instead; needs `admin` and the feature `restore`. |
| `follow` | `streamLogs` | Keep following after the backlog; true when left out. |
| `since` | `streamLogs` | The earliest line, inclusive. |
| `until` | `streamLogs` | The latest line, inclusive; only with `follow=false`. |
| `tail` | `streamLogs` | The newest lines of each instance's backlog; 100 when left out. (0 to 1000) |
| `instance` | `streamLogs` | Only these instances; repeat it. |
| `minSeverity` | `streamLogs` | Leaves out records below it; lines that are not records pass. (1 to 24) |
| `q` | `streamLogs` | Only lines holding this text, whatever its case. |
| `name` | `listVariables` | Only this one. |
| `app` | `listProjectVolumes` | Only this app's. |
| `deleted` | `listTargetEnvironments` | The deleted environments that can still be restored instead. |
| `action` | `listAudit` | Only this action. |
| `actorId` | `listAudit` | Only this principal's. |
| `since` | `listAudit` | From then, inclusive. |
| `until` | `listAudit` | Until then, exclusive. |

<!-- end query -->

## 16. Event streams

`streamDeploymentEvents` and `streamLogs` answer `text/event-stream`: UTF-8, each event one `data` line of JSON and, where it can be resumed after, an `id`. There is no `event` field: a log event's kind is its `type`.

- `Last-Event-ID` resumes after that event, with the same parameters; it wins over `since` and `tail`.
- A comment is sent every 20 seconds. A client that hears nothing for 60 opens the stream again.
- The stream is closed when the credential it was opened with expires, and may be at any time: a client opens it again after the last event it has.
- 204 when nothing can follow: a finished deployment after its last event, an environment that is suspended or has nothing deployed. An environment scaled to zero (§9) answers a stream.
- A client ignores an event `type`, and a deployment event's `status`, it does not know.

A deployment event is `{ seq, at, status, message, code, detail }`, its `id` the `seq`; `message`, `code` and `detail` as in §8.4. The stream ends after the event of the status that ended it.

Log events are `line` (with an `id`), `instance`, `gap`, `live` (once, after the backlog, when following) and `end` (the last). Reading logs takes `deployer`, `admin` in a protected stage: they hold what the application prints. Filters run where the lines are read. `until` is only for `follow=false` (400 `validation_failed` otherwise). Lines are delivered at most once; where some are missing a `gap` says so. `end` with `target_unreachable` or `source_unavailable` is worth opening again after a pause.

## 17. Versioning

- A response, an event, a code, a feature, a known value and an authorization type may be added at any time. A new request, or a new member, parameter or variant of one, comes with a feature that advertises it: a client sends it to no host that does not.
- A change a conforming reader could not take is a new **generation**, at a `url` of its own. A host serves the generation before it for at least 180 days after.
- Nothing is removed within a generation.

## 18. The package

- `REQUESTS`, `MEMBER_FEATURES`: the request table and the members a feature advertises, as data both sides use; `requestUrl`, `matchRequest`, `missingFeatures`, `permits`.
- `FEATURES`, `PROBLEMS`, `OUTCOMES`, `ROLES`, `TRIGGERS`, `DEPLOYMENT_STATUSES`, `VERSION_TYPES`, `AUTHORIZATION_TYPES`: the codes and lists. Each but `ROLES` is an open set.
- `certificatesUrl`, `readCertificates`, `CERTIFICATES_PATH`: the authorities of a host whose tokens carry a `ca` (§3.2).
- `normalizeAddress`, `sameAddress`, `discoveryUrl`, `sharesOrigin`; `encodeToken`, `decodeToken`, `decodeTokens`; `isId`, `idFrom`; `effectiveRole` (the role of §3.3, from the sources and a place); `parseProblem`, `problem`, `isRetryable`, `retryAfter`; `etagOf`, `versionOfEtag`, `isIdempotencyKey`; `EventStreamDecoder`, `encodeEvent`, `encodeComment`; `isFinished`; `withoutCredentials`.
- `violations(definition, value)`, `queryViolations(id, query)`: what is wrong with a body or a request's query parameters, by JSON Pointer; empty when it is valid, at most 64 otherwise. This is what a host holds a request to.
- A type per definition, and `RequestShapes`, the body and the answer of each request.
- `@telorun/deploy-protocol/conformance`: `runConformance({ address, token, version? })` checks a live host and reports each check as passed, failed or skipped. `telo-deploy-conformance <address>` runs it, reading the admin token from `TELO_DEPLOY_TOKEN`. It works in a project it makes and removes, where the host creates projects. Without a `version` the checks that need something running are skipped.
- `@telorun/deploy-protocol/fixture-host` (Node): `startFixtureHost()`, an in-memory host of exactly the ten required requests on a loopback port, for testing a client. It runs nothing. `judge` and `roleSources` are how it refuses a request by §3.3.

The schema is written in a part of JSON Schema draft-07: `$ref` to a definition, `type`, `const` and `enum` of scalars, the bounds of text, numbers, lists and objects, `pattern`, `format: date-time`, `properties`, `required`, `additionalProperties`, `propertyNames`, `dependencies`, `items`, `uniqueItems`, `allOf`, `anyOf`, `not`, `if` / `then`. Any other keyword is refused where it is met, and so is another `format`: one nothing reads would pass silently. An integer is one JavaScript holds exactly. A `pattern` holds nothing JavaScript's engine and Rust's read differently: no `\s`, `\w`, `\b`, `.` outside a set, lookaround or backreference. The same part is what a target driver's `settingsSchema` may be written in.

### Rust

The crate `telorun-deploy-protocol` is the twin: the same tables, codes and helpers under their Rust names (`effective_role` among them), rendered from the same schema and held to the same vectors. It does no I/O and chooses no TLS provider or runtime.

- `shapes` holds a type per definition. A request's is closed (`deny_unknown_fields`) and an answer's open; a known word is a variant and any other is carried in `Other`, as is an object of a kind not known. `read_shape::<T>(value)` holds a body to its definition first, so a refusal names every member at fault, and then reads it.
- `RequestId`, `Feature`, `ProblemCode` and `OutcomeCode` are the words of this generation; `RequestId::definition()`, `ProblemCode::info()` and `OutcomeCode::info()` are their rows. `match_request` finds a request, `missing_features` what it takes, `problem(code)` the refusal.
- The schema's nodes are `static` data: nothing is parsed or held on the heap but a pattern, once it is first met. `SchemaNode::read(schema)` reads a schema that arrived into the same nodes, under the same rules, and `SchemaError` names the keyword it refuses.
- `EventStreamDecoder` refuses an event over `MAX_EVENT_BYTES` (4 MiB), and `retry_after` answers at most 24 hours.

```ts
import { discoveryUrl, requestUrl, missingFeatures } from "@telorun/deploy-protocol";

const discovery = await (await fetch(discoveryUrl("https://telo.apps.example.com"))).json();
const { url } = discovery.generations.find(({ generation }) => generation === 1);
if (missingFeatures("promote", {}, discovery.features).length === 0) {
  await fetch(requestUrl(url, "promote", { environment }), { method: "POST", headers, body });
}
```

`node scripts/render.mjs` writes the types, the tables and the codes from the schema.

## 19. Shapes

`Request, closed.` marks what a client sends; everything else is a response and open. A member marked `?` may be left out; "or null" never means left out.

<!-- begin shapes -->

##### Id

An opaque id: a kind prefix, `_`, and 8 to 64 letters and digits. String (`^[a-z]{3,4}_[A-Za-z0-9]{8,64}$`).

##### Timestamp

An RFC 3339 instant in UTC. String.

##### Digest

`sha256:` and 64 lowercase hex digits. String (`^sha256:[0-9a-f]{64}$`).

##### DisplayName

What a person reads: 1 to 100 characters, no control character, no space at either end. String (1 to 100 characters, `^[^ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\u0000-\u001f\u007f]([^\u0000-\u001f\u007f]*[^ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\u0000-\u001f\u007f])?$`).

##### Slug

The name a project, stage or app is addressed by: lowercase letters, digits and hyphens, unique among the live ones of its parent. String (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`).

##### TeloVersion

An exact telo release, `0.150.0` or `0.150.0-rc.2`, or the identity of a build made while one is pending, `0.150.0+unreleased`. String (`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-rc\.(0|[1-9]\d*))?(\+unreleased)?$`).

##### NeedPath

The path of a need, as `telo needs report` prints it: identifiers joined by dots. String (0 to 512 characters, `^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$`).

##### HostName

A domain name, lowercase IDNA, no trailing dot; `*.` and a name for every host one label under it. String (0 to 253 characters, `^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`).

##### PlainHostName

A domain name that is not a wildcard. String (0 to 253 characters, `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`).

##### VariableName

The name of an environment variable. String (0 to 256 characters, `^[A-Za-z_][A-Za-z0-9_]*$`).

##### OciRepository

`host[:port]/path`, with no scheme, tag or digest. String (0 to 255 characters, `^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?(/[a-z0-9]+([._-]+[a-z0-9]+)*)+$`).

##### Role

A role, weakest first. `"viewer"` or `"deployer"` or `"admin"`.

##### ResourceVersion

What `If-Match` names; also the `ETag`. Integer (at least 1).

##### Discovery

What a host answers at its well-known address.

| Member | Type | Meaning |
| --- | --- | --- |
| `protocol` | `"telo-deploy"` |  |
| `address` | string | The host's address, normalized; it equals the one asked. |
| `generations` | list of object: `generation` integer, `url` string | Every generation served. |
| `runner?` | string | Where the host serves the runner protocol (editor sessions), of the address's origin and ending in `/`; with the feature `sessions`. |
| `name` | string | What to call the host. |
| `version` | string | The host's own version; for display only. |
| `features` | list of string | The optional parts the host serves. |
| `versionTypes` | list of string, known: `archive`, `oci`, `source` | The types of version a deployment may name. |
| `authorization` | list of `Authorization` | How to obtain a credential, in the host's order of preference; a client takes the first type it can use and skips types it does not know. |

##### Authorization

One way to obtain a credential.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | string, known: `token`, `sign-in-code`, `id-token`, `oauth` |  |
| `url?` | string | `sign-in-code`, `id-token`: where the exchange is posted. |
| `issuer?` | string | `oauth`: the authorization server. |
| `clientId?` | string | `oauth`: the client to act as. A host may list one entry per client, `telo-cli` and `studio`. |
| `resource?` | string | `oauth`: the resource the access token is for. |
| `scopes?` | list of string | `oauth`: the scopes to ask for. |

##### SignInCodeExchange

The exchange of a sign-in code. Closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `code` | string (1 to 4096 characters) | The whole code, `tsc_…`. |

##### IdTokenExchange

The exchange of an identity token. Closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `token` | string (1 to 16384 characters) | The identity token, a JWT. |

##### IssuedToken

A deploy token, shown once.

| Member | Type | Meaning |
| --- | --- | --- |
| `token` | string | The whole token, `tdt_…`. |
| `expiresAt` | `Timestamp` or null | When it stops working, null when only disuse ends it. |

##### Problem

An error (RFC 9457). Read `code`, never `type` or `title`.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | string | `about:blank`, or a URL describing the code. |
| `title` | string | A short phrase. |
| `status` | integer (400 to 599) | The HTTP status. |
| `code` | string (`^[a-z][a-z0-9_]*$`) | A code of the problem table, or one the host adds. |
| `detail?` | string | A sentence for a person. |
| `errors?` | list of object: `pointer` string, `code` string, `message` string | What is wrong, member by member. |

##### Principal

Who made a request.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | string, known: `token`, `user`, `workload`, `agent`, `system` | `token`: a deploy token. `user`: a person who signed in. `workload`: a job trusted by its identity token. `agent`: a target's agent. `system`: the host itself. |
| `id` | string | Stable for the principal; a `user`'s is the account's id. |
| `name` | string or null | What to call it. |

##### Access

What the credential may do.

| Member | Type | Meaning |
| --- | --- | --- |
| `principal` | `Principal` |  |
| `role` | string, known: `viewer`, `deployer`, `admin` or null | The role the credential has outside memberships: null where it has none, and where the account is a member of any project, unless the role is `admin` limited to nothing. `Project.role` and `Stage.role` say what the caller may do. |
| `projects` | list of `Id` or null | The only projects reached; null for no such limit, and with a null `role`. |
| `stages` | list of `Id` or null | The only stages in which it may do more than a viewer; null for no such limit, and with a null `role`. |
| `expiresAt` | `Timestamp` or null | When the credential stops working; null when only disuse ends it. |
| `canCreateProjects?` | boolean | Whether this credential may create a project. |
| `consoleUrl?` | string or null | Where the account behind the credential administers the host in a browser; null for a deploy token, an account that administers nothing, and a host with no such page. |

##### Lookup

What names or ids stand for; each null when there is none the caller may see.

| Member | Type | Meaning |
| --- | --- | --- |
| `project` | `Project` or null |  |
| `stage` | `Stage` or null | The stage named, or the default stage when none was named; null when it is not there. |
| `app` | `App` or null |  |
| `environment` | `Environment` or null | The app's environment in that stage. |

##### Range

Both ends included.

| Member | Type | Meaning |
| --- | --- | --- |
| `min` | integer |  |
| `max` | integer |  |

##### Limits

What one environment may ask for where it runs.

| Member | Type | Meaning |
| --- | --- | --- |
| `instances` | `Range` |  |
| `cpuMillicores` | `Range` |  |
| `memoryMiB` | `Range` |  |
| `scaleToZero` | string, known: `required`, `optional`, `unavailable` | Whether an environment there scales to zero: `required` (every one does), `optional` (the deployer chooses) or `unavailable` (the host or its agent cannot). |

##### StorageOffering

A kind of storage a volume may be made of.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | string |  |
| `name` | string |  |
| `access` | list of string, known: `single-writer`, `shared` |  |
| `defaultFor` | list of string, known: `single-writer`, `shared` | The accesses it is taken for when none is named. |
| `expandable` | boolean | Whether its volumes can grow. |
| `guarantee` | string, known: `single-machine`, `replicated`, `multi-zone` |  |
| `performance` | string, known: `standard`, `high` |  |

##### NeedOffering

A host's registration of a provisioner's environment under a name: what a need's claim is made from. `type`, `version`, `features` and `external` are what the provisioner last answered, null until its first answer.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` | Starts with `nof_`. |
| `name` | `NeedOfferingName` |  |
| `environmentId` | `Id` | The provisioner's environment. |
| `targetId` | `Id` | The target it runs on. |
| `allowedProjectIds` | list of `Id` or null | The projects that may make new claims from it: null for every project, empty for none. |
| `type` | `NeedType` or null | What it supplies; fixed at the first answer. |
| `version` | string or null | The version of what the provisioner runs. |
| `features` | list of string or null | The need features it carries. |
| `external` | boolean or null | Whether its claims get a value set for claimants on other targets. |
| `available` | boolean | Whether it takes new claims: its type known, its port there, and its environment neither deleted nor suspended. No health moves it. |
| `message` | string or null | Why it is not available, or what the last read of the provisioner failed with. |

##### OpenNeedOffering

A need offering a new claim could be made from, as a viewer sees it: no environment, target, project or message.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `NeedOfferingName` |  |
| `type` | `NeedType` |  |
| `version` | string |  |
| `features` | list of string |  |

##### PlacementStorage

The storage of a placement.

| Member | Type | Meaning |
| --- | --- | --- |
| `offerings` | list of `StorageOffering` |  |
| `sizeGib` | `Range` or null | What one volume may hold; null when none can be made. |
| `totalGib` | integer or null | What every volume may hold together; null for no such limit. |

##### PlacementProvider

Who provides a placement that is not the host's own.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | string |  |
| `verified` | boolean |  |

##### Placement

Where an environment runs.

**TargetPlacement** On a target.

| Member | Type | Meaning |
| --- | --- | --- |
| `kind` | `"target"` |  |
| `targetId` | `Id` |  |
| `namespace` | string or null | The namespace shared on the target; null when each environment has its own. |
| `name` | string | What to call it. |
| `provider` | `PlacementProvider` or null |  |
| `isolated?` | boolean or null | Whether the target isolates what runs there, as `Target.isolated`; null when not known. |

**SubscriptionPlacement** On a subscription.

| Member | Type | Meaning |
| --- | --- | --- |
| `kind` | `"subscription"` |  |
| `subscriptionId` | `Id` |  |
| `status` | string, known: `active`, `ending`, `ended` |  |
| `endsAt` | `Timestamp` or null |  |
| `name` | string | What to call it. |
| `provider` | `PlacementProvider` or null |  |

##### PlacementChoice

A placement, as a request names it. Request, closed.

**TargetChoice** 

| Member | Type | Meaning |
| --- | --- | --- |
| `kind` | `"target"` |  |
| `targetId` | `Id` |  |
| `namespace?` | string (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`) | Needs a target whose driver offers namespaces. |

**SubscriptionChoice** 

| Member | Type | Meaning |
| --- | --- | --- |
| `kind` | `"subscription"` |  |
| `subscriptionId` | `Id` |  |

##### PlacementOption

A placement a stage may name.

| Member | Type | Meaning |
| --- | --- | --- |
| `placement` | `Placement` |  |
| `limits` | `Limits` |  |
| `defaults` | object: `replicas` integer, `cpuMillicores` integer, `memoryMiB` integer | What a new environment there starts with. |
| `storage` | `PlacementStorage` |  |
| `allowedNamespaces` | list of string | Namespaces a stage may name: a name, a prefix ending in `*`, or `*`. |
| `isDefault` | boolean | Whether it is the host's default placement. |

##### PlacementOptionPage

Placements.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `PlacementOption` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### DefaultPlacement

Where the first stage of a new project runs when its request names no placement.

| Member | Type | Meaning |
| --- | --- | --- |
| `placement` | `Placement` |  |
| `limits` | `Limits` |  |
| `storage` | `PlacementStorage` |  |
| `usable` | boolean | Whether a new project may still be placed there. |
| `setAt` | `Timestamp` |  |
| `setBy` | `Principal` |  |

##### SetDefaultPlacement

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `placement` | `PlacementChoice` |  |

##### Project

A project.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `name` | `DisplayName` |  |
| `slug` | `Slug` |  |
| `defaultStageId` | `Id` or null | The stage a request without one means; null for none. |
| `role` | string, known: `viewer`, `deployer`, `admin` | The caller's role for what belongs to the project as a whole; an `admin` limited to stages reads `deployer`. |
| `version` | `ResourceVersion` |  |
| `createdAt` | `Timestamp` |  |
| `updatedAt` | `Timestamp` |  |

##### ProjectPage

Projects the caller may see.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Project` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateProject

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `DisplayName` |  |
| `slug?` | `Slug` | Derived from `name` when left out; a name that gives none is 422 `validation_failed` at `/body/slug`. |
| `placement?` | `PlacementChoice` | Where its first stage runs. |
| `stage?` | object: `name` `DisplayName`, `slug?` `Slug` | Its first stage; `Production` (`production`) when left out. |

##### UpdateProject

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name?` | `DisplayName` |  |
| `slug?` | `Slug` |  |

##### Stage

A stage.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `projectId` | `Id` |  |
| `name` | `DisplayName` |  |
| `slug` | `Slug` |  |
| `position` | integer (at least 1) | Its place in the project's order, 1 for the first. Not part of `version`. |
| `isDefault` | boolean | Whether it is the project's default stage. Not part of `version`. |
| `protected` | boolean | Changing anything in it needs `admin`, or a `deployer` whose stage limit names it. |
| `role?` | string, known: `viewer`, `deployer`, `admin` | The role the caller's requests in the stage are judged by, limits and protection applied; a host with `members` always sends it. |
| `placement` | `Placement` | Where environments created in it from now on run. |
| `version` | `ResourceVersion` |  |
| `createdAt` | `Timestamp` |  |
| `updatedAt` | `Timestamp` |  |

##### StageList

Every stage of the project, in its order; never paginated.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Stage` |  |

##### CreateStage

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `DisplayName` |  |
| `slug?` | `Slug` |  |
| `placement?` | `PlacementChoice` | Needed when the project may use several and none is the default. |
| `protected?` | boolean | Needs the feature `stages.protected`. |

##### UpdateStage

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name?` | `DisplayName` |  |
| `slug?` | `Slug` |  |
| `placement?` | `PlacementChoice` | Another target is refused `stage_in_use` while an environment of it that is not deleted has a deployment; otherwise its apps follow the stage. Another `namespace` on the same target, and a change to or from a subscription, is for environments created from now on; none moves. |
| `protected?` | boolean | Needs the feature `stages.protected`. |

##### SetStageOrder

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `stageIds` | list of `Id` (at most 1000) | Every stage of the project, in the new order. |

##### SetDefaultStage

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `stageId` | `Id` |  |

##### MoveStage

Where to move a stage. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `placement` | object: `kind` `"target"`, `targetId` `Id` | The target. Its namespace stays on the stage's own target; on another it is the one the host gives where none is named. |

##### AppSource

Where an app comes from.

**WorkspaceSource** A directory of a workspace.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"workspace"` |  |
| `path` | string or null | The Application's workspace-relative path, `.` at the root; null outside a workspace. |
| `name` | string | Its `metadata.name`. |

**OciSource** A published application.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"oci"` |  |
| `ref` | `OciRepository` |  |

##### AppSourceChoice

A source, as a request names it. Request, closed.

**WorkspaceSourceChoice** 

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"workspace"` |  |
| `path?` | string (1 to 1024 characters) | Workspace-relative, `/`-separated. |
| `name` | string (0 to 256 characters, `^[A-Za-z_][A-Za-z0-9_]*$`) | The Application's `metadata.name`. |

**OciSourceChoice** 

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"oci"` |  |
| `ref` | `OciRepository` |  |

##### App

An app.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `projectId` | `Id` |  |
| `name` | `DisplayName` |  |
| `slug` | `Slug` |  |
| `source` | `AppSource` |  |
| `deletedAt` | `Timestamp` or null |  |
| `restorableUntil` | `Timestamp` or null | Until when it can be restored; null when it is live or cannot be. |
| `version` | `ResourceVersion` |  |
| `createdAt` | `Timestamp` |  |
| `updatedAt` | `Timestamp` |  |

##### AppPage

Apps of the project.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `App` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateApp

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `DisplayName` |  |
| `slug?` | `Slug` |  |
| `source` | `AppSourceChoice` |  |
| `missingPaths?` | list of string (at most 1000) | Source paths recorded for the project's apps that the caller's checkout does not have; a client deploying from a checkout always sends it. |
| `acceptSource?` | boolean | A person has said this is a new app: the mismatch is not refused. |

##### UpdateApp

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name?` | `DisplayName` |  |
| `slug?` | `Slug` |  |
| `source?` | `AppSourceChoice` | The same app, moved or renamed. |

##### Timeouts

The bounds of a rollout, in seconds.

| Member | Type | Meaning |
| --- | --- | --- |
| `startSeconds` | integer | Until an instance is ready. A new environment starts with 300. |
| `drainSeconds` | integer | From losing traffic to being stopped. A new environment starts with 10. |
| `stopSeconds` | integer | Until a stopping instance is killed. A new environment starts with 60. |

##### ConfigurationChange

What is saved and not deployed. Names only; every list empty when the host knows that something changed and not what.

| Member | Type | Meaning |
| --- | --- | --- |
| `variables` | list of string |  |
| `needs` | list of string | Need paths. |
| `resources` | list of string, known: `cpuMillicores`, `memoryMiB`, `timeouts` |  |
| `volumes` | list of string | Need paths of durable directories. |

##### Environment

One app in one stage.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `projectId` | `Id` |  |
| `appId` | `Id` |  |
| `stageId` | `Id` |  |
| `protected` | boolean | Its stage's protection. |
| `placement` | `Placement` |  |
| `limits` | `Limits` |  |
| `storage` | `PlacementStorage` |  |
| `needOfferings` | list of `OpenNeedOffering` | The offerings a new claim of this environment could be made from, oldest first; empty on a host without the feature `needOfferings`. |
| `label` | string or null | The label its addresses are made of, fixed for its life; null where the host makes none. |
| `url` | string or null | Its main public address; null without one. |
| `replicas` | integer | Instances asked for while it runs; the instances a connection starts while scaled to zero. |
| `readyReplicas` | integer or null | Instances ready when last seen; 0 while scaled to zero. |
| `cpuMillicores` | integer |  |
| `memoryMiB` | integer |  |
| `timeouts` | `Timeouts` or null | Null where the host fixes them. |
| `suspended` | boolean |  |
| `suspendedReason` | string, known: `requested`, `restored`, `finished` or null | Why it is suspended: `requested` by `suspend`, `restored` by a restore, `finished` because its app ended by itself on a desktop and the user closed it. Null exactly when `suspended` is false. |
| `health` | string, known: `unknown`, `healthy`, `degraded`, `missing` | Keeps its last observed value while scaled to zero. |
| `healthCheckedAt` | `Timestamp` or null | The time of that check; kept while scaled to zero. |
| `scaleToZero` | boolean | Whether scale to zero is in force: true where `limits.scaleToZero` is `required`, false where it is `unavailable`, the stored setting where `optional`. |
| `scaledToZero` | boolean | True from when the last instance stopped for want of connections until an instance is ready again; false while suspended and where scale to zero is not in force. |
| `scaleStatus` | string, known: `applied`, `pending`, `failing` | Whether what runs is what was asked: `replicas` instances, none while scaled to zero; while scaled to zero, whether the last start on a connection failed. |
| `scaleErrorCode` | string or null | An outcome code; set exactly while `failing`. |
| `scaleErrorMessage` | string or null | One complete sentence, as in §8.4, saying why the scale or the start failed; null unless `failing`. |
| `scaleErrorDetail` | string or null (0 to 1000 characters) | What failed, in its own words, withheld by the side of `scaleErrorCode` as in §8.4; null when the host has nothing to tell, and unless `failing`. |
| `currentDeploymentId` | `Id` or null | The last deployment that became healthy. |
| `latestDeploymentId` | `Id` or null | The newest, of any status. |
| `configurationChanged` | `ConfigurationChange` or null | Null when the current deployment holds every saved value, and without one. |
| `deletedAt` | `Timestamp` or null |  |
| `restorableUntil` | `Timestamp` or null |  |
| `version` | `ResourceVersion` |  |
| `createdAt` | `Timestamp` |  |
| `updatedAt` | `Timestamp` |  |

##### EnvironmentPage

Environments of the app.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Environment` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateEnvironment

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `stageId` | `Id` |  |
| `replicas?` | integer (1 to 1000) |  |
| `cpuMillicores?` | integer (at least 1) |  |
| `memoryMiB?` | integer (at least 1) |  |

##### UpdateEnvironment

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `cpuMillicores?` | integer (at least 1) |  |
| `memoryMiB?` | integer (at least 1) |  |
| `timeouts?` | object: `startSeconds?` integer, `drainSeconds?` integer, `stopSeconds?` integer | Refused where `Environment.timeouts` is null. |

##### DeploymentSummary

A deployment, in short.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `trigger` | `Trigger` |  |
| `status` | `DeploymentStatus` |  |
| `version` | `Version` |  |
| `runtime` | `Runtime` or null |  |
| `provenance` | `Provenance` or null |  |
| `errorCode` | string or null |  |
| `createdAt` | `Timestamp` |  |
| `finishedAt` | `Timestamp` or null |  |

##### AppDeploymentState

An app and what each of its environments runs.

| Member | Type | Meaning |
| --- | --- | --- |
| `app` | `App` |  |
| `environments` | list of object: `environment` `Environment`, `currentDeployment` `DeploymentSummary` or null, `latestDeployment` `DeploymentSummary` or null | In the order of their stages. |

##### DeploymentStatePage

The project's apps, in the order `projects/{project}/apps` lists them.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `AppDeploymentState` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### Trigger

What made a deployment. String, known: `deploy`, `promote`, `redeploy`, `rollback`, `restart`, `addresses`, `resume`, `drain`, `claims`, `move`.

##### DeploymentStatus

Where a deployment is. String, known: `queued`, `resolving`, `preparing`, `applying`, `progressing`, `healthy`, `failed`, `canceled`, `superseded`.

##### Version

What is deployed.

**ArchiveVersion** An application archive of the project.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"archive"` |  |
| `digest` | `Digest` |  |

**OciVersion** A published application.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"oci"` |  |
| `ref` | `OciRepository` |  |
| `version` | string | The tag or digest asked for. |
| `digest` | `Digest` or null | The manifest digest it resolved to. |
| `integrity` | string or null | The pin it was held to, `sha256-…` of the published `telo.yaml`. |

**SourceVersion** A source archive of the project, built by the deployment's telo.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"source"` |  |
| `digest` | `Digest` |  |
| `archive` | `Digest` or null | The application archive built from it, null until it is built. |

##### VersionChoice

A version, as a request names it. Request, closed.

**ArchiveVersionChoice** 

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"archive"` |  |
| `digest` | `Digest` |  |

**OciVersionChoice** 

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"oci"` |  |
| `version` | string (`^([A-Za-z0-9_][A-Za-z0-9._-]{0,127}\|sha256:[0-9a-f]{64})$`) | A tag, or a manifest digest. |
| `ref?` | `OciRepository` | The app's own when left out. |
| `integrity?` | string (`^sha256-[0-9a-f]{64}$`) | Refuses anything else. |

**SourceVersionChoice** 

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"source"` |  |
| `digest` | `Digest` |  |

##### RuntimeChoice

A runtime, as a request names it. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `telo` | `TeloVersion` |  |
| `kernel?` | string (`^[a-z][a-z0-9-]{0,31}$`) | `node` when left out. |

##### RuntimeArtifact

One form the runtime is had in.

**ImageArtifact** A container image.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"image"` |  |
| `reference` | string |  |
| `digest` | `Digest` |  |

**BinaryArtifact** The `cli` file of the signed release for one operating system, one per file it lists.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"binary"` |  |
| `file` | string |  |
| `os` | string |  |
| `arch` | string |  |
| `libc` | string or null | `gnu` or `musl` for linux, null for any other operating system. |
| `sha256` | string (`^[0-9a-f]{64}$`) | 64 lowercase hex digits. |

##### Runtime

What a deployment runs on, resolved by the host from the signed release, or for `X+unreleased` from the unreleased image the host runs, and fixed for that deployment.

| Member | Type | Meaning |
| --- | --- | --- |
| `telo` | string |  |
| `kernel` | string |  |
| `artifacts` | list of `RuntimeArtifact` |  |

##### Provenance

Where the source came from, as the client said it; null for what it did not say.

| Member | Type | Meaning |
| --- | --- | --- |
| `repository` | string or null | The repository, with no credential. |
| `commit` | string or null | The commit everything held by it was at. |
| `path` | string or null | The Application's workspace-relative path. |
| `dirty` | boolean | A refusal of files the commit does not hold was overridden. |
| `gitIgnoredFiles` | integer or null (at least 0) | How many files the archive holds that git ignores, installed packages not counted; null exactly when `commit` is. |

##### ProvenanceChoice

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `repository?` | string (0 to 2048 characters) | With no credential. |
| `commit?` | string (`^[0-9a-f]{40}([0-9a-f]{24})?$`) | The full object id. |
| `path?` | string (1 to 1024 characters) |  |
| `dirty?` | boolean | Sent true only when a refusal of files the commit does not hold was overridden; left out means false. |
| `gitIgnoredFiles?` | integer (at least 0) | Stated exactly when `commit` is. |

##### Origin

The deployment at another host this one copies. The client's word: unverified.

| Member | Type | Meaning |
| --- | --- | --- |
| `address` | string | The other host's address. |
| `deploymentId` | `Id` |  |
| `stage` | string or null | Its stage's slug. |

##### OriginChoice

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `address` | string (1 to 2048 characters) |  |
| `deploymentId` | `Id` |  |
| `stage?` | `Slug` |  |

##### CreateDeployment

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `version` | `VersionChoice` |  |
| `runtime?` | `RuntimeChoice` | Left out: the environment's latest deployment's, else the app's latest's. |
| `provenance?` | `ProvenanceChoice` |  |
| `origin?` | `OriginChoice` |  |

##### Diagnostic

A diagnostic, as `telo check -o json` prints it.

| Member | Type | Meaning |
| --- | --- | --- |
| `severity?` | string |  |
| `code?` | string |  |
| `message` | string |  |
| `file?` | string (1 to 1024 characters) | Where it is: a `/`-separated path relative to the version's tree as the build was given it, never absolute and never holding `..`. With `line` and `column`, or none of them. |
| `line?` | integer (at least 1) | 1-based. |
| `column?` | integer (at least 1) | 1-based. |

##### DeploymentError

Why a deployment failed.

| Member | Type | Meaning |
| --- | --- | --- |
| `code` | string | An outcome code. |
| `message` | string | One complete sentence, the same for everyone, that names nothing of the placement. |
| `detail` | string or null (0 to 1000 characters) | What failed, in its own words; withheld from whoever may not see where it runs. |
| `diagnostics` | list of `Diagnostic` or null | `preparation_failed` by the check. |

##### DeploymentSpec

What a deployment holds.

| Member | Type | Meaning |
| --- | --- | --- |
| `application` | object: `name` string, `version` string or null or null |  |
| `inputs` | object or null | The application's declared inputs, `{ variables, secrets, ports }`. |
| `needsReport` | object or null | The application's `telo needs report` document. |
| `variables` | list of object: `name` string, `secret` boolean, `value` string or null |  |
| `needs` | list of object: `need` string, `fields` list of string |  |
| `valuesRevision` | integer | The revision of the values it took. |
| `replicas` | integer |  |
| `cpuMillicores` | integer |  |
| `memoryMiB` | integer |  |
| `ports` | list of object: `name` string, `env` string, `port` integer, `protocol` string, known: `tcp`, `udp` |  |
| `closure` | `Digest` or null | The prepared closure; null where the host makes none, and before it is prepared. |

##### Deployment

A deployment.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `environmentId` | `Id` |  |
| `placement` | `Placement` or null | Where it runs: where its environment runs, or for one moving it (`drain`, `move`) where it moves it to. Null where the host does not say. |
| `trigger` | `Trigger` |  |
| `status` | `DeploymentStatus` |  |
| `version` | `Version` |  |
| `runtime` | `Runtime` or null | Null until resolved. |
| `provenance` | `Provenance` or null |  |
| `origin` | `Origin` or null |  |
| `sourceDeploymentId` | `Id` or null | The deployment it repeats: promoted, redeployed, rolled back to or restarted. |
| `spec` | `DeploymentSpec` or null | Null in lists, and until resolved. |
| `error` | `DeploymentError` or null | Set exactly when `failed`. |
| `createdBy` | `Principal` |  |
| `createdAt` | `Timestamp` |  |
| `startedAt` | `Timestamp` or null |  |
| `finishedAt` | `Timestamp` or null | Set exactly when it is over. |

##### DeploymentPage

Newest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Deployment` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### Promote

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `sourceEnvironmentId` | `Id` |  |
| `sourceDeploymentId` | `Id` | The source's current deployment, as the caller saw it. |
| `runtime?` | `RuntimeChoice` | Prepares and checks it again for that telo; the source's when left out. |

##### Rollback

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `deploymentId?` | `Id` | An earlier healthy deployment of the environment; the newest before the current when left out. |

##### Redeploy

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `deploymentId?` | `Id` | A deployment of the environment; the current when left out. |

##### Empty

Nothing. A request without a body means the same. Request, closed.

##### Scale

Names `replicas`, `scaleToZero` or both. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `replicas?` | integer (1 to 1000) |  |
| `scaleToZero?` | boolean | Turns scale to zero on or off. Refused where the placement's `limits.scaleToZero` is `required` for `false` and `unavailable` for `true`. |

##### DeploymentEvent

One event of a deployment.

| Member | Type | Meaning |
| --- | --- | --- |
| `seq` | integer | Grows within the deployment; also the event's id. |
| `at` | `Timestamp` |  |
| `status` | `DeploymentStatus` |  |
| `message` | string | A sentence, the same for everyone. |
| `code` | string or null | The outcome code, on the event of a failure. |
| `detail` | string or null |  |

##### LogLine

One line of output.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"line"` |  |
| `time` | string | When it was recorded; RFC 3339, up to nanoseconds. |
| `instance` | string (`^[a-z0-9-]{1,32}$`) | An opaque label. |
| `deploymentId` | `Id` or null |  |
| `run` | integer | 0, then one more for each restart of the instance. |
| `stream` | string, known: `stdout`, `stderr` or null |  |
| `truncated` | boolean | Cut at 16 KiB. |
| `kind` | string, known: `text`, `record` |  |
| `text?` | string | `text`: the line. |
| `severity?` | integer | `record`: 1 to 24. |
| `level?` | string | `record`. |
| `message?` | string | `record`. |
| `record?` | object | `record`: the structured record as printed. |

##### LogInstance

An instance came or went.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"instance"` |  |
| `instance` | string |  |
| `deploymentId` | `Id` or null |  |
| `state` | string, known: `running`, `restarted`, `stopped` |  |
| `run` | integer |  |
| `at` | `Timestamp` |  |

##### LogGap

Lines are missing.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"gap"` |  |
| `at` | `Timestamp` |  |
| `instance` | string or null |  |
| `reason` | string, known: `rate_limited`, `client_too_slow`, `backlog_truncated`, `history_unavailable`, `source_restarted` |  |
| `dropped` | integer or null | How many, when known. |

##### LogLive

The backlog has been sent.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"live"` |  |
| `at` | `Timestamp` |  |

##### LogEnd

The last event.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"end"` |  |
| `code` | string, known: `complete`, `logs_unavailable`, `target_unreachable`, `source_unavailable`, `environment_deleted` |  |
| `message` | string |  |

##### LogEvent

An event of a log stream.

One of `LogLine` or `LogInstance` or `LogGap` or `LogLive` or `LogEnd`.

##### Variable

A variable of an environment.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `VariableName` |  |
| `secret` | boolean |  |
| `value` | string or null | Null for a secret: never returned. |
| `updatedAt` | `Timestamp` |  |
| `updatedBy` | `Principal` |  |

##### VariablePage

Variables, by name.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Variable` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |
| `revision` | integer (at least 0) | The revision of the environment's values; also the `ETag`. |

##### VariableValue

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `value` | string (0 to 32768 characters) |  |
| `secret?` | boolean | Left out: what it was, else secret when the application's contract declares it so. |

##### WriteVariables

One atomic change. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `set?` | map to `VariableValue` (at most 256) | By name. |
| `unset?` | list of string (at most 256) | Names to remove; one not there is not an error. |
| `eraseRecorded?` | list of string (at most 256) | Names whose values are destroyed in every recorded deployment. Needs the feature `variables.erase`. |

##### ValuesRevision

The values after a change.

| Member | Type | Meaning |
| --- | --- | --- |
| `revision` | integer |  |
| `configurationChanged` | `ConfigurationChange` or null |  |

##### NeedValues

A need whose values, or whose offering, the environment sets.

| Member | Type | Meaning |
| --- | --- | --- |
| `need` | `NeedPath` |  |
| `fields` | list of string | Names only; values are never returned. |
| `offering` | `NeedOfferingName` or null | The offering the need is supplied by; null when it has values of its own, and on a host without the feature `needOfferings`. |
| `updatedAt` | `Timestamp` |  |
| `updatedBy` | `Principal` |  |

##### NeedValuesPage

By need path.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `NeedValues` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### SetNeedValues

Either every field, which replaces the need's whole set, or the offering that supplies it: exactly one of `values` and `offering`, else 422 `validation_failed` at `/body`. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `values?` | map to string (at most 64) | By field. |
| `offering?` | `NeedOfferingName` | Needs the feature `needOfferings`. A need that names another offering than it had starts empty; what it had is kept 30 days. |

##### NeedOfferingName

The name a need offering is chosen by: a lowercase DNS label of at most 24 characters, unique on the host. String (`^[a-z0-9]([a-z0-9-]{0,22}[a-z0-9])?$`).

##### NeedType

A need type, as its provisioner answers it.

| Member | Type | Meaning |
| --- | --- | --- |
| `module` | string (1 to 2048 characters) | The module's location as `telo needs report` prints it: a ref with no version and no pin. |
| `name` | string (0 to 256 characters, `^[A-Za-z_][A-Za-z0-9_]*$`) | The need type's name in that module. |

##### AddressError

Why an address is not routed, or does not answer.

| Member | Type | Meaning |
| --- | --- | --- |
| `code` | string | An outcome code. |
| `message` | string | One complete sentence, the same for everyone, that names nothing of the placement. |
| `detail` | string or null (0 to 1000 characters) | What failed, in its own words; withheld from whoever may not see where it runs. |

##### AddressDomain

A domain assigned to a need.

| Member | Type | Meaning |
| --- | --- | --- |
| `domain` | `HostName` |  |
| `use` | string, known: `address`, `extra` |  |
| `routing` | string, known: `routed`, `pending`, `refused`, `unknown` |  |
| `tls` | string, known: `ready`, `issuing`, `failed`, `unknown` |  |
| `error` | `AddressError` or null | Why the domain is not routed or does not answer; null while it does, or while nothing is known to be wrong. |

##### Address

A public need and what it is given.

| Member | Type | Meaning |
| --- | --- | --- |
| `need` | `NeedPath` |  |
| `type` | string, known: `Telo.PublicUrl`, `Telo.PublicHostPattern` |  |
| `port` | string | The application's port, by name. |
| `primary` | boolean | Whether it is the main address. |
| `customDomains` | boolean | Whether extra domains may be routed to it. |
| `value` | string or null | What the application was given: a URL or a pattern; null before anything was applied. |
| `wanted` | object: `value` string, `error` `AddressError` or null | What it is given once its assignments are carried. |
| `domains` | list of `AddressDomain` |  |
| `routing` | string, known: `routed`, `pending`, `refused`, `unknown` |  |
| `tls` | string, known: `ready`, `issuing`, `failed`, `unknown` |  |
| `error` | `AddressError` or null | Why the address is not routed or does not answer; null while it does, or while nothing is known to be wrong. |
| `dnsRecord` | `AddressRecord` or null | A record somebody must keep for it. |
| `observedAt` | `Timestamp` or null |  |

##### AddressRecord

A DNS record to keep.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | string, known: `CNAME`, `A`, `AAAA`, `TXT` |  |
| `name` | string |  |
| `value` | string |  |
| `status` | string, known: `pointed`, `missing`, `mismatch`, `unknown` |  |
| `note` | string or null |  |
| `checkedAt` | `Timestamp` or null |  |

##### AddressPage

By need path.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Address` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### SetAddress

It replaces what the need had. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `domain` | `HostName` or null | A verified domain that becomes its value; null for its default address. |
| `extraDomains` | list of `HostName` (at most 100) | Verified domains routed to it besides; needs `customDomains`. |

##### DnsChallenge

The record that proves a domain is yours.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"TXT"` |  |
| `name` | string |  |
| `value` | string |  |

##### DnsCheck

What the last check found.

| Member | Type | Meaning |
| --- | --- | --- |
| `at` | `Timestamp` |  |
| `code` | string, known: `verified`, `record_missing`, `record_mismatch`, `dns_unavailable` |  |

##### DomainAssignment

What a domain is for.

| Member | Type | Meaning |
| --- | --- | --- |
| `need` | `NeedPath` |  |
| `use` | string, known: `address`, `extra` |  |

##### Domain

A custom domain of an environment.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `environmentId` | `Id` |  |
| `domain` | `HostName` |  |
| `verified` | boolean |  |
| `verifiedAt` | `Timestamp` or null |  |
| `challenge` | `DnsChallenge` or null | Null where the host asks for no proof. |
| `assignment` | `DomainAssignment` or null | What it is assigned to, or will be once verified. |
| `lastCheck` | `DnsCheck` or null |  |
| `recordMissingSince` | `Timestamp` or null |  |
| `detachedAt` | `Timestamp` or null | When it went back to unverified. |
| `expiresAt` | `Timestamp` or null | When an unverified one is removed. |
| `createdAt` | `Timestamp` |  |

##### DomainPage

By name.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Domain` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateDomain

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `domain` | `HostName` |  |
| `assign?` | object: `need?` `NeedPath`, `use` `"address"` or `"extra"` | What to assign it to once it is verified, carried by the host whether or not the client stays. Left out: nothing. |

##### DnsRecord

A record to create.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | string, known: `TXT`, `CNAME`, `A`, `AAAA` |  |
| `name` | string |  |
| `value` | string |  |
| `note` | string or null |  |

##### DomainConnection

The records a domain's DNS provider must hold.

| Member | Type | Meaning |
| --- | --- | --- |
| `records` | list of `DnsRecord` |  |
| `connect` | object: `providerName` string, `url` string or null | A page of the provider whose one approval sets them all. |

##### Volume

The durable directory of a need.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `environmentId` | `Id` |  |
| `appId` | `Id` |  |
| `need` | `NeedPath` or null | Null while detached. |
| `access` | string, known: `single-writer`, `shared` |  |
| `sizeGib` | integer | What it was given. |
| `capacityGib` | integer or null | What it was last seen to hold. |
| `offering` | `StorageOffering` or null |  |
| `directory` | string or null | Where it is on the target's machine; null where that is not shown. |
| `state` | string, known: `pending`, `ready`, `resizing`, `failing`, `deleting` |  |
| `detachedAt` | `Timestamp` or null |  |
| `detachedFrom` | `NeedPath` or null |  |
| `deletesAt` | `Timestamp` or null | When it is deleted with its data. |
| `environmentDeletedAt` | `Timestamp` or null |  |
| `createdAt` | `Timestamp` |  |
| `updatedAt` | `Timestamp` |  |

##### VolumePage

By need path, the detached last.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Volume` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### NeedClaim

One supplied need of one environment, made and removed through its offering's provisioner.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` | Starts with `clm_`; the rest is the provisioner protocol's claim id. |
| `environmentId` | `Id` |  |
| `appId` | `Id` |  |
| `need` | `NeedPath` or null | Null while detached. |
| `detachedAt` | `Timestamp` or null |  |
| `detachedFrom` | `NeedPath` or null |  |
| `offering` | `NeedOfferingName` | The offering it is made from. |
| `state` | string, known: `pending`, `ready`, `failing`, `deleting` |  |
| `message` | string or null | Why it is `failing`, what its provisioner answered while it is `deleting`, or what it waits for. |
| `deletesAt` | `Timestamp` or null | When it is deleted with what it holds. |

##### NeedClaimPage

By need path, the detached last.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `NeedClaim` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### SetVolume

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `offering?` | string (1 to 64 characters) | The id of a storage offering of the placement; its default for the need's access when left out. |
| `sizeGib?` | integer (at least 1) | Only ever grows; the need's own size when left out. |

##### MoveVolume

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `need` | `NeedPath` | A durable directory need of the app that has no volume. |

##### TeloRelease

A telo release the host can run.

| Member | Type | Meaning |
| --- | --- | --- |
| `version` | string |  |
| `kernels` | list of string |  |
| `stored` | boolean | Whether it is held here, so that it needs nothing else. |

##### TeloReleasePage

Newest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `TeloRelease` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |
| `minimum` | string or null | The lowest the host accepts; null for none. |

##### TargetDriver

A kind of target.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | string |  |
| `label` | string | What to call it: `Docker`. |
| `connection` | string, known: `agent`, `direct` | `agent`: an agent enrolls and connects outward. `direct`: the host connects to it. |
| `settingsSchema` | object or null | A JSON Schema of `Target.settings`; null until an agent reported it. |
| `credentialsSchema` | object or null | A JSON Schema of the write-only credentials; null when there are none. |
| `requirements` | list of string | What the machine or cluster must be: sentences, in order. |
| `setup` | object or null | What its administrator applies first; open, told by the driver. |

##### TargetAgent

The agent of a target.

| Member | Type | Meaning |
| --- | --- | --- |
| `state` | string, known: `awaiting`, `connected`, `disconnected` |  |
| `version` | string or null |  |
| `generation` | integer or null | The agent protocol's. |
| `supported` | boolean |  |
| `enrolledAt` | `Timestamp` or null |  |
| `lastSeenAt` | `Timestamp` or null |  |
| `enrollmentExpiresAt` | `Timestamp` or null | When the unused enrollment token stops working; null without one. |

##### TargetCheck

One check of a test.

| Member | Type | Meaning |
| --- | --- | --- |
| `code` | string |  |
| `status` | string, known: `pass`, `fail` |  |
| `message` | string |  |

##### TargetCapability

Something a target can do beyond deployments.

| Member | Type | Meaning |
| --- | --- | --- |
| `status` | string, known: `available`, `unavailable` |  |
| `code` | string or null |  |
| `message` | string |  |

##### Target

Somewhere environments run.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `name` | `DisplayName` |  |
| `driver` | string or null | Null until an agent enrolled or one was named. |
| `isolated` | boolean or null | Whether its driver keeps each environment and session apart from every other and from the machine; null until an agent said. |
| `settings` | object | Validated by the driver's `settingsSchema`. |
| `facts` | object | What the driver reports of the machine or cluster. |
| `credentialsSetAt` | `Timestamp` or null |  |
| `grants` | list of string, known: `prepare` | What its agent may do beyond running environments. |
| `update` | string, known: `automatic`, `manual` | Whether its agent moves itself to the host's release. |
| `agent` | `TargetAgent` or null | Null for a target the host connects to itself. |
| `status` | string, known: `unverified`, `ready`, `failing` |  |
| `checkedAt` | `Timestamp` or null |  |
| `checks` | list of `TargetCheck` or null |  |
| `capabilities` | map to `TargetCapability` | By name: `logs`, `routing`, `storage`, `sessions` (whether it takes editor sessions; `sessions_unavailable`), `shares` (whether it routes the hosts of shared runs to a share relay; `shares_unavailable`), `desktopHost` (whether it runs desktop apps; `desktop_host_unavailable`), `machinePorts` (whether a need with no base domain is given a port of the machine; unavailable where only hosts are answered, its message saying what to configure). |
| `platform` | object: `os` string, `arch` string, `libc` string or null or null | What it runs. |
| `allowedProjectIds` | list of `Id` or null | Null for every project. |
| `allowedNamespaces` | list of string or null |  |
| `baseDomains` | list of `PlainHostName` |  |
| `defaultBaseDomain` | `PlainHostName` or null |  |
| `routingAddresses` | list of string or null | What its wildcard records point at. |
| `storageOfferings` | list of `StorageOffering` |  |
| `capacity` | object: `cpuMillicores` integer, `memoryMiB` integer or null | What it has for instances. |
| `version` | `ResourceVersion` |  |
| `createdAt` | `Timestamp` |  |
| `updatedAt` | `Timestamp` |  |
| `deletedAt` | `Timestamp` or null | When it was deleted, while its machine has not yet answered that it removed everything; null otherwise. |
| `drain` | `TargetDrain` or null | Set while it is drained: it takes no new environment, and what runs there is moved to `toTargetId`; null otherwise. |
| `forwarding` | integer | Addresses it still forwards, what `listForwards` lists: each until it has led elsewhere for longer than the longest time an answer for it may be kept, plus 30 seconds, and a port of the machine until the target is deleted. |
| `sessions?` | `TargetSessions` | With the feature `sessions`. |

##### TargetPage

Targets.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Target` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |
| `drivers` | list of `TargetDriver` or null | Every driver a target may have; null on a page reached by a cursor. |

##### CreateTarget

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `DisplayName` |  |
| `driver?` | string (`^[a-z][a-z0-9-]{0,31}$`) | Left out: the driver of the agent that enrolls. |
| `settings?` | object | Validated by the driver's `settingsSchema`. |
| `credentials?` | object | Write-only, validated by its `credentialsSchema`. |
| `baseDomains?` | list of `PlainHostName` (at most 16) |  |
| `allowedProjectIds?` | list of `Id` or null (at most 1000) |  |
| `grants?` | list of `"prepare"` |  |

##### UpdateTarget

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name?` | `DisplayName` |  |
| `settings?` | object | Merged: a member left out keeps its value, null clears it. |
| `credentials?` | object | Replaces them. |
| `baseDomains?` | list of `PlainHostName` (at most 16) |  |
| `defaultBaseDomain?` | `PlainHostName` |  |
| `allowedProjectIds?` | list of `Id` or null (at most 1000) |  |
| `grants?` | list of `"prepare"` |  |
| `update?` | `"automatic"` or `"manual"` |  |
| `sessions?` | `SetTargetSessions` | Needs the feature `sessions`. |

##### TargetTest

A test that was asked for; the target's `checkedAt` passes `requestedAt` when it is over.

| Member | Type | Meaning |
| --- | --- | --- |
| `requestedAt` | `Timestamp` |  |

##### Enrollment

An enrollment, shown once.

| Member | Type | Meaning |
| --- | --- | --- |
| `token` | string | The whole token, `tet_…`. |
| `expiresAt` | `Timestamp` |  |
| `commands` | list of object: `driver` string, `command` string |  |

##### BaseDomain

A domain environments have their addresses under.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `domain` | `PlainHostName` |  |
| `verified` | boolean |  |
| `verifiedAt` | `Timestamp` or null |  |
| `challenge` | `DnsChallenge` or null |  |
| `lastCheck` | `DnsCheck` or null |  |
| `targetIds` | list of `Id` | The targets serving it. |
| `createdAt` | `Timestamp` |  |

##### BaseDomainPage

Oldest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `BaseDomain` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateNeedOffering

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `NeedOfferingName` |  |
| `environmentId` | `Id` | An environment whose current, healthy version declares exactly one port of protocol `telo.run/provisioner+http`. |
| `allowedProjectIds?` | list of `Id` or null (at most 1000) | Null, or left out, for every project; empty for none. |

##### UpdateNeedOffering

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `allowedProjectIds` | list of `Id` or null (at most 1000) | Replaces the list: null for every project, empty for none, which is how an offering that still holds claims is retired. |

##### NeedOfferingPage

Oldest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `NeedOffering` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateBaseDomain

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `domain` | `PlainHostName` |  |

##### Token

A deploy token, without its secret.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `name` | `DisplayName` |  |
| `role` | string, known: `viewer`, `deployer`, `admin` |  |
| `projects` | list of `Id` or null | Null for every project. |
| `stages` | list of `Id` or null | Null for every stage. |
| `createdBy` | `Principal` |  |
| `createdAt` | `Timestamp` |  |
| `lastUsedAt` | `Timestamp` or null |  |
| `expiresAt` | `Timestamp` or null | The end it was given; null for none but disuse. |

##### TokenPage

Newest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Token` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateToken

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | `DisplayName` |  |
| `role` | `Role` |  |
| `projects?` | list of `Id` (at most 100) | Every project when left out. |
| `stages?` | list of `Id` (at most 100) | Every stage when left out; naming a protected one admits it. |
| `expiresAt?` | `Timestamp` |  |

##### CreatedToken

A token and its secret, shown once.

| Member | Type | Meaning |
| --- | --- | --- |
| `token` | string | The whole token, `tdt_…`. |
| `record` | `Token` |  |

##### Trust

An identity token issuer trusted to deploy.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `name` | `DisplayName` |  |
| `type` | string, known: `github`, `oidc` |  |
| `issuer` | string |  |
| `claims` | map to list of string | Each claim and the values it may have, exactly; a `github` trust's `repository` without regard to case, with `repository_id` and `repository_owner_id` once its first use bound them. |
| `role` | string, known: `viewer`, `deployer`, `admin` |  |
| `projects` | list of `Id` or null | Null for every project. |
| `stages` | list of `Id` or null | Null for every stage. |
| `createdBy` | `Principal` |  |
| `createdAt` | `Timestamp` |  |
| `lastUsedAt` | `Timestamp` or null |  |

##### TrustPage

Newest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Trust` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateTrust

A trust, as a request names it. Request, closed.

**GitHubTrust** GitHub Actions.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"github"` |  |
| `name` | `DisplayName` |  |
| `repository` | string (`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`) | `owner/name`, compared without regard to case. The trust is bound to the repository's and its owner's ids at its first use. |
| `ref?` | string (0 to 512 characters, `^refs/[^\n\r\u2028\u2029]+$`) | A full ref, `refs/heads/main`. |
| `environment?` | string (1 to 255 characters) | A GitHub environment. |
| `issuer?` | string (0 to 2048 characters, `^https://`) | A GitHub Enterprise Server's issuer. |
| `role` | `Role` |  |
| `projects?` | list of `Id` (at most 100) | Every project when left out. |
| `stages?` | list of `Id` (at most 100) | Every stage when left out; naming a protected one admits it. |

**OidcTrust** Any OpenID Connect issuer.

| Member | Type | Meaning |
| --- | --- | --- |
| `type` | `"oidc"` |  |
| `name` | `DisplayName` |  |
| `issuer` | string (0 to 2048 characters, `^https://`) | Exactly the token's `iss`. |
| `claims` | map to list of string (at most 16) | Each claim and the values it may have, exactly; with none, every token of the issuer. |
| `jwks?` | object | The issuer's keys (RFC 7517), for one the host cannot reach; its discovery document when left out. |
| `ca?` | string (0 to 65536 characters) | PEM certificates the issuer's must chain to. |
| `role` | `Role` |  |
| `projects?` | list of `Id` (at most 100) | Every project when left out; none when empty. |
| `stages?` | list of `Id` (at most 100) | Every stage when left out; naming a protected one admits it. |

##### AuditEntry

Something that was done.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `at` | `Timestamp` |  |
| `actor` | `Principal` |  |
| `action` | string | `<resource>.<verb>`: `deployment.created`. An open set; those of need offerings and claims are `need_offering.created`, `need_offering.updated`, `need_offering.deleted` and `need_claim.deleted`, and a stage's move is `stage.moved`. Members' and invitations' are `member.added`, `member.updated`, `member.removed`, `invitation.created`, `invitation.revoked` and `invitation.accepted`. |
| `target` | object: `type` string, `id` string or null | What it was done to. |
| `projectId` | `Id` or null |  |
| `clientAddress` | string or null |  |
| `userAgent` | string or null |  |
| `metadata` | object | Told by `action`; never a value or a secret. `need.set` tells the `offering` the need names, null for values. `stage.moved` tells `toTargetId`, where the stage was moved. |

##### AuditPage

Newest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `AuditEntry` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### TargetDrain

A drain of a target.

| Member | Type | Meaning |
| --- | --- | --- |
| `toTargetId` | `Id` | Where what runs there is moved to. |
| `startedAt` | `Timestamp` |  |
| `startedBy` | `Principal` |  |
| `remaining` | integer | Environments still bound to the target, the deleted ones that can be restored included. |
| `moving` | integer | Of them, those being moved now. |
| `blocked` | integer | Of them, those whose move failed: draining again tries them again. |

##### SetDrain

A drain to start, or to try again. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `toTargetId?` | `Id` | Where to move what runs there; left out, the host chooses, or the drain's own while it is drained. |

##### TargetMove

How an environment's move off a drained target, or with its stage, stands.

| Member | Type | Meaning |
| --- | --- | --- |
| `status` | string, known: `waiting`, `moving`, `moved`, `blocked` | `waiting`: not begun. `moving`: `deployment` moves it. `moved`: its move is done; `environment.placement` says where it runs now. `blocked`: its move failed, `error` says why, and it serves where it was. |
| `deployment` | `DeploymentSummary` or null | The deployment moving it, or that last tried; null for one moved with nothing running. |
| `error` | `DeploymentError` or null | Why it is blocked; null otherwise. |

##### TargetEnvironment

An environment on a target or in a stage, with what it belongs to.

| Member | Type | Meaning |
| --- | --- | --- |
| `environment` | `Environment` |  |
| `project` | `Project` |  |
| `app` | `App` |  |
| `stage` | `Stage` |  |
| `move` | `TargetMove` or null | Of a target's list: its move while the target is drained. Of a stage's list: its move in the stage's last move. Null otherwise. |

##### TargetEnvironmentPage

Environments on a target, or in a stage.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `TargetEnvironment` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### Forward

An address a target answers for an environment that runs on another target now, by handing each request to that target's edge.

| Member | Type | Meaning |
| --- | --- | --- |
| `environmentId` | `Id` |  |
| `project` | `Project` |  |
| `app` | `App` |  |
| `stage` | `Stage` |  |
| `address` | string | The URL it is, or the pattern of a family of hosts. |
| `record` | string or null | The DNS record that leads it to this target, to be pointed where the environment runs now. For a drained target: `*.<base domain>` for a name under a base domain and for a custom domain whose record is a CNAME, the name itself at a zone's apex or with no base domain. For a target that is not drained: the name itself, never `*.<base domain>`. Null for a port of the machine. |
| `resolvesHere` | boolean or null | Whether it leads to this target still, as the host's own DNS checks last found; true for a port of the machine; null before it was checked, and where this target's addresses are not known (behind a proxy). |
| `checkedAt` | `Timestamp` or null | When its name was last checked; null for a port of the machine, and before the first check. |
| `error` | `AddressError` or null | Why the target does not forward it (`routing_unavailable` while its agent says it cannot); null otherwise. |

##### ForwardPage

Addresses a target forwards.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Forward` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### TargetSessions

How many editor sessions a target takes.

| Member | Type | Meaning |
| --- | --- | --- |
| `max` | integer (at least 0) | The most that run there at once; 0 takes none. Lowering it stops none. |
| `running` | integer (at least 0) | Those running there now. |

##### SetTargetSessions

Closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `max` | integer (0 to 1000) | The most that run there at once; 0 takes none, and lowering it stops none. |

##### TargetSession

An editor session placed on a target.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | string | The session's id, the first label of its hosts. |
| `workspace` | string |  |
| `owner` | `Principal` | The account that holds it. |
| `status` | string, known: `starting`, `running`, `suspended`, `failed` |  |
| `createdAt` | `Timestamp` |  |
| `lastActiveAt` | `Timestamp` |  |

##### TargetSessionPage

Sessions on a target.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `TargetSession` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### Member

An account with a role in one project.

| Member | Type | Meaning |
| --- | --- | --- |
| `accountId` | `Id` |  |
| `name` | string | What to call the account. |
| `email` | string or null | Null unless the caller is the project's `admin`, and where the host holds no address. |
| `role` | string, known: `viewer`, `deployer`, `admin` | The role of the membership. |
| `stages` | list of `Id` or null | The stages it is limited to; null for no such limit. An empty list is a limit. |
| `status` | string, known: `active`, `blocked` | `blocked`: the host has blocked the account. |
| `addedBy` | `Principal` |  |
| `addedAt` | `Timestamp` |  |

##### MemberPage

In the order they were added.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Member` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### AddMember

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `accountId` | `Id` |  |
| `role` | `Role` |  |
| `stages?` | list of `Id` (at most 100) | The stages it is limited to; no limit when left out. A viewer in every other stage; naming a protected one admits a deployer. |

##### UpdateMember

What is left out is unchanged; the last write wins. Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `role?` | `Role` |  |
| `stages?` | list of `Id` or null (at most 100) | Null clears the limit, a list replaces it. |

##### Invitation

An invitation that can still be accepted, without its token.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `Id` |  |
| `role` | string, known: `viewer`, `deployer`, `admin` | The role it gives. |
| `stages` | list of `Id` or null | The stages the membership is limited to; null for no such limit. |
| `createdBy` | `Principal` |  |
| `createdAt` | `Timestamp` |  |
| `expiresAt` | `Timestamp` |  |

##### InvitationPage

Newest first.

| Member | Type | Meaning |
| --- | --- | --- |
| `items` | list of `Invitation` |  |
| `nextCursor` | string or null | The cursor of the next page, null on the last. |

##### CreateInvitation

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `role` | `Role` |  |
| `stages?` | list of `Id` (at most 100) | The stages it is limited to; no limit when left out. A viewer in every other stage; naming a protected one admits a deployer. |

##### CreatedInvitation

An invitation and its secret, told once.

| Member | Type | Meaning |
| --- | --- | --- |
| `token` | string | The whole token, `tpi_…`. |
| `url` | string or null | The host's page that takes it, holding the token as the fragment `#invitation=<token>`; null where the host serves no such page. |
| `record` | `Invitation` |  |

##### InvitationToken

Request, closed.

| Member | Type | Meaning |
| --- | --- | --- |
| `token` | string (1 to 4096 characters) | The invitation's whole token, `tpi_…`. |

##### InvitationOffer

What an invitation offers.

| Member | Type | Meaning |
| --- | --- | --- |
| `projectName` | `DisplayName` |  |
| `role` | string, known: `viewer`, `deployer`, `admin` | The role it gives. |
| `stageNames` | list of string or null | The names of the stages the membership would be limited to; null for no such limit. |
| `invitedBy` | `Principal` |  |
| `expiresAt` | `Timestamp` |  |

<!-- end shapes -->
