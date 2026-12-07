import type { Deployment, Stage } from "../generated/shapes.js";
import { VERSION_TYPES } from "../generated/codes.js";
import { versionOfEtag } from "../preconditions.js";
import { expect, Skipped } from "./client.js";
import { NO_ID, type CheckContext } from "./runner.js";

/** The nine required requests. */
export async function requiredChecks(context: CheckContext): Promise<void> {
  const { client, options } = context;
  const check = (id: string, body: () => Promise<void>): Promise<void> => context.check(id, null, body);

  await check("getAccess.admin", async () => {
    const access = await client.ok("getAccess");
    expect(access.role === "admin" && access.projects === null && access.stages === null, "the token is not an admin's, or is limited");
  });

  await check("listProjects.pages", async () => {
    const whole: { id: string }[] = await client.all("listProjects");
    const paged: { id: string }[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.ok("listProjects", { query: { limit: 1, cursor } });
      expect(page.items.length <= 1, "a page is longer than its limit");
      paged.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(JSON.stringify(paged.map(({ id }) => id)) === JSON.stringify(whole.map(({ id }) => id)), "the pages do not add up to the list");
  });

  await check("listProjects.cursor", async () => {
    await client.refused("listProjects", "validation_failed", { query: { cursor: "not-a-cursor-of-this-list" } });
  });

  await check("lookup.names", async () => {
    const { project, stage, app, environment } = context.need();
    for (const query of [{ project: project.id, stage: stage.id, app: app.id }, { project: project.slug, stage: stage.slug, app: app.slug }]) {
      const found = await client.ok("lookup", { query });
      expect(found.project?.id === project.id && found.stage?.id === stage.id && found.app?.id === app.id && found.environment?.id === environment.id, `lookup found something else by ${JSON.stringify(query)}`);
    }
  });

  await check("lookup.missing", async () => {
    const { project } = context.need();
    const none = await client.ok("lookup", { query: { project: NO_ID, stage: "nowhere", app: "nothing" } });
    expect(Object.values(none).every((value) => value === null), "lookup of nothing is not all null");
    const some = await client.ok("lookup", { query: { project: project.id, stage: "nowhere-at-all", app: "nothing-at-all" } });
    expect(some.project?.id === project.id && some.stage === null && some.app === null && some.environment === null, "lookup of a project alone names more");
    await client.refused("lookup", "validation_failed");
  });

  await check("lookup.default_stage", async () => {
    const { project, app } = context.need();
    const { items } = (await client.ok("listStages", { parameters: { project: project.id } })) as { items: Stage[] };
    const { project: now } = await client.ok("lookup", { query: { project: project.id, stage: items[0]!.id } });
    const called = await client.call("lookup", { query: { project: project.id, app: app.id } });
    if (now.defaultStageId === null) expect(called.problem?.code === "stage_required", "with no default stage, a lookup naming none is stage_required");
    else expect(called.body?.stage?.id === now.defaultStageId, "without a stage, lookup did not answer the default");
  });

  await check("listStages.order", async () => {
    const { project } = context.need();
    const { items } = (await client.ok("listStages", { parameters: { project: project.id } })) as { items: Stage[] };
    expect(items.every(({ position }, at) => position === at + 1), "the stages are not in order");
    const defaults = items.filter(({ isDefault }) => isDefault);
    expect(defaults.length <= 1 && defaults.every((stage) => !stage.protected), "more than one stage is the default, or a protected one is");
  });

  await check("listApps.holds", async () => {
    const { project, app } = context.need();
    const apps: { id: string }[] = await client.all("listApps", { parameters: { project: project.id } });
    expect(apps.some(({ id }) => id === app.id), "the app is not in its project's list");
  });

  await check("getEnvironment.etag", async () => {
    const { environment } = context.need();
    const called = await client.call("getEnvironment", { parameters: { environment: environment.id } });
    expect(versionOfEtag(called.headers.get("etag") ?? "") === called.body?.version, "the ETag does not name the environment's version");
  });

  await check("createDeployment.key_required", async () => {
    const { environment } = context.need();
    const body = { version: options.version ?? { type: "oci", version: "conformance" } };
    await client.refused("createDeployment", "idempotency_key_required", { parameters: { environment: environment.id }, body });
    await client.refused("createDeployment", "idempotency_key_required", { parameters: { environment: environment.id }, body, key: "x".repeat(256) });
  });

  await check("createDeployment.version_types", async () => {
    const { environment } = context.need();
    // Uploaded through the archive routes, a source is refused for the feature where `archives` is not served.
    const askable = (type: string) => type !== "source" || client.discovery.features.includes("archives");
    const other = VERSION_TYPES.find((type) => !client.discovery.versionTypes.includes(type) && askable(type));
    if (other === undefined) throw new Skipped("the host deploys every type of version");
    const version = other === "oci" ? { type: other, version: "conformance" } : { type: other, digest: `sha256:${"0".repeat(64)}` };
    await client.refused("createDeployment", "version_type_unsupported", { parameters: { environment: environment.id }, body: { version }, key: context.key() });
  });

  let deployment: Deployment | null = null;
  await check("createDeployment.idempotent", async () => {
    const { app, environment } = context.need();
    if (!options.version) throw new Skipped("no version was named to deploy");
    const path = app.source.type === "workspace" && app.source.path !== null ? { path: app.source.path } : {};
    const key = context.key();
    const provenance = { repository: "https://token:secret@example.com/acme/shop.git", commit: "0".repeat(40), ...path, dirty: false, gitIgnoredFiles: 0 };
    const body = { version: options.version, provenance, ...(options.runtime ? { runtime: options.runtime } : {}) };
    const send = { parameters: { environment: environment.id }, body, key };
    const first = await client.call("createDeployment", send);
    expect(first.status === 202, `createDeployment answered ${first.status} ${first.problem?.code ?? ""} ${first.problem?.detail ?? ""}`);
    const created: Deployment = first.body;
    deployment = created;
    expect(created.trigger === "deploy" && created.environmentId === environment.id, "the deployment is not the one asked for");
    expect(!JSON.stringify(created).includes("secret@"), "the repository's credentials were kept");
    const again = await client.call("createDeployment", send);
    expect(again.status === 202 && again.body?.id === created.id, "a repeat with the same key made another deployment");
    await client.refused("createDeployment", "idempotency_key_reused", { ...send, body: { ...body, provenance: { ...provenance, dirty: true } } });
    await client.refused("createDeployment", "validation_failed", { ...send, key: context.key(), body: { ...body, provenance: { commit: "0".repeat(40) } } });
  });

  await check("getDeployment.healthy", async () => {
    if (!deployment) throw new Skipped("nothing was deployed");
    const { environment } = context.need();
    const over = await context.settled(deployment);
    expect(over.id === deployment.id && over.startedAt !== null && over.error === null, "the deployment that is over is not itself");
    const now = await client.ok("getEnvironment", { parameters: { environment: environment.id } });
    expect(now.currentDeploymentId === over.id && now.latestDeploymentId === over.id, "the environment does not run what became healthy");
  });

  await check("listDeployments.newest_first", async () => {
    const { environment } = context.need();
    const all: Deployment[] = await client.all("listDeployments", { parameters: { environment: environment.id } });
    const times = all.map(({ createdAt }) => Date.parse(createdAt));
    expect(times.every((time, at) => at === 0 || time <= times[at - 1]!), "the deployments are not newest first");
    expect(all.every(({ spec }) => spec === null), "a list carries a spec");
    if (deployment) expect(all.some(({ id }) => id === deployment!.id), "the deployment is not in its environment's list");
  });
}
