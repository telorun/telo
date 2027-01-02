// The accounts of the full test host, and the projects' members and invitations.
import type { Discovery, Id, Principal, Role } from "../src/generated/shapes.js";
import { encodeBase64url } from "../src/base64url.js";
import type { RoleSource } from "../src/requests.js";
import { decodeToken, encodeToken } from "../src/tokens.js";
import { isHostAdmin, pageOf, Refusal, type Caller, type HandledRequest, type HostDescription, type TenRequestHost } from "../src/fixture-host/index.js";
import type { FullHostHandlers } from "./full-host.js";

/** What the host holds of an account. */
export interface AccountSettings {
  /** The role the account has outside memberships; none when left out. */
  readonly role?: Role | null;
  /** Whether it may create projects; a host's admin always may. */
  readonly canCreateProjects?: boolean;
  /** A blocked account signs in nowhere and does not count as a project's admin. */
  readonly blocked?: boolean;
  readonly email?: string | null;
}

export interface AccountsWorld {
  /** An account, signed in: `token` is its credential, standing for its sign-in. */
  account(name: string, settings?: AccountSettings): { readonly id: Id; readonly token: string };
  setAccount(id: Id, settings: AccountSettings): void;
  /** Another sign-in of an account; `heldToProjects` refuses it the requests of the host. */
  signIn(id: Id, options?: { readonly heldToProjects?: boolean }): string;
}

interface Account extends Required<AccountSettings> {
  readonly id: Id;
  readonly name: string;
}

interface Membership {
  role: Role;
  stages: readonly Id[] | null;
  readonly addedBy: Principal;
  readonly addedAt: string;
}

interface Invited {
  readonly id: Id;
  readonly projectId: Id;
  role: Role;
  stages: readonly Id[] | null;
  readonly createdBy: Principal;
  readonly createdAt: string;
  readonly expiresAt: string;
  ended: "used" | "revoked" | null;
}

const LASTS_MILLISECONDS = 7 * 86_400_000;

/**
 * Refuses a limit that names what is not there, every such entry at once: in `ofProject`'s requests, a
 * stage the project does not have; else a project or stage the host does not have, or a stage of none of
 * the projects named with it.
 */
export function checkLimit(host: TenRequestHost, { stages, projects }: { readonly stages?: readonly Id[] | null; readonly projects?: readonly Id[] | null }, ofProject?: Id): void {
  const errors: { pointer: string; code: string; message: string }[] = [];
  const refuse = (member: string, index: number, message: string): void => void errors.push({ pointer: `/body/${member}/${index}`, code: "invalid_value", message });
  projects?.forEach((id, index) => {
    if (!host.projects.has(id)) refuse("projects", index, "is no project");
  });
  stages?.forEach((id, index) => {
    const stage = host.stages.get(id);
    const owner = stage && host.projects.has(stage.projectId) ? stage.projectId : null;
    if (ofProject !== undefined) {
      if (owner !== ofProject) refuse("stages", index, "is no stage of the project");
    } else if (owner === null) refuse("stages", index, "is no stage");
    else if (projects && !projects.includes(owner)) refuse("stages", index, "is a stage of none of the projects");
  });
  if (errors.length === 0) return;
  const detail = ofProject === undefined ? "The limit names a stage or a project that is not there." : "The limit names a stage this project does not have.";
  throw new Refusal("validation_failed", detail, { status: 422, errors });
}

