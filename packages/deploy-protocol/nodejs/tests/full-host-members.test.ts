// What accounts may do is held to the full test host: an account's sign-in is bound to a key the
// conformance command does not hold.
import { describe, expect, it } from "vitest";
import { ConformanceClient, type CallOptions } from "../src/conformance/client.js";
import { judge } from "../src/fixture-host/index.js";
import type { CreatedInvitation, Project, Stage } from "../src/generated/shapes.js";
import { requestNamed, type RequestId } from "../src/requests.js";
import { fullHost, fullHostWorld, type FullHostOptions } from "./full-host.js";

const address = "https://telo.example.com";
const version = { type: "oci", ref: "registry.example.com/acme/shop", version: "1.0.0" };

function served(options: FullHostOptions = {}) {
  const host = fullHost(address, undefined, options);
  const client = new ConformanceClient(address, host.token, async (input, init) => host.handle(new Request(input as string, init)));
  client.discovery = host.core.discovery();
  const people = fullHostWorld(host);
  let keys = 0;
  const as = (token: string) => {
    const sent = (more: CallOptions): CallOptions => ({ key: `key ${++keys}`, ...more, token });
    return {
      ok: (id: RequestId, more: CallOptions = {}): Promise<any> => client.ok(id, sent(more)),
      call: (id: RequestId, more: CallOptions = {}) => client.call(id, sent(more)),
      refused: (id: RequestId, code: string, more: CallOptions = {}) => client.refused(id, code, sent(more)),
    };
  };
  const admin = as(host.token);
  /** An account, signed in, with what it sends. */
  const person = (name: string, settings: Parameters<typeof people.account>[1] = {}) => {
    const { id, token } = people.account(name, settings);
    return { id, ...as(token) };
  };
  /** A project its creator is the admin of, with the stages `production` and `staging`. */
  const projectOf = async (creator: ReturnType<typeof person>, name: string) => {
    const project: Project = await creator.ok("createProject", { body: { name } });
    await creator.ok("createStage", { parameters: { project: project.id }, body: { name: "Staging" } });
    const stages = async (): Promise<Stage[]> => (await creator.ok("listStages", { parameters: { project: project.id } })).items;
    const [production, staging] = await stages();
    return { id: project.id, path: { project: project.id }, production: production!, staging: staging!, stages };
  };
  const protect = (stage: Stage) => admin.ok("updateStage", { parameters: { stage: stage.id }, body: { protected: true }, ifMatch: stage.version });
  return { host, people, as, admin, person, projectOf, protect };
}

const invite = (by: { ok: (id: RequestId, more: CallOptions) => Promise<any> }, project: string, role = "viewer", stages?: string[]): Promise<CreatedInvitation> =>
  by.ok("createInvitation", { parameters: { project }, body: { role, ...(stages ? { stages } : {}) } });

