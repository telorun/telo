---
status: draft
priority: high
depends-on: []
packages: [packages/deploy-protocol, cli, docs]
refinement: not-ready
---

# The deploy protocol has project members and invitations

## Problem

On a control plane, who may do what in a project cannot be said project by project, and only the host's admin can say it.

- An account has one role and a list of projects it holds for. Nobody can be `admin` of one project and `viewer` of another.
- A project's admin manages its stages but cannot let a colleague in. They ask whoever runs the host.
- `createProject` and `listProjectPlacements` take `admin` of the host, so a team cannot start a project by itself, and no client can tell whether a person may.
- A client cannot tell what a person may do in one stage: it has to combine a role, a list of stages and a protection mark, and two grants for different stages cannot be told at all.
- A host admin signed in to an editor gives its page their whole authority over the host. A host cannot hold that sign-in to less than the CLI's, nor tell the editor where the person administers the host instead.
- Whether a target isolates what runs there is told only to who may read targets, so nobody else can be warned before they deploy.

This is the telo half: the protocol, its twins and conformance, and the CLI. The control plane, its console and Studio are `plans/2027-01-01-telo-console.md` in telorun/platform, which waits for the release that ships this.

## Constraints

None.

## Surface

**Added**

- Feature `members`: the nine requests below.
- `GET projects/{project}/members` `listMembers` (`viewer`): a page of `Member`; `email` is null unless the caller is the project's `admin`.
- `POST projects/{project}/members` `addMember` (`admin`): `AddMember { accountId, role, stages? }` → 201 `Member`.
- `PATCH projects/{project}/members/{account}` `updateMember` (`admin`): `UpdateMember { role?, stages? }` → 200 `Member`.
- `DELETE projects/{project}/members/{account}` `removeMember` (`admin`, or the member themselves) → 204.
- `GET projects/{project}/invitations` `listInvitations` (`admin`): a page of the `Invitation`s that can still be accepted, neither used, revoked nor expired, without their tokens.
- `POST projects/{project}/invitations` `createInvitation` (`admin`): `CreateInvitation { role, stages? }` → 201 `CreatedInvitation { token, url, record }`, told once.
- `DELETE invitations/{invitation}` `revokeInvitation` (`admin`) → 204.
- `POST invitations/read` `readInvitation` (any account): `InvitationToken { token }` → 200 `InvitationOffer { projectName, role, stageNames, invitedBy, expiresAt }`.
- `POST invitations/accept` `acceptInvitation` (any account): `InvitationToken` → 200 `Project`.
- Shape `Member`: `accountId`, `name`, `email`, `role`, `stages`, `status` (`active` | `blocked`), `addedBy`, `addedAt`; and `MemberPage`.
- Shape `Invitation`: `id`, `role`, `stages`, `createdBy`, `createdAt`, `expiresAt`; and `InvitationPage`.
- Id prefixes `acc_` (an account) and `inv_` (an invitation); token prefix `tpi_`, token kind `project-invitation`.
- URL fragment `#invitation=<token>`, on the page `CreatedInvitation.url` names.
- Scope `project-creation` in the request table, of `createProject` and `listProjectPlacements`.
- Scope `project-or-self` in the request table, of `removeMember`: the `admin` of the project, or any member where the account in the path is their own.
- `Stage.role?`: the role the caller's requests in that stage are judged by, limits and protection applied.
- `Access.canCreateProjects?`: whether this credential may create a project.
- `Access.consoleUrl?`: where the account behind the credential administers the host in a browser.
- `Placement.isolated?`, on a target placement: what `Target.isolated` says.
- Problem codes `member_exists` (409), `last_project_admin` (409), `account_required` (403), `invitation_invalid` (404).
- CLI code `ERR_DEPLOY_INVITATION_INVALID`: what was given to `invitations accept` is neither a link nor a token.
- Audit actions `member.added`, `member.updated`, `member.removed`, `invitation.created`, `invitation.revoked`, `invitation.accepted`.
- CLI: `telo deploy members list | add <account id> --role <role> [--allow-stage <stage>…] | update <account id> [--role <role>] [--allow-stage <stage>… | --all-stages] | remove <account id>`, each with `--project`.
- CLI: `telo deploy invitations create --role <role> [--allow-stage <stage>…] | list | revoke <id>`, each with `--project`, and `telo deploy invitations accept`, which asks for the invitation or reads it from standard input: the link, or the token alone.

