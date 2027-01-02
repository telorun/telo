---
status: done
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
- `POST projects/{project}/members` `addMember` (`admin`): `AddMember { accountId, role, stages? }`, `Idempotency-Key` honoured → 201 `Member`.
- `PATCH projects/{project}/members/{account}` `updateMember` (`admin`): `UpdateMember { role?, stages? }` → 200 `Member`.
- `DELETE projects/{project}/members/{account}` `removeMember` (`admin`, or the member themselves) → 204.
- `GET projects/{project}/invitations` `listInvitations` (`admin`): a page of the `Invitation`s that can still be accepted, neither used, revoked nor expired, without their tokens.
- `POST projects/{project}/invitations` `createInvitation` (`admin`): `CreateInvitation { role, stages? }` → 201 `CreatedInvitation { token, url, record }`, told once.
- `DELETE invitations/{invitation}` `revokeInvitation` (`admin`) → 204.
- `POST invitations/read` `readInvitation` (any account): `InvitationToken { token }` → 200 `InvitationOffer { projectName, role, stageNames, invitedBy, expiresAt }`. It refuses as `acceptInvitation` does.
- `POST invitations/accept` `acceptInvitation` (any account): `InvitationToken`, `Idempotency-Key` honoured → 200 `Project`.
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
- `effectiveRole` (Rust `effective_role`), exported by both twins beside `permits`, and its vectors `conformance/roles.json`.
- Problem codes `member_exists` (409), `last_project_admin` (409), `account_required` (403), `invitation_invalid` (404).
- CLI code `ERR_DEPLOY_INVITATION_INVALID`: what was given to `invitations accept` is neither a link nor a token.
- Audit actions `member.added`, `member.updated`, `member.removed`, `invitation.created`, `invitation.revoked`, `invitation.accepted`.
- CLI: `telo deploy members list | add <account id> --role <role> [--allow-stage <stage>…] | update <account id> [--role <role>] [--allow-stage <stage>… | --all-stages] | remove <account id>`, each with `--project`.
- CLI: `telo deploy invitations create --role <role> [--allow-stage <stage>…] | list | revoke <id>`, each with `--project`, and `telo deploy invitations accept`, which asks for the invitation or reads it from standard input: the link, or the token alone.

**Changed**

- `Project.role`: the caller's role for what belongs to the project as a whole. An `admin` limited to stages reads `deployer`.
- `Access.role`: the role the credential has outside memberships. It is null where it has none, and where the account is a member of any project, unless the role is `admin` limited to nothing. `projects` and `stages` are then null too, and `Project.role` and `Stage.role` say what the caller may do.
- A credential limited to stages (a token, a trust, a member): takes `createApp` and `updateApp`, which it was refused.
- `requiredRole` of `insufficient_role`: the role in the project or the stage that may. It is null for a request of the host and for `createProject` and `listProjectPlacements`, where `detail` always says who may.
- `listProjects`, `lookup`, `listTeloVersions` and `getDefaultPlacement`: taken from any credential, as `getAccess` is; their role in the request table is null.
- `Principal.id` of a `user`: the account's id.
- `createProject` and `listProjectPlacements`: taken from whoever `Access.canCreateProjects` is true for. They are no longer requests of the host.
- §3.1 and §3.4, `oauth`: a host may list one entry per client, `telo-cli` and `studio`; each client has its own redirects, and a host may refuse a client's credential the requests of the host. A host with `members` lists `oauth` before the ways that give a deploy token.
- `telo auth login <address>` through the browser or a device code: replaces the deploy token kept for that address.
- `telo auth status` and `telo auth login`: name the account's id after its name for a person's sign-in; `telo auth status -o json` carries `principal` for each control plane.
- `--target <name>`, wherever it says where a project or a stage is to run (`telo deploy`, `projects create`, `stages create`, `stages update`): the name of a target offered to the caller, no longer of any target the host's admin sees; `placement_required` lists those names. `telo deploy targets` still names targets of the host.
- `telo deploy stages list` prints the caller's role in each stage; the role `telo deploy projects list` prints is the one in the project as a whole.

