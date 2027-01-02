import { normalizeAddress, type App, type Environment, type Project, type Stage } from "@telorun/deploy-protocol";
import * as path from "node:path";
import { ControlPlane } from "./control-plane-client.js";
import { connectControlPlane, environmentAddresses, type DeployAccess } from "./control-plane-connection.js";
import { DeployError, notFound } from "./deploy-error.js";
import { applicationManifest, findDeploySettings, resolveDeployTarget, surroundingApplication, workspacePath, type FoundDeploySettings } from "./deploy-settings.js";
import { isSlug } from "./deploy-slug.js";

/** The options every `telo deploy` command takes. */
export interface DeployGlobals {
  readonly project?: string;
  readonly controlPlane?: string;
  /** `-s`: the stage, where the command acts on an app in one. */
  readonly stage?: string;
}

/** Where a command's requests go before anything is asked of the host. */
export interface DeployDestination {
  readonly address: string;
  /** An id or a slug; null when nothing named one. */
  readonly project: string | null;
  /** The marker maps the stage to a control plane of its own and names no project there: a deploy asks a person, nothing else may guess. */
  readonly projectRequired: boolean;
  /** What said where: shown when a refusal needs it. */
  readonly from: string;
  /** The marker or link the destination was read from. */
  readonly settings?: FoundDeploySettings;
}

/** One app in one stage, as the host's `lookup` resolved it. */
export interface Located {
  readonly controlPlane: ControlPlane;
  readonly project: Project;
  readonly stage: Stage;
  readonly app: App;
  readonly environment: Environment;
}

/** What names an app on the command line: a name or id, a path, or a published application. */
export function operandKind(operand: string): "path" | "oci" | "name" {
  if (operand.startsWith("oci://")) return "oci";
  if (operand === "." || operand === ".." || operand.includes("/") || operand.includes(path.sep)) return "path";
  return "name";
}

/**
 * The control plane, project, stage and app one command acts on: from its options, the directory's
 * marker or link, and the sign-ins this machine holds, decided once per command.
 */
export class DeploySession {
  private connected = new Map<string, Promise<ControlPlane>>();

  constructor(
    readonly globals: DeployGlobals,
    readonly access: DeployAccess,
    readonly cwd: string = process.cwd(),
    readonly signal?: AbortSignal,
  ) {}

  /** Where the command's requests go, for `stage` (the command's own when left out). */
  async destination(stage: string | undefined = this.globals.stage): Promise<DeployDestination> {
    const settings = findDeploySettings(this.cwd);
    const flagProject = this.globals.project ?? null;
    if (this.globals.controlPlane !== undefined) {
      const address = normalizeAddress(this.globals.controlPlane);
      const target = settings ? resolveDeployTarget(settings.deploy, stage) : null;
      const project = flagProject ?? (target && target.controlPlane === address ? target.project : null);
      return { address, project, projectRequired: false, from: "--control-plane", ...(settings ? { settings } : {}) };
    }
    if (settings) {
      const target = resolveDeployTarget(settings.deploy, stage)!;
      const where = path.relative(this.cwd, settings.file) || settings.file;
      return {
        address: target.controlPlane,
        project: flagProject ?? target.project,
        projectRequired: flagProject === null && target.project === null && target.stageMapped,
        from: where,
        settings,
      };
    }
    const addresses = await this.signedInAddresses();
    if (addresses.length === 1) return { address: addresses[0]!, project: flagProject, projectRequired: false, from: "the only sign-in" };
    throw new DeployError(
      "ERR_DEPLOY_NOT_CONFIGURED",
      addresses.length === 0
        ? "No control plane is configured here: no telo-workspace.yaml with a deploy block, no .telo/deploy.json, no --control-plane, and no sign-in. Run `telo auth login <sign-in code or address>`."
        : `This machine is signed in to ${addresses.length} control planes (${addresses.join(", ")}); name one with --control-plane, or link this directory with \`telo deploy projects link\`.`,
      { controlPlanes: addresses },
    );
  }

  /** The addresses a credential here reaches without a marker: `TELO_DEPLOY_TOKEN`'s, then the kept sign-ins. */
  async signedInAddresses(): Promise<string[]> {
    const found = new Set(environmentAddresses(this.access.env));
    if (this.access.credentials) {
      const document = await this.access.credentials.read();
      for (const address of Object.keys(document.controlPlanes)) found.add(address);
      for (const grant of Object.values(document.grants)) for (const address of Object.keys(grant.resources)) found.add(address);
    }
    return [...found].sort();
  }