**Changed**

- `Project.role`: the caller's role for what belongs to the project as a whole. Somebody limited to stages reads `viewer`.
- `Access.role`: the role the credential has outside memberships. It is null where it has none, or where a membership gives more in any one place: a higher role in a stage or in a project as a whole, or any role where the credential's own limits leave it none. `projects` and `stages` are then null too, and `Project.role` and `Stage.role` say what the caller may do.
- `listProjects`, `lookup`, `listTeloVersions` and `getDefaultPlacement`: taken from any credential, as `getAccess` is; their role in the request table is null.
- `Principal.id` of a `user`: the account's id.
- `createProject` and `listProjectPlacements`: taken from whoever `Access.canCreateProjects` is true for. They are no longer requests of the host.
- §3.1 and §3.4, `oauth`: a host may list one entry per client, `telo-cli` and `studio`; each client has its own redirects, and a host may refuse a client's credential the requests of the host.
- `telo run --share` and `telo shares`: use a sign-in kept for any `oauth` entry the host lists, as `telo deploy` does.
- `telo auth login <address>` through the browser or a device code: replaces the deploy token kept for that address.
- `telo auth status` and `telo auth login`: name the account's id after its name for a person's sign-in; `telo auth status -o json` carries `principal` for each control plane.
- `--target <name>` of `telo deploy`, `projects create`, `stages create` and `stages update`: the name of a target offered to the caller for what is created, no longer of any target the host's admin sees; `placement_required` lists those names.
- `telo deploy stages list` prints the caller's role in each stage; the role `telo deploy projects list` prints is the one in the project as a whole.

**Removed**

None.

## Vocabulary

None.

## Impact

- **Performance:** None.
- **Complexity:** Medium. One more feature of nine requests in the schema, its two rendered twins and the vectors; one rule for roles that every host applies to every request; a new kind of secret; two command groups in the CLI, and changes to which credential it uses.

## Solution

**A member is an account with a role in one project.** The role is `viewer`, `deployer` or `admin`. `stages` limits it to stages and means what it means on a token: a viewer in every other stage and in the project as a whole, and no effect on a `viewer`. In `updateMember` a field left out is unchanged, `stages: null` clears the limit and a list replaces it; the last write wins. Deleting a stage never turns a limit into none.

**The highest role in each place.** In each stage, and in the project as a whole, the caller's role is the highest that one source alone gives there. The sources are the role the credential itself has and the caller's membership; where a host takes the first from is its own matter. Two limited ones never add up to more than either gives in that place.

- `Stage.role` is that role for the stage, and for every environment and deployment in it. An unlimited deployer reads `viewer` in a protected stage nothing of theirs names.
- `Project.role` is that role for the rest: stages, apps, members, invitations, settings. Archives keep their exception: `deployer` in any one stage is enough.
- A refusal's `stageId` names the stage where the role would do but for a limit or the protection, and is null otherwise.

Requests that name no project take any credential. `listProjects` and `lookup` answer what the caller may see: an empty page and nulls for somebody with no project yet, who can then create one.

A host with `members` always sends `Stage.role`. Where it is absent, a client reads `Access` and `protected` as today.

**Who administers a project.** The account that creates a project becomes its `admin` with no limit, in the same transaction. No request of `members` takes a project's last active `admin` with no stage limit: that is `last_project_admin`, and a blocked one does not count. A project made by a deploy token, or from before its host had members, has none, and the host's admin governs it.

Any member may remove themselves, whatever their role and limits. The scope `project-or-self` says so in the request table, with the role `admin` kept. A deploy token is never "self".

**People are added by an invitation link.** The project's admin makes one with a role, sends it over whatever they already use, and whoever opens it signed in accepts it. It works once, for 7 days. Until it expires, and while they are a member by it, the same account reading or accepting it again is answered the same. Used by another, revoked, expired or never made, it is `invitation_invalid`, with nothing to tell which. Somebody who is a member already gets `member_exists`, and the link stays unused.

An invitation gives a role in a project, never a way into the host: whoever the host does not admit is refused at sign-in. An invitation outlives its maker's role: the project's admins see it in `listInvitations` and can revoke it.