**Removed**

None.

## Vocabulary

None.

## Impact

- **Performance:** None.
- **Complexity:** Medium. One more feature of nine requests in the schema, its two rendered twins and the vectors; one function for roles, in both twins, with its vectors; a new kind of secret; two command groups in the CLI, and changes to which credential it uses.

## Solution

**A member is an account with a role in one project.** The role is `viewer`, `deployer` or `admin`. `stages` limits it to stages and means what it means on a token: a viewer in every other stage, at most `deployer` in the project as a whole, and no effect on a `viewer`. Naming a protected stage admits a deployer to it. A stage added later is in nobody's list until an admin puts it there. In `updateMember` a field left out is unchanged, `stages: null` clears the limit and a list replaces it; the last write wins. Deleting a stage takes it out of every member's and invitation's list and never turns a limit into none: a list left empty is a limit.

A limit names what is there: an id that is no stage of the project, whether unknown, deleted or another project's, is 422 `validation_failed` at `/body/stages/<i>`, answered alike, and nothing is changed. `createToken` and `createTrust` refuse a stage or a project that is not there in the same way.

**The highest role in each place.** In each stage, and in the project as a whole, the caller's role is the highest that one source alone gives there. The sources are the role the credential itself has and the caller's membership; where a host takes the first from is its own matter. Two limited ones never add up to more than either gives in that place.

- `Stage.role` is that role for the stage, and for every environment and deployment in it. An unlimited deployer reads `viewer` in a protected stage nothing of theirs names.
- `Project.role` is that role for the rest. `deployer` covers archives and creating and changing apps; stages, members, invitations, settings and deletion take `admin` with no stage limit. Who is `deployer` or `admin` in a stage their list names is `deployer` here, and an empty list leaves a viewer.
- Both are what `effectiveRole` answers: given the sources, each a role with its project and stage limits as they are, and a place, which is a stage with its project and protection or a project with the ids of its stages, it gives a role or null. A limit to another project's stages leaves a viewer, and a host narrows nothing before it calls. Both twins export it and run one set of vectors, so no host writes the rule again.
- A refusal's `stageId` names the stage where the role would do but for a limit or the protection, and is null otherwise.

Requests that name no project take any credential. `listProjects` and `lookup` answer what the caller may see: an empty page and nulls for somebody with no project yet, who can then create one.

A host with `members` always sends `Stage.role`. Where it is absent, a client reads `Access` and `protected` as today.

**Who administers a project.** The account that creates a project becomes its `admin` with no limit, in the same transaction. No request of `members` takes a project's last active `admin` with no stage limit: that is `last_project_admin`, and a blocked one does not count. A project made by a deploy token, or from before its host had members, has none, and the host's admin governs it.

Any member may remove themselves, whatever their role and limits. The scope `project-or-self` says so in the request table, with the role `admin` kept. A deploy token is never "self".

**People are added by an invitation link.** The project's admin makes one with a role, sends it over whatever they already use, and whoever opens it signed in accepts it. It works once, for 7 days. Reading and accepting one are judged in the same order:

1. A deploy token: `account_required`.
2. Revoked, expired or never made: `invitation_invalid`.
3. The caller is a member of its project already, by whatever route: `member_exists`, and an unused link stays unused.
4. Used: `invitation_invalid`, with nothing to tell it from 2.

So whoever opens their own used link again is told they are a member. A lost answer to `acceptInvitation` is repeated with its `Idempotency-Key`, as any creating request.

An invitation gives a role in a project, never a way into the host: whoever the host does not admit is refused at sign-in. An invitation outlives its maker's role: the project's admins see it in `listInvitations` and can revoke it.

The token is a secret like a deploy token: it names its host's address, a client sends it nowhere else, the host keeps its hash, and it travels in request bodies only. `url` is a page that takes it, as the fragment `#invitation=<token>`, so no server logs it; it is null where the host serves no such page, and the token is then pasted. From a link the CLI takes the token and nothing else: the host it goes to is the one the token names, wherever the link's page is. Text that is neither is refused before anything is sent, as `ERR_DEPLOY_INVITATION_INVALID`.