export function fullHostMembers(host: TenRequestHost, options: { readonly invitationPage: boolean }) {
  const accounts = new Map<Id, Account>();
  const members = new Map<Id, Map<Id, Membership>>();
  const invitations = new Map<Id, Invited>();
  /** An invitation's id by its token. */
  const issued = new Map<string, Id>();
  const audit: unknown[] = [];
  const consoleUrl = `${host.address}/console`;

  const record = (action: string, actor: Principal, target: { type: string; id: Id }, projectId: Id): void => {
    audit.unshift({ id: `aud_${String(audit.length + 1).padStart(22, "0")}`, at: host.at(), actor, action, target, projectId, clientAddress: null, userAgent: null, metadata: {} });
  };
  const membersOf = (projectId: Id): Map<Id, Membership> => {
    if (!members.has(projectId)) members.set(projectId, new Map());
    return members.get(projectId)!;
  };
  const accountOf = (caller: Caller): Account | undefined => (caller.principal.type === "user" ? accounts.get(caller.principal.id) : undefined);
  const join = (projectId: Id, accountId: Id, role: Role, stages: readonly Id[] | null, addedBy: Principal): void => {
    membersOf(projectId).set(accountId, { role, stages, addedBy, addedAt: host.at() });
  };

  const membershipOf = (caller: Caller, projectId: Id): RoleSource | null => {
    const account = accountOf(caller);
    const membership = account && members.get(projectId)?.get(account.id);
    return membership ? { role: membership.role, projects: [projectId], stages: membership.stages } : null;
  };
  const mayCreateProjects = (caller: Caller): boolean => {
    const account = accountOf(caller);
    return account ? account.role === "admin" || account.canCreateProjects : isHostAdmin(caller);
  };
  /** An account's role is read at every request; a blocked one's credentials stand for nobody. */
  const authenticate = (token: string): Caller | null => {
    const caller = host.callers.get(token);
    const account = caller && accountOf(caller);
    if (!account) return caller ?? null;
    return account.blocked ? null : { ...caller, role: account.role };
  };

  const isAdminOf = (caller: Caller, projectId: Id): boolean => host.core.projectRole(caller, projectId) === "admin";
  const member = (projectId: Id, accountId: Id, caller: Caller): object => {
    const { role, stages, addedBy, addedAt } = membersOf(projectId).get(accountId)!;
    const { name, email, blocked } = accounts.get(accountId)!;
    return { accountId, name, email: isAdminOf(caller, projectId) ? email : null, role, stages, status: blocked ? "blocked" : "active", addedBy, addedAt };
  };
  const existing = (projectId: Id, accountId: string): Membership => {
    const found = members.get(projectId)?.get(accountId);
    if (!found) throw new Refusal("not_found");
    return found;
  };

  /** Refuses what would leave a project with no active admin limited to no stage; `next` is null for a removal. */
  const keepAnAdmin = (projectId: Id, accountId: Id, next: Pick<Membership, "role" | "stages"> | null): void => {
    const unlimited = ({ role, stages }: Pick<Membership, "role" | "stages">): boolean => role === "admin" && stages === null;
    const all = [...membersOf(projectId)];
    const counts = ([id, membership]: (typeof all)[number]): boolean => unlimited(membership) && !accounts.get(id)!.blocked;
    const mine = all.find(([id]) => id === accountId)!;
    if (!counts(mine) || (next && unlimited(next))) return;
    const others = all.filter((entry) => entry !== mine);
    if (others.some(counts)) return;
    const blocked = others.some(([, membership]) => unlimited(membership)) ? " who is not blocked" : "";
    throw new Refusal("last_project_admin", `${accounts.get(accountId)!.name} is the last admin of ${host.projects.get(projectId)!.name}${blocked}: make somebody else its admin first.`);
  };

  const open = (invitation: Invited): boolean => invitation.ended === null && Date.parse(host.at()) < Date.parse(invitation.expiresAt);
  const invitationRecord = ({ id, role, stages, createdBy, createdAt, expiresAt }: Invited): object => ({ id, role, stages, createdBy, createdAt, expiresAt });
  const invalidInvitation = (): Refusal => new Refusal("invitation_invalid", "This invitation cannot be used. Ask for another.");
  /** What `readInvitation` and `acceptInvitation` judge, in their one order. */
  const offered = (caller: Caller, token: string): { invitation: Invited; account: Account } => {
    const account = accountOf(caller);
    if (!account) throw new Refusal("account_required", "A deploy token is nobody's account: sign in to accept an invitation.");
    const invitation = invitations.get(issued.get(token) ?? "");
    if (!invitation || (invitation.ended !== "used" && !open(invitation))) throw invalidInvitation();
    if (membersOf(invitation.projectId).has(account.id)) throw new Refusal("member_exists", `${account.name} is a member of ${host.projects.get(invitation.projectId)!.name} already.`);
    if (invitation.ended === "used") throw invalidInvitation();
    return { invitation, account };
  };
  const project = (request: HandledRequest) => host.named(host.projects, request.parameters.project);

  const handlers: FullHostHandlers = {
    listMembers: (request) => {
      const { id } = project(request);
      const page = pageOf([...membersOf(id).keys()], request.query);
      return { status: 200, body: { ...page, items: page.items.map((accountId) => member(id, accountId, request.caller)) } };
    },
    addMember: (request) => {
      const { id } = project(request);
      const { accountId, role, stages } = request.body;
      const account = accounts.get(accountId);
      if (!account) throw new Refusal("not_found");
      checkLimit(host, { stages }, id);
      if (membersOf(id).has(accountId)) throw new Refusal("member_exists", `${account.name} is a member of ${host.projects.get(id)!.name} already.`);
      join(id, accountId, role, stages ?? null, request.caller.principal);
      record("member.added", request.caller.principal, { type: "member", id: accountId }, id);
      const again = (): object => (existing(id, accountId), member(id, accountId, request.caller));
      return { status: 201, body: member(id, accountId, request.caller), again };
    },
    updateMember: (request) => {
      const { id } = project(request);
      const accountId = request.parameters.account!;
      const membership = existing(id, accountId);
      const { role = membership.role, stages = membership.stages } = request.body;
      checkLimit(host, { stages: request.body.stages }, id);
      keepAnAdmin(id, accountId, { role, stages });
      Object.assign(membership, { role, stages });
      record("member.updated", request.caller.principal, { type: "member", id: accountId }, id);
      return { status: 200, body: member(id, accountId, request.caller) };
    },
    removeMember: (request) => {
      const { id } = project(request);
      const accountId = request.parameters.account!;
      existing(id, accountId);
      keepAnAdmin(id, accountId, null);
      membersOf(id).delete(accountId);
      record("member.removed", request.caller.principal, { type: "member", id: accountId }, id);
      return { status: 204 };
    },
    listInvitations: (request) => {
      const { id } = project(request);
      const items = [...invitations.values()].filter((one) => one.projectId === id && open(one)).reverse().map(invitationRecord);
      return { status: 200, body: pageOf(items, request.query) };
    },
    createInvitation: (request) => {
      const { id: projectId } = project(request);
      checkLimit(host, { stages: request.body.stages }, projectId);
      const createdAt = host.at();
      const invitation: Invited = {
        id: host.newId("invitation"),
        projectId,
        role: request.body.role,
        stages: request.body.stages ?? null,
        createdBy: request.caller.principal,
        createdAt,
        expiresAt: new Date(Date.parse(createdAt) + LASTS_MILLISECONDS).toISOString(),
        ended: null,
      };
      invitations.set(invitation.id, invitation);
      const token = encodeToken({ kind: "project-invitation", address: host.address, secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))) });
      issued.set(token, invitation.id);
      record("invitation.created", request.caller.principal, { type: "invitation", id: invitation.id }, projectId);
      return { status: 201, body: { token, url: options.invitationPage ? `${host.address}/#invitation=${token}` : null, record: invitationRecord(invitation) } };
    },
    revokeInvitation: (request) => {
      const invitation = invitations.get(request.parameters.invitation!);
      if (!invitation || !open(invitation)) throw new Refusal("not_found");
      invitation.ended = "revoked";
      record("invitation.revoked", request.caller.principal, { type: "invitation", id: invitation.id }, invitation.projectId);
      return { status: 204 };
    },
    readInvitation: ({ caller, body }) => {
      const { invitation } = offered(caller, body.token);
      const { projectId, role, stages, createdBy, expiresAt } = invitation;
      const stageNames = stages && host.stagesOf(projectId).filter(({ id }) => stages.includes(id)).map(({ name }) => name);
      return { status: 200, body: { projectName: host.projects.get(projectId)!.name, role, stageNames, invitedBy: createdBy, expiresAt } };
    },
    acceptInvitation: ({ caller, body }) => {
      const { invitation, account } = offered(caller, body.token);
      const { projectId, role, stages, createdBy } = invitation;
      join(projectId, account.id, role, stages, createdBy);
      invitation.ended = "used";
      record("invitation.accepted", caller.principal, { type: "invitation", id: invitation.id }, projectId);
      const joined = host.projects.get(projectId)!;
      const again = (): object => {
        if (!members.get(projectId)?.has(account.id)) throw invalidInvitation();
        return joined;
      };
      return { status: 200, body: joined, again };
    },
    getAccess: ({ caller }) => {
      const { principal, expiresAt } = caller;
      const account = accountOf(caller);
      // With a membership, the credential's own role no longer says what may be done.
      const told = !account || isHostAdmin(caller) || ![...members.values()].some((one) => one.has(account.id));
      const role = told ? caller.role : null;
      return {
        status: 200,
        body: {
          principal, role, projects: role === null ? null : caller.projects, stages: role === null ? null : caller.stages, expiresAt,
          canCreateProjects: mayCreateProjects(caller), consoleUrl: account?.role === "admin" ? consoleUrl : null,
        },
      };
    },
  };

  const signIn = (id: Id, { heldToProjects = false }: { heldToProjects?: boolean } = {}): string => {
    const account = accounts.get(id);
    if (!account) throw new TypeError(`no account ${id}`);
    return host.mint({
      principal: { type: "user", id, name: account.name }, role: account.role, projects: null, stages: null, expiresAt: null,
      ...(heldToProjects ? { hostRequestsRefused: `A sign-in from this editor does not administer the host. Use ${consoleUrl}.` } : {}),
    });
  };
  const world: AccountsWorld = {
    account(name, settings = {}) {
      const id = host.newId("account");
      accounts.set(id, { id, name, role: null, canCreateProjects: false, blocked: false, email: `${name.toLowerCase()}@acme.com`, ...settings });
      return { id, token: signIn(id) };
    },
    setAccount(id, settings) {
      const account = accounts.get(id);
      if (!account) throw new TypeError(`no account ${id}`);
      accounts.set(id, { ...account, ...settings });
    },
    signIn,
  };

  return {
    handlers,
    world,
    audit,
    description: { authenticate, membershipOf, mayCreateProjects } satisfies Partial<HostDescription>,
    /** The project an invitation's id names, for the request that names one by it. */
    projectOfInvitation: (id: string): Id | null => invitations.get(id)?.projectId ?? null,
    /** The account that creates a project is its admin; a deploy token leaves it with none. */
    created(projectId: Id, caller: Caller): void {
      if (accountOf(caller)) join(projectId, caller.principal.id, "admin", null, caller.principal);
    },
    removedProject(projectId: Id): void {
      members.delete(projectId);
      for (const [id, invitation] of invitations) if (invitation.projectId === projectId) invitations.delete(id);
    },
    /** A limit keeps being one without the stage that goes. */
    removedStage(stageId: Id): void {
      const without = (holder: { stages: readonly Id[] | null }): void => void (holder.stages &&= holder.stages.filter((id) => id !== stageId));
      for (const project of members.values()) for (const membership of project.values()) without(membership);
      for (const invitation of invitations.values()) without(invitation);
    },
  };
}

/** The ways of signing in, `oauth` first: one entry per client. */
export function accountAuthorization(address: string): NonNullable<Discovery["authorization"]> {
  return [
    ...["telo-cli", "studio"].map((clientId) => ({ type: "oauth", issuer: address, clientId, resource: address, scopes: [] })),
    { type: "token" },
    { type: "id-token", url: `${address}/deploy/id-token` },
  ];
}
