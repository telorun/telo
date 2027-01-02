import { sharesOrigin } from "../address.js";
import { FEATURES, GENERATION } from "../generated/codes.js";
import type { App, Deployment, Environment, Project, RuntimeChoice, Stage, VersionChoice } from "../generated/shapes.js";
import { REQUESTS } from "../generated/request-table.js";
import { discoveryUrl } from "../address.js";
import type { RequestDefinition, RequestId } from "../requests.js";
import { decodeToken } from "../tokens.js";
import { violations } from "../schema-validator.js";
import { ConformanceClient, Broken, expect, Skipped } from "./client.js";
import { featureChecks } from "./feature-checks.js";
import { projectPlacementChoice } from "./placement-choice.js";
import { requiredChecks } from "./required-checks.js";

export interface ConformanceOptions {
  readonly address: string;
  /** An admin's deploy token, limited to no project or stage. */
  readonly token: string;
  /** What is deployed by the checks that need something running; they are skipped without. */
  readonly version?: VersionChoice;
  /** The bytes of an archive `version` names, stored in the project worked in. */
  readonly archive?: Uint8Array;
  /** The `metadata.name` of that archive's application. */
  readonly application?: string;
  /** The telo it runs on. */
  readonly runtime?: RuntimeChoice;
  /** Where to work on a host that creates no projects; ids or slugs, the first found when left out. */
  readonly project?: string;
  readonly app?: string;
  readonly fetch?: typeof globalThis.fetch;
  /** How long a deployment may take, and how often it is read. */
  readonly deploymentTimeoutMs?: number;
  readonly pollMs?: number;
  readonly onCheck?: (check: CheckResult) => void;
}

export interface CheckResult {
  /** `<request or feature>.<what is checked>`. */
  readonly id: string;
  readonly feature: string | null;
  readonly outcome: "passed" | "failed" | "skipped";
  /** Why it failed or was skipped. */
  readonly detail: string | null;
}

export interface ConformanceReport {
  readonly address: string;
  readonly generation: number;
  readonly features: readonly string[];
  readonly checks: readonly CheckResult[];
  /** Whether no check failed. */
  readonly passed: boolean;
}

/** Where the checks work: a project of their own where the host creates projects. */
export interface Workspace {
  project: Project;
  stage: Stage;
  app: App;
  environment: Environment;
  /** A second stage of the project, where there is one. */
  second: { stage: Stage; environment: Environment } | null;
  /** The project was made for this run. */
  scratch: boolean;
}

export interface CheckContext {
  readonly client: ConformanceClient;
  readonly options: ConformanceOptions;
  /** A name no other run uses. */
  readonly unique: string;
  workspace: Workspace | null;
  /** The work, or the reason there is none. */
  need(): Workspace;
  check(id: string, feature: string | null, body: () => Promise<void>): Promise<void>;
  deploy(environment: Environment): Promise<Deployment>;
  settled(deployment: Deployment): Promise<Deployment>;
  key(): string;
}

/** A well-formed id that names nothing. */
export const NO_ID = "zzz_0000000000000000000000";

/**
 * Checks a live host against the protocol: discovery, the nine required requests, and every feature
 * it advertises. It works in a project it makes and removes where the host creates projects.
 */
export async function runConformance(options: ConformanceOptions): Promise<ConformanceReport> {
  const client = new ConformanceClient(options.address, options.token, options.fetch ?? ((...args) => globalThis.fetch(...args)));
  const checks: CheckResult[] = [];
  const random = (): string => [...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const context: CheckContext = {
    client,
    options,
    unique: `conformance-${random()}`,
    workspace: null,
    need() {
      if (!context.workspace) throw new Skipped("the host offers no project, stage and app to work in");
      return context.workspace;
    },
    async check(id, feature, body) {
      let outcome: CheckResult["outcome"] = "passed";
      let detail: string | null = null;
      try {
        await body();
      } catch (error) {
        outcome = error instanceof Skipped ? "skipped" : "failed";
        detail = error instanceof Skipped || error instanceof Broken ? error.message : `the check itself failed: ${error instanceof Error ? `${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ""}` : String(error)}`;
      }
      const result: CheckResult = { id, feature, outcome, detail };
      checks.push(result);
      options.onCheck?.(result);
    },
    async deploy(environment) {
      if (!options.version) throw new Skipped("no version was named to deploy");
      const body = { version: options.version, ...(options.runtime ? { runtime: options.runtime } : {}) };
      return context.settled(await client.ok("createDeployment", { parameters: { environment: environment.id }, body, key: context.key() }));
    },
    async settled(deployment) {
      const until = Date.now() + (options.deploymentTimeoutMs ?? 600_000);
      let current = deployment;
      while (current.finishedAt === null) {
        expect(Date.now() < until, `deployment ${deployment.id} is still ${current.status}`);
        await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1000));
        current = await client.ok("getDeployment", { parameters: { deployment: deployment.id } });
      }
      expect(current.status === "healthy", `deployment ${current.id} ended ${current.status}: ${current.error?.code ?? ""} ${current.error?.message ?? ""}`);
      return current;
    },
    key: () => `conformance ${random()}${random()}`,
  };
  const report = (): ConformanceReport => ({
    address: client.address,
    generation: GENERATION,
    features: client.discovery?.features ?? [],
    checks,
    passed: checks.every(({ outcome }) => outcome !== "failed"),
  });

  await context.check("discover.document", null, () => discover(context));
  if (!client.discovery) return report();
  await context.check("token.address", null, async () => {
    const { kind, address } = decodeToken(options.token);
    expect(kind === "deploy" && address === client.address, "the token is not a deploy token of this address");
  });
  try {
    await context.check("workspace.found", null, () => prepare(context));
    if (options.archive && options.version?.type === "archive") await context.check("workspace.archive", "archives", () => upload(context));
    await guards(context);
    await requiredChecks(context);
    await featureChecks(context);
  } finally {
    if (context.workspace?.scratch) await context.check("workspace.removed", "projects.create", () => remove(context));
  }
  return report();
}