**`addMember` takes an account's id**, from who knows it: the host's admin from the host's own list of accounts, an admin of two projects from the other's members, a person from their own `getAccess`, which `telo auth status` shows. No request looks an account up by address or name.

**Who creates projects.** `createProject` and `listProjectPlacements` get a scope of their own in the request table, `project-creation`, with the role `admin` kept. The scope means whoever `canCreateProjects` is true for, and an `admin` limited to nothing on a host that does not send it.

**A host refuses a request whose scope it does not know**, with `insufficient_role`. `requiredRole` is null there, as for every request no role in a project decides, so a project's `admin` is never told to become what they are; the CLI then adds nothing to the host's sentence. What the caller may not see stays `not_found` for every request that names a project, whatever its scope; `revokeInvitation` names one through its invitation.

They choose where a project runs from what they are offered. The CLI finds the name in every `--target` that says where a project or a stage is to run among `listProjectPlacements` for a new project and `listPlacements` in an existing one, all pages of them, and only when it creates, changes or moves one; an id is sent as it is. Where `placement_required` comes back and no `--target` was given, it prints the names.

**Members are accounts.** A deploy token, which is nobody's account, is answered `account_required` by `readInvitation` and `acceptInvitation`, before the token it sent is looked at. Tokens and trusts keep their own role and limits and are no members.

So `telo deploy invitations accept` uses an account sign-in only, as the share commands do. `TELO_DEPLOY_TOKEN` and `TELO_DEPLOY_ID_TOKEN` are neither sent nor an error there, and without an account sign-in it is `ERR_DEPLOY_NOT_SIGNED_IN`, naming `telo auth login <address>` alone. Where a deploy token goes before that account in later commands, `accept` ends by saying so, since the project just joined would not be found with it:

- `TELO_DEPLOY_TOKEN` holds one for this address: unset it to work as the account.
- One is kept on the machine: `telo auth login <address>` replaces it.

Today a deploy token kept on the machine goes before an account sign-in made later, even once it has expired, so signing in changes nothing. `telo auth login <address>` with an account now removes the kept token in the same write and says so; a sign-in that fails removes nothing. The sign-in `telo run --share` offers leaves it alone.

**A client per program.** A host may list an `oauth` entry for `telo-cli` and one for `studio`, `telo-cli` first. A host with `members` lists them before `sign-in-code` and `token`: a client takes the first way it can use, and only an account can be a member. `telo-cli` redirects to loopback only, or uses a device code; `studio` redirects as today. The `telo` CLI takes `telo-cli`. An editor takes `studio`, on a page or packaged for the desktop. Where its entry is not listed, each takes the first. A kept sign-in is looked for under that entry alone, by `telo deploy` and the share commands alike, so a CLI signed in before its host listed `telo-cli` is asked to sign in once.

A host may refuse a client's credential the requests the table marks `admin` of the host, with `insufficient_role`, and nothing else: `Access.role` is not lowered by it, and `canCreateProjects` is judged by the account. `consoleUrl` is there even for such a credential, so an editor can lead the person to it; it is null for a deploy token, an account that administers nothing, and a host with no such page.

**Work, in order:**

1. The schema, the README's sections (the limits of §3.3 and `Access.stages` among them) and the request table, with the two new scopes and the four requests any credential may send; the Node and Rust twins rendered from it; `effectiveRole` in both, with `roles.json`; vectors for the requests, the refusals, `tpi_` with and without a `ca`, and the two `oauth` entries; the line of the Telo Cloud parity document that says the protocol covers no members.
2. Accounts and `members` in the package's own full test host, which lists `oauth` first, judges by `effectiveRole` and refuses a scope it does not know, and the checks of `telo-deploy-conformance`.
3. The CLI's two command groups, with `-o json` as their neighbours have, the two listings, the choice of an `oauth` entry, the kept token an account sign-in replaces, the account's id in `telo auth status`, and where `--target` is looked up.
4. Telo's deploy documentation, CLI reference and the entry of `TELO_DEPLOY_TOKEN` in the environment variables, and what a token limited to stages may do on the CI page; the CLI's package guide on the order of credentials; an entry in the benefits ledger; release fragments for the protocol package and the CLI.