The token is a secret like a deploy token: it names its host's address, a client sends it nowhere else, the host keeps its hash, and it travels in request bodies only. `url` is a page that takes it, as the fragment `#invitation=<token>`, so no server logs it; it is null where the host serves no such page, and the token is then pasted. From a link the CLI takes the token and nothing else: the host it goes to is the one the token names, wherever the link's page is. Text that is neither is refused before anything is sent, as `ERR_DEPLOY_INVITATION_INVALID`.

**`addMember` takes an account's id**, from who knows it: the host's admin from the host's own list of accounts, an admin of two projects from the other's members, a person from their own `getAccess`, which `telo auth status` shows. No request looks an account up by address or name.

**Who creates projects.** `createProject` and `listProjectPlacements` get a scope of their own in the request table, `project-creation`, with the role `admin` kept: a host that does not know the scope refuses too much, never too little. The scope means whoever `canCreateProjects` is true for, and an `admin` limited to nothing on a host that does not send it.

They choose where a project runs from what they are offered. The CLI finds the name in `--target` among `listProjectPlacements` for a new project and `listPlacements` for a stage, all pages of them, and only when it creates or changes one; an id is sent as it is. Where `placement_required` comes back and no `--target` was given, it prints the names.

**Members are accounts.** A deploy token, which is nobody's account, is answered `account_required` by `readInvitation` and `acceptInvitation`, before the token it sent is looked at. Tokens and trusts keep their own role and limits and are no members.

So `telo deploy invitations accept` uses an account sign-in only, as the share commands do. `TELO_DEPLOY_TOKEN` and `TELO_DEPLOY_ID_TOKEN` are neither sent nor an error there, and without an account sign-in it is `ERR_DEPLOY_NOT_SIGNED_IN`, naming `telo auth login <address>` alone. Where the invitation's token carries a `ca`, the host is verified by it, as with a sign-in code.

Today a deploy token kept on the machine goes before an account sign-in made later, even once it has expired, so signing in changes nothing. `telo auth login <address>` with an account now removes the kept token in the same write and says so; a sign-in that fails removes nothing. The sign-in `telo run --share` offers leaves it alone.

**A client per program.** A host may list an `oauth` entry for `telo-cli` and one for `studio`, `telo-cli` first. `telo-cli` redirects to loopback only, or uses a device code; `studio` redirects as today. A program takes `telo-cli` and a page takes `studio`; where its entry is not listed, each takes the first. A sign-in kept earlier is looked for under the client's own entry, then under the others.

A host may refuse a client's credential the requests the table marks `admin` of the host, with `insufficient_role`, and nothing else: `Access.role` stays the role it has in projects, and `canCreateProjects` is judged by the account. `consoleUrl` is there even for such a credential, so an editor can lead the person to it; it is null for a deploy token, an account that administers nothing, and a host with no such page.

**Work, in order:**

1. The schema, the README's sections and the request table, with the two new scopes and the four requests any credential may send; the Node and Rust twins rendered from it; vectors for the requests, the refusals, `tpi_` and the two `oauth` entries; the line of the Telo Cloud parity document that says the protocol covers no members.
2. Accounts and `members` in the package's own full test host, and the checks of `telo-deploy-conformance`.
3. The CLI's two command groups, with `-o json` as their neighbours have, the two listings, the choice of an `oauth` entry, the kept token an account sign-in replaces, the account's id in `telo auth status`, and where `--target` is looked up.
4. Telo's deploy documentation, CLI reference and the entry of `TELO_DEPLOY_TOKEN` in the environment variables; the CLI's package guide on the order of credentials; an entry in the benefits ledger; release fragments for the protocol package and the CLI.

**How it is verified:**