describe("the full host's invitations", () => {
  it("gives one of two accounts that accept a link at once the membership", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const shop = await projectOf(ana, "Shop");
    const { token } = await invite(ana, shop.id);
    const answers = await Promise.all([person("Bo"), person("Cleo")].map((one) => one.call("acceptInvitation", { body: { token } })));
    expect(answers.map(({ status, problem }) => [status, problem?.code ?? null]).sort()).toEqual([[200, null], [404, "invitation_invalid"]]);
    expect((await ana.ok("listMembers", { parameters: shop.path })).items).toHaveLength(2);
  });

  it("answers a repeat with its key, tells a member so, and nobody else anything", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo");
    const cleo = person("Cleo");
    const shop = await projectOf(ana, "Shop");
    const { token } = await invite(ana, shop.id);
    const unused = await invite(ana, shop.id);
    const send = { body: { token }, key: "accepting" };
    const joined = await bo.ok("acceptInvitation", send);
    expect(await bo.ok("acceptInvitation", send)).toEqual(joined);
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: cleo.id, role: "viewer" } });
    for (const [member, sent] of [[bo, token], [cleo, token], [cleo, unused.token]] as const) {
      await member.refused("acceptInvitation", "member_exists", { body: { token: sent } });
      await member.refused("readInvitation", "member_exists", { body: { token: sent } });
    }
    expect((await ana.ok("listInvitations", { parameters: shop.path })).items.map(({ id }: { id: string }) => id)).toEqual([unused.record.id]);
    await ana.ok("removeMember", { parameters: { ...shop.path, account: bo.id } });
    await bo.refused("acceptInvitation", "invitation_invalid", { body: { token } });
    await bo.refused("readInvitation", "invitation_invalid", { body: { token } });
  });

  it("answers a repeat of joining as gone once the membership is", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo");
    const cleo = person("Cleo");
    const shop = await projectOf(ana, "Shop");
    const { token } = await invite(ana, shop.id);
    const accepting = { body: { token }, key: "accepting" };
    const adding = { parameters: shop.path, body: { accountId: cleo.id, role: "viewer" }, key: "adding" };
    await bo.ok("acceptInvitation", accepting);
    await ana.ok("addMember", adding);
    for (const { id } of [bo, cleo]) await ana.ok("removeMember", { parameters: { ...shop.path, account: id } });
    await bo.refused("acceptInvitation", "invitation_invalid", accepting);
    await ana.refused("addMember", "not_found", adding);
    const creating = { body: { name: "Docs" }, key: "creating" };
    const docs: Project = await ana.ok("createProject", creating);
    await ana.ok("addMember", { parameters: { project: docs.id }, body: { accountId: cleo.id, role: "admin" } });
    await ana.ok("removeMember", { parameters: { project: docs.id, account: ana.id } });
    await ana.refused("createProject", "not_found", creating);
  });

  it("lists an invitation until it is accepted, revoked or expired", async () => {
    let now = new Date("2027-01-01T10:00:00Z");
    const { person, projectOf } = served({ now: () => now });
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo");
    const shop = await projectOf(ana, "Shop");
    const accepted = await invite(ana, shop.id);
    const revoked = await invite(ana, shop.id);
    const expiring = await invite(ana, shop.id);
    const listed = async (): Promise<string[]> => (await ana.ok("listInvitations", { parameters: shop.path })).items.map(({ id }: { id: string }) => id);
    await bo.ok("acceptInvitation", { body: { token: accepted.token } });
    await ana.ok("revokeInvitation", { parameters: { invitation: revoked.record.id } });
    expect(await listed()).toEqual([expiring.record.id]);
    now = new Date("2027-01-08T10:00:00Z");
    expect(await listed()).toEqual([]);
    await bo.refused("readInvitation", "member_exists", { body: { token: accepted.token } });
    await person("Cleo").refused("readInvitation", "invitation_invalid", { body: { token: expiring.token } });
  });
});