**How it is verified:**

- Both twins pass `roles.json`: no source, two differently limited sources, a limit naming a protected stage, an unlimited deployer in a protected stage, a limited `deployer` and a limited `admin` in the project as a whole, a limited `viewer`, an empty stage list, which is a limit and not none, a list that names only another project's stages, and a source limited to another project.
- `telo-deploy-conformance`, with the one admin token it takes today, makes, lists and revokes an invitation; reads `account_required` for a real and an invented invitation alike; finds no member in the project it made; gets `not_found` for an unknown account; and, with a `deployer` token limited to one stage, reads `Stage.role` and `deployer` as `Project.role`, creates an app, and is refused `createStage` with `requiredRole` `admin`. On a host without `members` these are reported skipped. An `admin` token limited to one project is refused `createProject`, `listProjectPlacements` and `listTokens`, each with `requiredRole` null and a `detail`.
- Accounts are tested against the package's full test host, since an account's sign-in is bound to a key the conformance command does not hold:
  - Two accounts accept one link at once: one is a member, the other reads `invitation_invalid`.
  - Accepting again with the same key answers the same project. Accepting or reading it otherwise is `member_exists` for a member, whether they joined by the link or by id, and `invitation_invalid` once they were removed.
  - An admin of one project removing a member of another reads `not_found`. A request with an invented scope is `insufficient_role`.
  - The last active unlimited admin can be neither removed, demoted nor limited while the only other one is blocked.
  - Somebody who is `deployer` of every project and is added as `deployer` of `staging` in one still deploys to its other open stages.
  - A deployer of `staging` and the protected `production` deploys a new app to `production`, creating it. The `admin` of a project who has no role on the host is refused `listTargets`, and the CLI names no role to get.
  - An account with no role of its own and `canCreateProjects` creates a project. So does a host admin whose client is held to projects, who is refused `listTargets`.
  - An account with no project that may not create one runs `telo deploy` on an application and, once it confirms, reads that sentence; nothing was created, uploaded or written.
  - Somebody with no role, no membership and `canCreateProjects` is answered by `listProjects` and `lookup`, and their first `telo deploy` creates the project.
  - A viewer and a stage-limited deployer each remove themselves and are refused for anybody else.
  - An account with a role of its own reads `Access.role` null, with both lists null, while it is a member of any project, and its own role again afterwards. A host admin who created a project still reads `admin`.
  - An invitation leaves `listInvitations` when it is accepted, revoked and expired.
  - A limited deployer made `viewer` and then `deployer` again has the same limit.
- No request an admin of a project may send tells whether an account exists for an address or a name.
- A released CLI signs in to a host listing both `oauth` entries. The new CLI, holding only a `studio` sign-in there, sends nothing with it and names `telo auth login <address>`; after that, `telo deploy`, `telo shares list` and, for the host's admin, `telo deploy targets list` work. On a host listing only `studio` nothing is asked.
- With an expired deploy token kept, `telo auth login <address>` with an account and then `telo deploy projects list` works as the account. A sign-in that fails leaves a working token in use.
- The link and its token are accepted alike, at the prompt and from a file; a link whose page is on another host contacts the token's host alone.
- With `TELO_DEPLOY_TOKEN` set and an account signed in, `invitations accept` succeeds, sends the token nowhere and says that later commands use it. So does a kept deploy token beside a sign-in `telo run --share` made. With neither, nothing is said.
- On a host with two targets and no default, somebody who may only create projects reads both names and succeeds with `--target <name>`; a project's admin adds a stage by name, and moves one by name where the CLI has `stages move`, with no `listTargets` sent; a deployer whose deploy creates only an app is not refused for `--target`.

## Decisions