- `telo-deploy-conformance`, with the one admin token it takes today, makes, lists and revokes an invitation; reads `account_required` for a real and an invented invitation alike; finds no member in the project it made; gets `not_found` for an unknown account; and reads `Stage.role` and `Project.role` with a token limited to one stage. On a host without `members` these are reported skipped. An `admin` token limited to one project is refused `createProject` and `listProjectPlacements`.
- Accounts are tested against the package's full test host, since an account's sign-in is bound to a key the conformance command does not hold:
  - Two accounts accept one link at once: one is a member, the other reads `invitation_invalid`.
  - Accepting twice answers the same project; after the member was removed, `invitation_invalid`.
  - The last active unlimited admin can be neither removed, demoted nor limited while the only other one is blocked.
  - Somebody who is `deployer` of every project and is added as `deployer` of `staging` in one still deploys to its other open stages.
  - An account with no role of its own and `canCreateProjects` creates a project. So does a host admin whose client is held to projects, who is refused `listTargets`.
  - Somebody with no role, no membership and `canCreateProjects` is answered by `listProjects` and `lookup`, and their first `telo deploy` creates the project.
  - A viewer and a stage-limited deployer each remove themselves and are refused for anybody else.
  - `Access.role` is null for a `viewer` of one project who is a member of another, and stays `viewer` where the membership is of the same project and gives no more.
  - An invitation leaves `listInvitations` when it is accepted, revoked and expired.
  - A limited deployer made `viewer` and then `deployer` again has the same limit.
- No request an admin of a project may send tells whether an account exists for an address or a name.
- A released CLI signs in to a host listing both `oauth` entries. The new CLI, holding only a `studio` sign-in, deploys and shares without signing in again.
- With an expired deploy token kept, `telo auth login <address>` with an account and then `telo deploy projects list` works as the account. A sign-in that fails leaves a working token in use.
- The link and its token are accepted alike, at the prompt and from a file; a link whose page is on another host contacts the token's host alone.
- With `TELO_DEPLOY_TOKEN` set and an account signed in, `invitations accept` succeeds and sends the token nowhere.
- On a host with two targets and no default, somebody who may only create projects reads both names and succeeds with `--target <name>`; a project's admin adds a stage by name; a deployer whose deploy creates only an app is not refused for `--target`.

## Decisions

- **Members and invitations are the protocol's; accounts and identity providers are not.** Any host and any client share what a project is. How one host keeps its people is its own API, so a new provider type never waits for a Telo release.
- **An invitation link, not a lookup by email or name.** A host may hold no address for an account (GitHub's and Microsoft's sign-ins give none it can rely on), names are chosen by their holders, and any answer to a lookup tells who has an account. Invitations by mail would have every operator set up a mail server.
- **The highest role in each place, with no deny rule.** It is what GitLab and GitHub do, and it keeps "why may I not" answerable. A membership that replaced the account's own role would let adding somebody take access away.
- **A role on each stage, not a list of stages on the project.** With `deployer` of one stage from one source and of another from a second, one role and one list say neither.
- **Scopes of their own for creating projects and for leaving one, not exceptions in the text.** Hosts judge requests by the exported table, which would go on saying `admin`; a host that does not know a scope refuses too much, never too little.
- **`last_project_admin` instead of letting a project lose its last admin.** Otherwise only the host's admin could repair it.
- **No custom roles and no groups.** Three roles are what every request is already judged by.
- **One `oauth` entry per client.** The host can then hold an editor's page to less than the CLI. A scope would not do: a page asks for whatever scope it likes, but cannot change where its client redirects.
- **`consoleUrl` in `Access`, not in discovery beside a flag.** The two are only ever used together, and a person who administers nothing is not sent there.

## Examples

### A team runs its own project

Ana is no admin of the host; the host lets her create projects. Before, `telo deploy projects create` was refused her, and nobody but the host's admin could let Bo in. After:

```console
$ telo deploy projects create Shop --slug shop --stage Staging
error  https://telo.apps.example.com: Several targets can run it and none is the default. Name one with --target: eu-1, us-1.  placement_required
$ telo deploy projects create Shop --slug shop --stage Staging --target eu-1
shop  prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK  Shop
  link a directory to it with telo deploy projects link shop
$ telo deploy stages create Production --protected --target eu-1 --project shop
2. production  target eu-1
$ telo deploy members list --project shop
acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc  Ana  ana@acme.com  admin  all stages
$ telo deploy invitations create --role deployer --allow-stage staging --project shop
https://telo.apps.example.com/#invitation=tpi_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJLQ2txS3l3dExpOHdNVEl6TkRVMk56ZzVPanM4UFQ0X1FFRkNRMFJGUmtjIn0
  invites one person to shop as deployer in staging, within 7 days; shown once
$ telo deploy invitations list --project shop
inv_7Kd2Mx5Ws8Gf1Nz4Hb6TqR  deployer  staging  by Ana  until 2027-01-08T10:00:00Z
```