  /** The control plane at `address`, connected once per command. */
  controlPlane(address: string): Promise<ControlPlane> {
    let found = this.connected.get(address);
    if (!found) {
      found = connectControlPlane(address, this.access, this.signal);
      this.connected.set(address, found);
    }
    return found;
  }

  /**
   * The project the destination names, or the only one the credential sees. `undefined` when it names
   * a slug no project has and `allowUnknownSlug` (a deploy creates it); every other case without one
   * is refused.
   */
  async project(destination: DeployDestination, options: { allowUnknownSlug?: boolean } = {}): Promise<Project | undefined> {
    const controlPlane = await this.controlPlane(destination.address);
    if (destination.project !== null) {
      const named = destination.project;
      const found = (await this.projects(controlPlane)).find((project) => project.id === named || project.slug === named);
      if (found) return found;
      if (options.allowUnknownSlug && isSlug(named)) return undefined;
      return missing("project", named, controlPlane.address);
    }
    if (destination.projectRequired) {
      throw new DeployError(
        "ERR_DEPLOY_PROJECT_REQUIRED",
        `${destination.from} sends this stage to ${destination.address} and names no project there. Name it with --project, or deploy once at a terminal to be asked.`,
        { controlPlane: destination.address },
      );
    }
    const projects = await this.projects(controlPlane);
    if (projects.length === 1) return projects[0];
    throw new DeployError(
      "ERR_DEPLOY_PROJECT_REQUIRED",
      projects.length === 0
        ? `The credential for ${destination.address} sees no project. Deploy an application to create one.`
        : `The credential for ${destination.address} sees ${projects.length} projects: ${projects.map((project) => `${project.slug} (${project.id})`).join(", ")}. Name one with --project.`,
      { controlPlane: destination.address, projects: projects.map(({ id, slug, name }) => ({ id, slug, name })) },
    );
  }

  async projects(controlPlane: ControlPlane): Promise<Project[]> {
    return allPages((cursor) => controlPlane.call("listProjects", { query: { cursor, limit: 100 }, signal: this.signal }).then(({ body }) => body));
  }

  async apps(controlPlane: ControlPlane, project: Project): Promise<App[]> {
    return allPages((cursor) => controlPlane.call("listApps", { path: { project: project.id }, query: { cursor, limit: 100 }, signal: this.signal }).then(({ body }) => body));
  }

  async stages(controlPlane: ControlPlane, project: Project): Promise<Stage[]> {
    return (await controlPlane.call("listStages", { path: { project: project.id }, signal: this.signal })).body.items.slice();
  }

  /**
   * The app an operand names in the project — a name or id as written, a path by the source the host
   * recorded, a published application by its repository — or, with none, the Application around the
   * working directory, else the project's only app.
   */
  async appOf(controlPlane: ControlPlane, project: Project, operand: string | undefined): Promise<App> {
    if (operand === undefined) {
      const around = surroundingApplication(this.cwd);
      if (around) return this.appOfManifest(controlPlane, project, around.manifest, around.name, path.relative(this.cwd, path.dirname(around.manifest)) || ".");
      const apps = await this.apps(controlPlane, project);
      if (apps.length === 1) return apps[0]!;
      throw new DeployError(
        "ERR_DEPLOY_APP_REQUIRED",
        apps.length === 0
          ? `Project ${project.slug} has no app yet, and ${this.cwd} is in no Application. Deploy one with \`telo deploy <path>\`.`
          : `Project ${project.slug} has ${apps.length} apps (${apps.map((app) => app.slug).join(", ")}), and ${this.cwd} is in no Application. Name the app.`,
        { project: project.id, apps: apps.map(({ id, slug }) => ({ id, slug })) },
      );
    }
    const kind = operandKind(operand);
    if (kind === "name") {
      const apps = await this.apps(controlPlane, project);
      return apps.find((app) => app.id === operand || app.slug === operand) ?? missing("app", operand, controlPlane.address, project);
    }
    if (kind === "oci") {
      const repository = ociRepository(operand);
      const apps = await this.apps(controlPlane, project);
      return apps.find((app) => app.source.type === "oci" && app.source.ref === repository) ?? missing("app", operand, controlPlane.address, project);
    }
    const found = applicationManifest(path.resolve(this.cwd, operand));
    if ("problem" in found) throw new DeployError("ERR_DEPLOY_APP_REQUIRED", `${found.problem}; name an app, or the directory of an Application.`);
    return this.appOfManifest(controlPlane, project, found.manifest, found.name, operand);
  }