- **Members and invitations are the protocol's; accounts and identity providers are not.** Any host and any client share what a project is. How one host keeps its people is its own API, so a new provider type never waits for a Telo release.
- **An invitation link, not a lookup by email or name.** A host may hold no address for an account (GitHub's and Microsoft's sign-ins give none it can rely on), names are chosen by their holders, and any answer to a lookup tells who has an account. Invitations by mail would have every operator set up a mail server.
- **The highest role in each place, with no deny rule.** It is what GitLab and GitHub do, and it keeps "why may I not" answerable. A membership that replaced the account's own role would let adding somebody take access away.
- **A role on each stage, not a list of stages on the project.** With `deployer` of one stage from one source and of another from a second, one role and one list say neither.
- **A stage limit leaves `deployer` in the project as a whole, with no second list for protected stages.** Only creating and changing apps were lost by it, and neither deploys anything. A list that only admits would be a second key and flag beside `stages`, for nothing but access to stages added later; one whose meaning hung on a stage's protection would change what people may do whenever that is switched.
- **`requiredRole` null, not codes of their own,** for what no role in a project decides. A client does the same with each: it shows the sentence.
- **Scopes of their own for creating projects and for leaving one, not exceptions in the text.** Hosts and clients read the exported table, and what a client's credential may be refused is its rows of the host: with `createProject` among them, an editor could create no project.
- **One exported function for the role, not prose each host implements.** Copies of an access rule drift apart, and a mistake grants access silently. Vectors alone would have every host write its own copy and an adapter.
- **No answer repeated to who used a link.** The host would keep who used it only to offer again what they already have.
- **A deploy token keeps going before an account.** `telo run --share` replacing it, or another order, would silently change what that machine deploys as.
- **`last_project_admin` instead of letting a project lose its last admin.** Otherwise only the host's admin could repair it.
- **No custom roles and no groups.** Three roles are what every request is already judged by.
- **One `oauth` entry per client.** The host can then hold an editor's page to less than the CLI. A scope would not do: a page asks for whatever scope it likes, but cannot change where its client redirects.
- **No sign-in borrowed from another client.** A host admin's CLI would be refused in words about an editor, and the code for it would outlive a transition that ends by itself within 90 days.
- **`Access.role` null with any membership, not where one gives more.** That comparison would be a second rule for roles, run on every `getAccess`.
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

Where Ana's account may not create projects, the same command is refused:

```console
$ telo deploy projects create Shop --slug shop --stage Staging --target eu-1
error  https://telo.apps.example.com: This account may not create projects here. Ask for an invitation to one, or ask the host's admin to let you create them.  insufficient_role
```

Somebody with no role and no project yet, on a host with a default target, starts with a deploy. Before, its first request was refused them:

```console
$ telo deploy ./apps/blog --create --project blog
blog · production · telo 0.153.0 (this telo)
  4f2c9a1
  uploaded 48213 bytes
  wrote telo-workspace.yaml
  dep_3Yn6Bt1Rw8Mk5Xc9Hq2ZvF  queued
healthy  dep_3Yn6Bt1Rw8Mk5Xc9Hq2ZvF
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
shop  prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK  Shop  deployer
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

Ana lets Bo into production too, adds Dan and Cleo, whose ids she has from another project's members, and takes back a link she sent to nobody:

```console
$ telo deploy members update acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz --all-stages --project shop
acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz  octocat  deployer  all stages
$ telo deploy members update acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz --allow-stage staging --allow-stage production --project shop
acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz  octocat  deployer  staging, production
$ telo deploy members add acc_7Gm4Ps2Xd9Kv6Rz1Nb3TcW --role deployer --allow-stage staging --project shop
acc_7Gm4Ps2Xd9Kv6Rz1Nb3TcW  Dan  dan@example.net  deployer  staging
$ telo deploy members add acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH --role viewer --project shop
acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH  Cleo  cleo@example.net  viewer  all stages
$ telo deploy invitations revoke inv_3Rc9Yt6Pj2Xv8Lm1Qa5WnB --project shop
  revoked inv_3Rc9Yt6Pj2Xv8Lm1Qa5WnB