On a host that serves no page for it, `invitations create` prints the token alone in place of the link.

Bo opens the link, or uses the terminal. He pastes the link at the prompt, which does not show it. `accept` goes to the host the token names, shows what is offered, and asks; with the invitation on standard input it does not ask. He used a deploy token on this machine before; until now it would have gone on being used after the sign-in.

```console
$ telo deploy invitations accept
Invitation: ********
error  Not signed in to https://telo.apps.example.com with an account. Run `telo auth login https://telo.apps.example.com`.  ERR_DEPLOY_NOT_SIGNED_IN
$ telo auth login https://telo.apps.example.com
Signed in to https://telo.apps.example.com as octocat, acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz
  the deploy token kept for it is no longer used here; it stays valid until it is revoked
$ telo deploy invitations accept
Invitation: ********
Ana invites you to Shop as deployer in Staging. Accept? [y/N] y
shop  prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK  Shop
$ telo deploy projects list
shop  prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK  Shop  viewer
$ telo deploy stages list --project shop
1. staging  Staging  target eu-1  deployer  (default)
2. production  Production  target eu-1  viewer  (protected)
```

Before, `stages list` ended each line without the role, and `telo auth login` named him without his id.

From a file, on a machine with nobody at the terminal, and with text that is no invitation:

```console
$ cat invitation.txt
https://telo.apps.example.com/#invitation=tpi_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJLQ2txS3l3dExpOHdNVEl6TkRVMk56ZzVPanM4UFQ0X1FFRkNRMFJGUmtjIn0
$ telo deploy invitations accept < invitation.txt
shop  prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK  Shop
$ echo hello | telo deploy invitations accept
error  That is no invitation: give the link you were sent, or its token, tpi_ and what follows.  ERR_DEPLOY_INVITATION_INVALID
```

Ana lets Bo into production too, adds Cleo, whose id she has from another project's members, and takes back a link she sent to nobody:

```console
$ telo deploy members update acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz --all-stages --project shop
acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz  octocat  deployer  all stages
$ telo deploy members update acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz --allow-stage staging --allow-stage production --project shop
acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz  octocat  deployer  staging, production
$ telo deploy members add acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH --role viewer --project shop
acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH  Cleo  cleo@example.net  viewer  all stages
$ telo deploy invitations revoke inv_3Rc9Yt6Pj2Xv8Lm1Qa5WnB --project shop
  revoked inv_3Rc9Yt6Pj2Xv8Lm1Qa5WnB
```

The first `update` left Bo a viewer in production, which is protected; naming it admits him.

She cannot leave the project without an admin:

```console
$ telo deploy members remove acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc --project shop
error  https://telo.apps.example.com: Ana is the last admin of Shop: make somebody else its admin first.  last_project_admin
$ telo deploy members update acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH --role admin --project shop
acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH  Cleo  cleo@example.net  admin  all stages
$ telo deploy members remove acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc --project shop
  removed acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc from shop
```

Later Bo leaves by himself, with the id `telo auth status` shows him:

```console
$ telo deploy members remove acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz --project shop
  removed acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz from shop
```

### On the wire

Paths are below the generation's `url`. Ana invites:

```http
POST /deploy/v1/projects/shop/invitations
Content-Type: application/json

{ "role": "deployer", "stages": ["stg_6Gk2Nv9Xb4Wm7Cq1Zs8JdP"] }
```

```http
HTTP/1.1 201 Created
Content-Type: application/json