describe("the full host's members", () => {
  it("keeps a member of one project out of another's", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const dan = person("Dan", { canCreateProjects: true });
    await projectOf(ana, "Shop");
    const docs = await projectOf(dan, "Docs");
    await ana.refused("removeMember", "not_found", { parameters: { ...docs.path, account: dan.id } });
  });

  it("never takes a project's last active admin", async () => {
    const { people, person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const cleo = person("Cleo");
    const shop = await projectOf(ana, "Shop");
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: cleo.id, role: "admin" } });
    people.setAccount(cleo.id, { blocked: true });
    const parameters = { ...shop.path, account: ana.id };
    await ana.refused("removeMember", "last_project_admin", { parameters });
    await ana.refused("updateMember", "last_project_admin", { parameters, body: { role: "deployer" } });
    await ana.refused("updateMember", "last_project_admin", { parameters, body: { stages: [shop.staging.id] } });
    expect((await ana.ok("listMembers", { parameters: shop.path })).items.map(({ status }: { status: string }) => status)).toEqual(["active", "blocked"]);
  });

  it("lets a member leave, and send nobody else away", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const viewer = person("Bo");
    const deployer = person("Cleo");
    const shop = await projectOf(ana, "Shop");
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: viewer.id, role: "viewer" } });
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: deployer.id, role: "deployer", stages: [shop.staging.id] } });
    expect((await viewer.ok("listMembers", { parameters: shop.path })).items.map(({ email }: { email: string | null }) => email)).toEqual([null, null, null]);
    for (const member of [viewer, deployer]) {
      const { requiredRole } = await member.refused("removeMember", "insufficient_role", { parameters: { ...shop.path, account: ana.id } });
      expect(requiredRole).toBe("admin");
      await member.ok("removeMember", { parameters: { ...shop.path, account: member.id } });
      await member.refused("listMembers", "not_found", { parameters: shop.path });
    }
  });

  it("keeps a limit through a change of role and through its stage's deletion", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo");
    const shop = await projectOf(ana, "Shop");
    const parameters = { ...shop.path, account: bo.id };
    const [staging, production] = [shop.staging.id, shop.production.id];
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: bo.id, role: "deployer", stages: [staging, production] } });
    await ana.ok("updateMember", { parameters, body: { role: "viewer" } });
    expect((await ana.ok("updateMember", { parameters, body: { role: "deployer" } })).stages).toEqual([staging, production]);
    const both = await invite(ana, shop.id, "deployer", [staging, production]);
    const only = await invite(ana, shop.id, "deployer", [staging]);
    await ana.ok("deleteStage", { parameters: { stage: staging } });
    const left = (await ana.ok("updateMember", { parameters, body: { role: "deployer" } })).stages;
    expect(left).toEqual([production]);
    expect((await ana.ok("updateMember", { parameters, body: { stages: left } })).stages).toEqual([production]);
    expect((await ana.ok("listInvitations", { parameters: shop.path })).items.map(({ stages }: { stages: string[] }) => stages)).toEqual([[], [production]]);
    const cleo = person("Cleo");
    const names = async ({ token }: CreatedInvitation) => (await cleo.ok("readInvitation", { body: { token } })).stageNames;
    expect([await names(both), await names(only)]).toEqual([[shop.production.name], []]);
    await cleo.ok("acceptInvitation", { body: { token: only.token } });
    expect((await cleo.ok("lookup", { query: { project: shop.id } })).project.role).toBe("viewer");
  });

  it("refuses a limit naming no stage of the project, whichever way it is none, and changes nothing", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo");
    const cleo = person("Cleo");
    const shop = await projectOf(ana, "Shop");
    const docs = await projectOf(ana, "Docs");
    const parameters = { ...shop.path, account: bo.id };
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: bo.id, role: "viewer" } });
    await ana.ok("deleteStage", { parameters: { stage: shop.staging.id } });
    const unknown = "stg_0000000000000000000000";
    const requests: [RequestId, (stages: string[]) => CallOptions][] = [
      ["addMember", (stages) => ({ parameters: shop.path, body: { accountId: cleo.id, role: "deployer", stages } })],
      ["updateMember", (stages) => ({ parameters, body: { role: "deployer", stages } })],
      ["createInvitation", (stages) => ({ parameters: shop.path, body: { role: "deployer", stages } })],
    ];
    const before = await ana.ok("listMembers", { parameters: shop.path });
    for (const [request, sent] of requests) {
      const problems = [];
      for (const id of [unknown, docs.staging.id, shop.staging.id]) problems.push(await ana.refused(request, "validation_failed", sent([id])));
      const [first] = problems;
      expect(problems).toEqual([first, first, first]);
      expect([first!.status, first!.errors?.map(({ pointer }) => pointer)]).toEqual([422, ["/body/stages/0"]]);
      const two = await ana.refused(request, "validation_failed", sent([unknown, shop.production.id, docs.staging.id]));
      expect(two.errors?.map(({ pointer }) => pointer)).toEqual(["/body/stages/0", "/body/stages/2"]);
    }
    expect(await ana.ok("listMembers", { parameters: shop.path })).toEqual(before);
    expect((await ana.ok("listInvitations", { parameters: shop.path })).items).toEqual([]);
  });

  it("refuses a token and a trust whose limit names what is not there", async () => {
    const { admin, person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const shop = await projectOf(ana, "Shop");
    const docs = await projectOf(ana, "Docs");
    const requests: [RequestId, object][] = [
      ["createToken", { name: "ci", role: "deployer" }],
      ["createTrust", { type: "github", name: "main", repository: "acme/shop", role: "deployer" }],
    ];
    for (const [request, body] of requests) {
      const pointers = async (limit: object): Promise<string[] | undefined> => (await admin.refused(request, "validation_failed", { body: { ...body, ...limit } })).errors?.map(({ pointer }) => pointer);
      expect(await pointers({ stages: ["stg_0000000000000000000000"] })).toEqual(["/body/stages/0"]);
      expect(await pointers({ projects: [shop.id], stages: [shop.staging.id, docs.staging.id] })).toEqual(["/body/stages/1"]);
      expect(await pointers({ projects: [shop.id, "prj_0000000000000000000000"] })).toEqual(["/body/projects/1"]);
      await admin.ok(request, { body: { ...body, stages: [docs.staging.id] } });
    }
    expect((await admin.ok("listTokens")).items).toHaveLength(1);
    expect((await admin.ok("listTrusts")).items).toHaveLength(1);
  });

  it("moves a stage on a subscription for nobody, and says so only to its admin", async () => {
    const { host, person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo");
    const stranger = person("Dan");
    const shop = await projectOf(ana, "Shop");
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: bo.id, role: "deployer" } });
    host.stages.get(shop.staging.id)!.placement = { kind: "subscription", subscriptionId: "sub_0000000000000000000000", status: "active", endsAt: null, name: "Standard", provider: { name: "Acme Hosting", verified: true } };
    const sent = { parameters: { stage: shop.staging.id }, body: { placement: { kind: "target", targetId: "tgt_0000000000000000000000" } }, ifMatch: shop.staging.version };
    await stranger.refused("moveStage", "not_found", sent);
    await bo.refused("moveStage", "insufficient_role", sent);
    expect((await ana.refused("moveStage", "feature_unsupported", sent)).feature).toBeNull();
  });

  it("keeps another namespace on a stage's own target for what is created from then on", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const shop = await projectOf(ana, "Shop");
    const create = (name: string) => ana.ok("createApp", { parameters: shop.path, body: { name, source: { type: "oci", ref: version.ref } } });
    const placedIn = async (app: { id: string }) => (await ana.ok("lookup", { query: { project: shop.id, stage: shop.staging.id, app: app.id } })).environment.placement.namespace;
    const before = await create("Before");
    const { targetId } = shop.staging.placement as { targetId: string };
    const changed = await ana.ok("updateStage", { parameters: { stage: shop.staging.id }, body: { placement: { kind: "target", targetId, namespace: "blue" } }, ifMatch: shop.staging.version });
    expect([changed.placement.namespace, await placedIn(before), await placedIn(await create("After"))]).toEqual(["blue", null, "blue"]);
  });

  it("takes a stage off an ended subscription while an app is deployed in it, and moves none", async () => {
    const { host, person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const shop = await projectOf(ana, "Shop");
    const app = await ana.ok("createApp", { parameters: shop.path, body: { name: "Shop", source: { type: "oci", ref: version.ref } } });
    const { environment } = await ana.ok("lookup", { query: { project: shop.id, stage: shop.staging.id, app: app.id } });
    await ana.ok("createDeployment", { parameters: { environment: environment.id }, body: { version } });
    const subscription = { kind: "subscription" as const, subscriptionId: "sub_0000000000000000000000", status: "ended", endsAt: null, name: "Standard", provider: { name: "Acme Hosting", verified: true } };
    for (const held of [host.stages.get(shop.staging.id)!, host.environments.get(environment.id)!]) held.placement = subscription;

    const { targetId } = shop.staging.placement as { targetId: string };
    const changed = await ana.ok("updateStage", { parameters: { stage: shop.staging.id }, body: { placement: { kind: "target", targetId } }, ifMatch: shop.staging.version });
    const left = await ana.ok("getEnvironment", { parameters: { environment: environment.id } });
    expect([changed.placement.targetId, left.placement.kind]).toEqual([targetId, "subscription"]);
  });
});