async function discover({ client, options }: CheckContext): Promise<void> {
  const fetch = options.fetch ?? globalThis.fetch;
  const response = await fetch(discoveryUrl(client.address), { redirect: "manual" });
  expect(response.status === 200, `discovery answered ${response.status}`);
  const body: unknown = await response.json().catch(() => null);
  const found = violations("Discovery", body);
  expect(found.length === 0, `discovery's ${found[0]?.pointer || "/"} ${found[0]?.message}`);
  const discovery = body as ConformanceClient["discovery"];
  expect(discovery.address === client.address, `discovery names the address ${discovery.address}`);
  const generation = discovery.generations.find((entry) => entry.generation === GENERATION);
  expect(generation, `the host does not serve generation ${GENERATION}`);
  expect(sharesOrigin(client.address, generation.url), "the generation's url is of another origin");
  expect(new Set(discovery.features).size === discovery.features.length, "a feature is listed twice");
  expect(discovery.features.includes("archives") === discovery.versionTypes.includes("archive"), "`archives` and the version type `archive` come together");
  expect(!discovery.versionTypes.includes("source") || discovery.features.includes("archives"), "the version type `source` is advertised without `archives`");
  expect(!discovery.features.includes("stages.move") || discovery.features.includes("targets.drain"), "`stages.move` is advertised without `targets.drain`, which lists what a moved stage leaves forwarded");
  client.discovery = discovery;
}

/** A project, stage, app and environment to work in: made where the host makes them, else found. */
async function prepare(context: CheckContext): Promise<void> {
  const { client, options, unique } = context;
  const scratch = client.serves("projects.create") && client.serves("stages.create") && client.serves("apps.create") && options.project === undefined;
  let project: Project;
  let app: App;
  if (scratch) {
    project = await client.ok("createProject", { body: { name: unique, ...(await projectPlacementChoice(client)) }, key: context.key() });
    const placement = async (): Promise<unknown> => {
      const [option] = await client.all("listPlacements", { parameters: { project: project.id } });
      if (!option) throw new Skipped("the host has no placement");
      const { kind, targetId, subscriptionId } = option.placement;
      return kind === "target" ? { kind, targetId } : { kind, subscriptionId };
    };
    let stages: Stage[] = (await client.ok("listStages", { parameters: { project: project.id } })).items;
    const source = options.version?.type === "oci" && options.version.ref !== undefined ? { type: "oci", ref: options.version.ref } : { type: "workspace", path: "apps/conformance", name: options.application ?? "Hello" };
    if (stages.length === 0) await client.ok("createStage", { parameters: { project: project.id }, body: { name: "First", placement: await placement() }, key: context.key() });
    await client.ok("createStage", { parameters: { project: project.id }, body: { name: "Second", placement: await placement() }, key: context.key() });
    app = await client.ok("createApp", { parameters: { project: project.id }, body: { name: "Conformance", slug: "conformance", source }, key: context.key() });
    stages = (await client.ok("listStages", { parameters: { project: project.id } })).items;
    context.workspace = { project, app, stage: stages[0]!, environment: await environmentIn(client, project, stages[0]!, app), second: { stage: stages[1]!, environment: await environmentIn(client, project, stages[1]!, app) }, scratch };
    return;
  }
  const projects: Project[] = await client.all("listProjects");
  const named = <Item extends { id: string; slug: string }>(items: readonly Item[], name: string | undefined): Item | undefined => (name === undefined ? items[0] : items.find((item) => item.id === name || item.slug === name));
  const found = named(projects, options.project);
  if (!found) throw new Skipped("the host has no project to work in");
  const apps: App[] = await client.all("listApps", { parameters: { project: found.id } });
  const foundApp = named(apps, options.app);
  const { items: stages } = (await client.ok("listStages", { parameters: { project: found.id } })) as { items: Stage[] };
  const stage = stages.find(({ isDefault }) => isDefault) ?? stages[0];
  if (!foundApp || !stage) throw new Skipped(`the project ${found.slug} has no ${foundApp ? "stage" : "app"} to work in`);
  const other = stages.find(({ id }) => id !== stage.id);
  const environment = await environmentIn(client, found, stage, foundApp);
  const otherEnvironment = other && (await client.ok("lookup", { query: { project: found.id, stage: other.id, app: foundApp.id } })).environment;
  context.workspace = { project: found, app: foundApp, stage, environment, second: otherEnvironment ? { stage: other, environment: otherEnvironment } : null, scratch };
}