{
  "token": "tpi_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJLQ2txS3l3dExpOHdNVEl6TkRVMk56ZzVPanM4UFQ0X1FFRkNRMFJGUmtjIn0",
  "url": "https://telo.apps.example.com/#invitation=tpi_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJLQ2txS3l3dExpOHdNVEl6TkRVMk56ZzVPanM4UFQ0X1FFRkNRMFJGUmtjIn0",
  "record": {
    "id": "inv_7Kd2Mx5Ws8Gf1Nz4Hb6TqR",
    "role": "deployer",
    "stages": ["stg_6Gk2Nv9Xb4Wm7Cq1Zs8JdP"],
    "createdBy": { "type": "user", "id": "acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc", "name": "Ana" },
    "createdAt": "2027-01-01T10:00:00Z",
    "expiresAt": "2027-01-08T10:00:00Z"
  }
}
```

```http
GET /deploy/v1/projects/shop/invitations
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "items": [
    {
      "id": "inv_7Kd2Mx5Ws8Gf1Nz4Hb6TqR",
      "role": "deployer",
      "stages": ["stg_6Gk2Nv9Xb4Wm7Cq1Zs8JdP"],
      "createdBy": { "type": "user", "id": "acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc", "name": "Ana" },
      "createdAt": "2027-01-01T10:00:00Z",
      "expiresAt": "2027-01-08T10:00:00Z"
    }
  ],
  "nextCursor": null
}
```

`DELETE /deploy/v1/invitations/inv_7Kd2Mx5Ws8Gf1Nz4Hb6TqR` would revoke it: 204, no body.

Bo reads what he is offered, then accepts with the same body:

```http
POST /deploy/v1/invitations/read
Content-Type: application/json

{ "token": "tpi_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJLQ2txS3l3dExpOHdNVEl6TkRVMk56ZzVPanM4UFQ0X1FFRkNRMFJGUmtjIn0" }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "projectName": "Shop",
  "role": "deployer",
  "stageNames": ["Staging"],
  "invitedBy": { "type": "user", "id": "acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc", "name": "Ana" },
  "expiresAt": "2027-01-08T10:00:00Z"
}
```

```http
POST /deploy/v1/invitations/accept
Content-Type: application/json

{ "token": "tpi_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJLQ2txS3l3dExpOHdNVEl6TkRVMk56ZzVPanM4UFQ0X1FFRkNRMFJGUmtjIn0" }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "id": "prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK",
  "name": "Shop",
  "slug": "shop",
  "defaultStageId": "stg_6Gk2Nv9Xb4Wm7Cq1Zs8JdP",
  "role": "viewer",
  "version": 1,
  "createdAt": "2027-01-01T09:50:00Z",
  "updatedAt": "2027-01-01T09:50:00Z"
}
```

Before, a token limited to `staging` read `"role": "deployer"` there. What Bo may do in `staging` is now on the stage, as `listStages` answers it; `role` and `placement.isolated` are new:

```json
{
  "id": "stg_6Gk2Nv9Xb4Wm7Cq1Zs8JdP",
  "projectId": "prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK",
  "name": "Staging",
  "slug": "staging",
  "position": 1,
  "isDefault": true,
  "protected": false,
  "role": "deployer",
  "placement": {
    "kind": "target",
    "targetId": "tgt_8Jf3Lw6Rb1Xn5Vt9Kz2HcM",
    "namespace": null,
    "name": "eu-1",
    "provider": null,
    "isolated": true
  },
  "version": 1,
  "createdAt": "2027-01-01T09:50:00Z",
  "updatedAt": "2027-01-01T09:50:00Z"
}
```

Ana adds Cleo, who has an account:

```http
POST /deploy/v1/projects/shop/members
Content-Type: application/json

{ "accountId": "acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH", "role": "viewer" }
```

```http
HTTP/1.1 201 Created
Content-Type: application/json

{
  "accountId": "acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH",
  "name": "Cleo",
  "email": "cleo@example.net",
  "role": "viewer",
  "stages": null,
  "status": "active",
  "addedBy": { "type": "user", "id": "acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc", "name": "Ana" },
  "addedAt": "2027-01-01T11:00:00Z"
}
```

She changes what Bo may do. `{ "stages": null }` would lift his limit; what is left out stays:

```http
PATCH /deploy/v1/projects/shop/members/acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz
Content-Type: application/json