```

The first `update` left Bo a viewer in production, which is protected; naming it admits him, and he goes on creating apps as before.

She cannot leave the project without an admin:

```console
$ telo deploy members remove acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc --project shop
error  https://telo.apps.example.com: Ana is the last admin of Shop: make somebody else its admin first.  last_project_admin
$ telo deploy members update acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH --role admin --project shop
acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH  Cleo  cleo@example.net  admin  all stages
$ telo deploy members remove acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc --project shop
  removed acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc from shop
```

A member the host has blocked reads `blocked` and does not count. Had Cleo been blocked by then, Ana would have been refused still:

```console
$ telo deploy members list --project shop
acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc  Ana  ana@acme.com  admin  all stages
acc_2Bn7Xk4Wq9Zs5Mv1Lc8RtH  Cleo  cleo@example.net  admin  all stages  (blocked)
$ telo deploy members remove acc_5Tq1Zr8mVn3Kx7Lb2Wd9Jc --project shop
error  https://telo.apps.example.com: Ana is the last admin of Shop who is not blocked: make somebody else its admin first.  last_project_admin
```

Later Bo leaves by himself, with the id `telo auth status` shows him:

```console
$ telo auth status
Signed in to https://telo.apps.example.com as octocat, acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz
Not signed in to https://accounts.telo.run
  run: telo auth login
$ telo deploy members remove acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz --project shop
  removed acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz from shop
```

Before, that first line ended at `octocat`. `telo auth status -o json` gains `principal`:

```json
{
  "ok": false,
  "signedIn": false,
  "issuer": "https://accounts.telo.run",
  "account": null,
  "resources": null,
  "verified": false,
  "controlPlanes": [
    {
      "address": "https://telo.apps.example.com",
      "verified": true,
      "role": null,
      "principal": { "type": "user", "id": "acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz", "name": "octocat" }
    }
  ]
}
```

Dan is signed in with his account and has `TELO_DEPLOY_TOKEN` set for the same host. He accepts an invitation to another project:

```console
$ telo deploy invitations accept < invitation.txt
docs  prj_8Zc5Wk2Tn7Jx4Qm9Ld1RvG  Docs
  TELO_DEPLOY_TOKEN goes before your account at https://telo.apps.example.com: unset it to work on Docs
```

With a deploy token kept on the machine instead, the last line is:

```console
  the deploy token kept for https://telo.apps.example.com goes before your account: run `telo auth login https://telo.apps.example.com` to replace it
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
  "role": "deployer",
  "version": 1,
  "createdAt": "2027-01-01T09:50:00Z",
  "updatedAt": "2027-01-01T09:50:00Z"
}
```

`role` there is what he may do in the project as a whole: create an app, but no stage. What he may do in `staging` is on the stage, as `listStages` answers it; `role` and `placement.isolated` are new:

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
| `addMember` for a member; `readInvitation`, `acceptInvitation` by one, its link used or not | 409 `member_exists`: "Cleo is a member of Shop already." |
| `addMember` for an id no account has | 404 `not_found` |
| `addMember`, `updateMember`, `createInvitation` naming a stage the project does not have | 422 `validation_failed` at `/body/stages/<i>`: "The limit names a stage this project does not have." |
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
  "requiredRole": null,
  "stageId": null
}
```

Ana's `getAccess` has `"role": null`, `"projects": null`, `"stages": null`, `"canCreateProjects": true` and `"consoleUrl": null`.

A CLI signed in before its host listed `telo-cli` holds a sign-in kept for `studio`, and is asked once. Before, the first command listed the projects with that sign-in:

```console
$ telo deploy projects list
error  Not signed in to https://telo.apps.example.com, which signs in by oauth, oauth, token. Run `telo auth login https://telo.apps.example.com`, or set TELO_DEPLOY_TOKEN.  ERR_DEPLOY_NOT_SIGNED_IN
$ telo auth login https://telo.apps.example.com
Signed in to https://telo.apps.example.com as octocat, acc_9Wn3Vb6cXk1Jq8Ms5Ft2Dz
$ telo deploy projects list
shop  prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK  Shop  deployer
```