async function upload(context: CheckContext): Promise<void> {
  const { options, client } = context;
  if (options.version?.type !== "archive") return;
  await client.ok("putArchive", { parameters: { project: context.need().project.id, digest: options.version.digest }, bytes: options.archive });
}

async function environmentIn(client: ConformanceClient, project: Project, stage: Stage, app: App): Promise<Environment> {
  const { environment } = await client.ok("lookup", { query: { project: project.id, stage: stage.id, app: app.id } });
  if (environment) return environment;
  if (!client.serves("apps.create")) throw new Skipped(`${app.slug} is not in ${stage.slug}`);
  return client.ok("createEnvironment", { parameters: { app: app.id }, body: { stageId: stage.id }, key: crypto.randomUUID() });
}

async function remove(context: CheckContext): Promise<void> {
  const { client } = context;
  const { app, project } = context.need();


  await client.ok("deleteApp", { parameters: { app: app.id }, query: client.serves("purge") ? { purge: true } : {} });
  const until = Date.now() + 120_000;
  for (;;) {
    const called = await client.call("deleteProject", { parameters: { project: project.id } });
    if (called.status === 204) break;
    expect(called.problem?.code === "environment_exists" && Date.now() < until, `deleteProject answered ${called.status} ${called.problem?.code ?? ""}`);
    await new Promise((resolve) => setTimeout(resolve, context.options.pollMs ?? 1000));
  }
  await client.refused("getProject", "not_found", { parameters: { project: project.id } });
}

/** What holds for every request alike, told by the table alone. */
async function guards(context: CheckContext): Promise<void> {
  const { client } = context;
  const parametersOf = (definition: RequestDefinition): Record<string, string> => Object.fromEntries([...definition.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name!, name === "need" ? "site" : name === "digest" ? `sha256:${"0".repeat(64)}` : NO_ID]));
  for (const definition of REQUESTS) {
    if (definition.id === "discover") continue;
    const id = definition.id as RequestId;
    const { feature } = definition;
    const parameters = parametersOf(definition);
    const query = id === "lookup" ? { project: NO_ID } : {};
    if (feature !== null && !client.serves(feature)) {
      if (definition.method === "HEAD") continue;
      await context.check(`${id}.unadvertised`, feature, async () => {
        const refused = await client.refused(id, "feature_unsupported", { parameters, query });
        expect(refused.feature === feature, `the refusal names the feature ${String(refused.feature)}`);
      });
      continue;
    }
    await context.check(`${id}.unauthorized`, feature, async () => {
      for (const token of [null, "tdt_bm90IGEgdG9rZW4"]) {
        const called = await client.call(id, { parameters, query, token });
        expect(called.status === 401 && (definition.method === "HEAD" || called.problem?.code === "unauthorized"), `${id} answered ${called.status} ${token === null ? "without a credential" : "to a token that is none"}`);
        expect(called.headers.get("www-authenticate"), "a 401 carries WWW-Authenticate");
      }
    });
    if (typeof definition.request === "string") {
      await context.check(`${id}.closed`, feature, async () => {
        const { errors } = await client.refused(id, "validation_failed", { parameters, query, body: { memberNobodyDeclared: true }, key: context.key(), ...(definition.ifMatch ? { ifMatch: 1 } : {}) });
        expect(Array.isArray(errors) && errors.length > 0, "validation_failed names no member");
      });
    }
    if (definition.query.includes("limit")) {
      await context.check(`${id}.limit`, feature, async () => {
        for (const limit of [0, 101]) await client.refused(id, "validation_failed", { parameters, query: { limit } });
      });
    }
    if (parameters.environment !== undefined || parameters.deployment !== undefined || parameters.project !== undefined) {
      if (definition.method !== "GET") continue;
      await context.check(`${id}.not_found`, feature, async () => {
        await client.refused(id, "not_found", { parameters, query });
      });
    }
  }
  for (const feature of client.discovery.features) {
    if (Object.hasOwn(FEATURES, feature)) continue;
    await context.check(`${feature}.unknown`, feature, async () => {
      throw new Skipped("a feature this generation does not define");
    });
  }
}