{ "stages": ["stg_6Gk2Nv9Xb4Wm7Cq1Zs8JdP", "stg_1Tb5Qz7Hw3Rk9Xm2Fn6LcV"] }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "accountId": "acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz",
  "name": "octocat",
  "email": null,
  "role": "deployer",
  "stages": ["stg_6Gk2Nv9Xb4Wm7Cq1Zs8JdP", "stg_1Tb5Qz7Hw3Rk9Xm2Fn6LcV"],
  "status": "active",
  "addedBy": { "type": "user", "id": "acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc", "name": "Ana" },
  "addedAt": "2027-01-01T10:20:00Z"
}
```

Cleo, a viewer, lists the members and reads no address:

```http
GET /deploy/v1/projects/shop/members?limit=1
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "items": [
    {
      "accountId": "acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc",
      "name": "Ana",
      "email": null,
      "role": "admin",
      "stages": null,
      "status": "active",
      "addedBy": { "type": "user", "id": "acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc", "name": "Ana" },
      "addedAt": "2027-01-01T09:50:00Z"
    }
  ],
  "nextCursor": "bWVtYmVyOjE"
}
```

`DELETE /deploy/v1/projects/shop/members/acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH`, sent by Ana or by Cleo, is 204 with no body.

The host's audit log tells each of these. Bo's accepting:

```json
{
  "id": "aud_2Lx8Wd4Ks6Vn1Jt9Qb3GzM",
  "at": "2027-01-01T10:20:00Z",
  "actor": { "type": "user", "id": "acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz", "name": "octocat" },
  "action": "invitation.accepted",
  "target": { "type": "invitation", "id": "inv_7Kd2Mx5Ws8Gf1Nz4Hb6TqR" },
  "projectId": "prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK",
  "clientAddress": "203.0.113.7",
  "userAgent": "telo",
  "metadata": {}
}
```

What is refused is a problem as every other:

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "last project admin",
  "status": 409,
  "code": "last_project_admin",
  "detail": "Ana is the last admin of Shop: make somebody else its admin first."
}
```

| Request | Answer |
| --- | --- |
| `addMember` for a member, `acceptInvitation` by one | 409 `member_exists`: "Cleo is a member of Shop already." |
| `addMember` for an id no account has | 404 `not_found` |
| `readInvitation`, `acceptInvitation` with a deploy token | 403 `account_required`: "A deploy token is nobody's account: sign in to accept an invitation." |
| `readInvitation`, `acceptInvitation` of a link somebody else used, or one revoked, expired or never made | 404 `invitation_invalid`: "This invitation cannot be used. Ask for another." |

### A host holds its editor's sign-in to projects

Before, discovery's `authorization` held one `oauth` entry, `studio`, for every client. After, one for each:

```json
[
  { "type": "oauth", "issuer": "https://telo.apps.example.com", "clientId": "telo-cli", "resource": "https://telo.apps.example.com", "scopes": [] },
  { "type": "oauth", "issuer": "https://telo.apps.example.com", "clientId": "studio", "resource": "https://telo.apps.example.com", "scopes": [] },
  { "type": "token" }
]
```

`GET /deploy/v1/access` for the host's admin, signed in to the editor. Before, it ended at `expiresAt`:

```json
{
  "principal": { "type": "user", "id": "acc_1Xc8Rm4Tz7Kp2Wb6Nd9GfS", "name": "owner" },
  "role": "admin",
  "projects": null,
  "stages": null,
  "expiresAt": "2027-04-01T10:00:00Z",
  "canCreateProjects": true,
  "consoleUrl": "https://telo.apps.example.com/console"
}
```

That sign-in creates projects and is refused what the host's admin alone may do; the editor then shows `consoleUrl`:

```http
GET /deploy/v1/targets
```

```http
HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "insufficient role",
  "status": 403,
  "code": "insufficient_role",
  "detail": "A sign-in from this editor does not administer the host. Use https://telo.apps.example.com/console.",
  "requiredRole": "admin",
  "stageId": null
}
```

Ana's `getAccess` has `"role": null`, `"projects": null`, `"stages": null`, `"canCreateProjects": true` and `"consoleUrl": null`.

A CLI signed in before its host listed `telo-cli` holds a sign-in kept for `studio`. It goes on deploying, and now sharing. Before, on that host:

```console
$ telo shares delete k3xqz2m7ahc4 --control-plane https://telo.apps.example.com
error  sharing through https://telo.apps.example.com needs an account sign-in there  ERR_SHARE_SIGN_IN_REQUIRED
run: telo auth login https://telo.apps.example.com
```

After:

```console
$ telo shares delete k3xqz2m7ahc4 --control-plane https://telo.apps.example.com
Deleted share k3xqz2m7ahc4
```