describe("the full host's roles", () => {
  it("keeps a credential limited to stages or projects out of another project", async () => {
    const { admin, as, person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const shop = await projectOf(ana, "Shop");
    const docs = await projectOf(ana, "Docs");
    const source = { type: "oci", ref: version.ref };
    const app = await ana.ok("createApp", { parameters: docs.path, body: { name: "Docs", source } });
    const tokenFor = async (limit: object) => as((await admin.ok("createToken", { body: { name: "ci", role: "deployer", ...limit } })).token);
    const roleIn = async (who: ReturnType<typeof as>, project: string) => (await who.ok("lookup", { query: { project } })).project?.role ?? null;

    const staged = await tokenFor({ stages: [shop.staging.id] });
    expect([await roleIn(staged, shop.id), await roleIn(staged, docs.id)]).toEqual(["deployer", "viewer"]);
    const created = await staged.refused("createApp", "insufficient_role", { parameters: docs.path, body: { name: "Blog", source } });
    expect([created.requiredRole, created.stageId]).toEqual(["deployer", null]);
    await staged.refused("updateApp", "insufficient_role", { parameters: { app: app.id }, body: { name: "Blog" }, ifMatch: app.version });
    // Another project's stage lends this one's request no role.
    await staged.refused("createEnvironment", "insufficient_role", { parameters: { app: app.id }, body: { stageId: shop.staging.id } });
    await ana.refused("createEnvironment", "not_found", { parameters: { app: app.id }, body: { stageId: shop.staging.id } });

    const housed = await tokenFor({ projects: [shop.id] });
    await housed.refused("listApps", "not_found", { parameters: docs.path });
    expect((await housed.ok("listProjects")).items.map(({ id }: { id: string }) => id)).toEqual([shop.id]);

    await ana.ok("deleteStage", { parameters: { stage: shop.staging.id } });
    expect(await roleIn(staged, shop.id)).toBe("viewer");
  });

  it("never takes from a deployer of every project what a limited membership does not give", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo", { role: "deployer" });
    const shop = await projectOf(ana, "Shop");
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: bo.id, role: "deployer", stages: [shop.staging.id] } });
    const app = await bo.ok("createApp", { parameters: shop.path, body: { name: "Shop", source: { type: "oci", ref: version.ref } } });
    const { environment } = await bo.ok("lookup", { query: { project: shop.id, stage: shop.production.id, app: app.id } });
    await bo.ok("createDeployment", { parameters: { environment: environment.id }, body: { version } });
  });

  it("admits a deployer to the protected stage their limit names, and to creating an app", async () => {
    const { person, projectOf, protect } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo");
    const cleo = person("Cleo", { role: "deployer" });
    const shop = await projectOf(ana, "Shop");
    await protect(shop.production);
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: bo.id, role: "deployer", stages: [shop.staging.id, shop.production.id] } });
    const app = await bo.ok("createApp", { parameters: shop.path, body: { name: "Blog", source: { type: "oci", ref: version.ref } } });
    const { environment } = await bo.ok("lookup", { query: { project: shop.id, stage: shop.production.id, app: app.id } });
    await bo.ok("createDeployment", { parameters: { environment: environment.id }, body: { version } });
    const refused = await cleo.refused("createDeployment", "insufficient_role", { parameters: { environment: environment.id }, body: { version } });
    expect([refused.requiredRole, refused.stageId]).toEqual(["admin", shop.production.id]);
    expect((await cleo.ok("listStages", { parameters: shop.path })).items.map(({ role }: Stage) => role)).toEqual(["viewer", "deployer"]);
    const target = await ana.refused("listTargets", "insufficient_role");
    expect(target.requiredRole).toBeNull();
  });

  it("lets whoever may create projects start one, with no role and none yet", async () => {
    const { people, as, person, projectOf } = served();
    const bo = person("Bo", { canCreateProjects: true });
    expect((await bo.ok("listProjects")).items).toEqual([]);
    expect(await bo.ok("lookup", { query: { project: "blog" } })).toEqual({ project: null, stage: null, app: null, environment: null });
    expect((await bo.ok("listProjectPlacements")).items).not.toEqual([]);
    const blog = await projectOf(bo, "Blog");
    expect((await bo.ok("listMembers", { parameters: blog.path })).items.map(({ accountId, role }: { accountId: string; role: string }) => [accountId, role])).toEqual([[bo.id, "admin"]]);

    const owner = person("Owner", { role: "admin" });
    const editor = as(people.signIn(owner.id, { heldToProjects: true }));
    await editor.ok("createProject", { body: { name: "From the editor" } });
    const refused = await editor.refused("listTargets", "insufficient_role");
    expect([refused.requiredRole, refused.detail]).toEqual([null, `A sign-in from this editor does not administer the host. Use ${address}/console.`]);
    expect((await editor.ok("getAccess")).consoleUrl).toBe(`${address}/console`);
  });

  it("refuses a project to whoever may not create one, and says who may", async () => {
    const { host, person } = served();
    const bo = person("Bo");
    const refused = await bo.refused("createProject", "insufficient_role", { body: { name: "Blog" } });
    expect([refused.requiredRole, refused.detail]).toEqual([null, "This account may not create projects here. Ask for an invitation to one, or ask the host's admin to let you create them."]);
    expect([...host.projects.values()]).toHaveLength(1);
  });

  it("says no role of the credential while the account is a member, but the host admin's", async () => {
    const { person, projectOf } = served();
    const ana = person("Ana", { canCreateProjects: true });
    const bo = person("Bo", { role: "deployer" });
    const owner = person("Owner", { role: "admin" });
    const shop = await projectOf(ana, "Shop");
    await projectOf(owner, "Docs");
    await ana.ok("addMember", { parameters: shop.path, body: { accountId: bo.id, role: "viewer" } });
    const told = async (who: typeof bo) => {
      const { role, projects, stages } = await who.ok("getAccess");
      return [role, projects, stages];
    };
    expect(await told(bo)).toEqual([null, null, null]);
    await bo.ok("removeMember", { parameters: { ...shop.path, account: bo.id } });
    expect(await told(bo)).toEqual(["deployer", null, null]);
    expect(await told(owner)).toEqual(["admin", null, null]);
  });

  it("refuses a scope it does not know, naming no role, and hides an id that is not there", () => {
    const judged = (parameters: Record<string, string> = {}) => () =>
      judge({
        definition: { ...requestNamed("listStages"), scope: "organization" },
        parameters,
        caller: { principal: { type: "user", id: "acc_0000000000000000000000", name: "Ana" }, role: "admin", projects: null, stages: null, expiresAt: null },
        scope: null,
        sources: [{ role: "admin", projects: null, stages: null }],
        stageIds: [],
        mayCreateProjects: true,
      });
    expect(judged()).toThrow(expect.objectContaining({ problem: expect.objectContaining({ code: "insufficient_role", requiredRole: null }) }));
    expect(judged({ stage: "stg_0000000000000000000000" })).toThrow(expect.objectContaining({ problem: expect.objectContaining({ code: "not_found" }) }));
  });
});