  private async appOfManifest(controlPlane: ControlPlane, project: Project, manifest: string, name: string, shown: string): Promise<App> {
    const where = workspacePath(manifest);
    const apps = await this.apps(controlPlane, project);
    const byPath = where === null ? undefined : apps.find((app) => app.source.type === "workspace" && app.source.path === where);
    const byName = apps.filter((app) => app.source.type === "workspace" && app.source.name === name);
    return byPath ?? (byName.length === 1 ? byName[0]! : missing("app", shown, controlPlane.address, project));
  }

  /**
   * A `telo deploy` command printed for a person to run next, acting on `stage`: `-s <stage>` is named
   * exactly when the command would not reach that stage without it — a stage that is not the project's
   * default, or one the marker sends to another control plane or project.
   */
  nextCommand(words: string, stage: Pick<Stage, "slug" | "isDefault">): string {
    const deploy = findDeploySettings(this.cwd)?.deploy;
    const own = resolveDeployTarget(deploy, stage.slug);
    const home = resolveDeployTarget(deploy, undefined);
    const elsewhere = own !== null && home !== null && (own.controlPlane !== home.controlPlane || own.project !== home.project);
    return stage.isDefault && !elsewhere ? `telo deploy ${words}` : `telo deploy ${words} -s ${stage.slug}`;
  }

  /** The control plane and project of a command acting on no app. */
  async locateProject(): Promise<{ controlPlane: ControlPlane; project: Project }> {
    const destination = await this.destination(undefined);
    const controlPlane = await this.controlPlane(destination.address);
    return { controlPlane, project: (await this.project(destination))! };
  }

  /** The stage a slug or id names in the project. */
  async stageOf(controlPlane: ControlPlane, project: Project, name: string): Promise<Stage> {
    return (await this.stagesNamed(controlPlane, project, [name]))[0]!;
  }

  /** The stages the names mean, each a slug or id, in their order: the project's stages are listed once. */
  async stagesNamed(controlPlane: ControlPlane, project: Project, names: readonly string[]): Promise<Stage[]> {
    if (names.length === 0) return [];
    const stages = await this.stages(controlPlane, project);
    return names.map((name) => stages.find((stage) => stage.id === name || stage.slug === name) ?? missing("stage", name, controlPlane.address, project));
  }

  /** One app in one stage: `lookup`, the stage the command's `-s` names or the project's default. */
  async locate(operand: string | undefined, stage: string | undefined = this.globals.stage): Promise<Located> {
    const destination = await this.destination(stage);
    const controlPlane = await this.controlPlane(destination.address);
    const project = (await this.project(destination))!;
    const app = await this.appOf(controlPlane, project, operand);
    return this.locateApp(controlPlane, project, app, stage);
  }

  async locateApp(controlPlane: ControlPlane, project: Project, app: App, stage: string | undefined): Promise<Located> {
    const { body } = await controlPlane.call("lookup", { query: { project: project.id, app: app.id, stage }, signal: this.signal });
    if (!body.stage) {
      if (stage !== undefined) return missing("stage", stage, controlPlane.address, project);
      throw new DeployError("ERR_DEPLOY_NOT_CONFIGURED", `Project ${project.slug} has no stage yet. Deploy an application to create one.`, { project: project.id });
    }
    if (!body.environment) {
      throw notFound(controlPlane.address, `${app.slug} is not in stage ${body.stage.slug}. Deploy it there with \`${this.nextCommand("<path>", body.stage)}\`, or promote it.`);
    }
    return { controlPlane, project, stage: body.stage, app, environment: body.environment };
  }
}

/** Every item of a collection, page after page. */
export async function allPages<Item>(page: (cursor: string | undefined) => Promise<{ items: readonly Item[]; nextCursor: string | null }>): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | undefined;
  for (;;) {
    const answer = await page(cursor);
    items.push(...answer.items);
    if (answer.nextCursor === null) return items;
    cursor = answer.nextCursor;
  }
}

/** `oci://host/repo@version#pin` as the repository an app's source records: `host/repo`. */
export function ociRepository(reference: string): string {
  const rest = reference.slice("oci://".length).split("#")[0]!.split("@")[0]!;
  const slash = rest.lastIndexOf("/");
  const colon = rest.indexOf(":", slash + 1);
  return colon === -1 ? rest : rest.slice(0, colon);
}

/** A thing the command names that the host does not hold, as the host itself would say it. */
function missing(what: "project" | "app" | "stage", name: string, address: string, project?: Project): never {
  throw notFound(address, `There is no ${what} '${name}'${project ? ` in project ${project.slug}` : ""} that this credential may see.`);
}
