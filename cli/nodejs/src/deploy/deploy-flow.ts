import { checkOverridePaths, editDeployMarker, isExactTeloVersion, type ApplicationProbe, type DeployMarkerEdit, type TeloSettings } from "@telorun/analyzer";
import {
  isId,
  type App,
  type AppSourceChoice,
  type CreateApp,
  type Deployment,
  type Environment,
  type PlacementChoice,
  type Project,
  type ProvenanceChoice,
  type Stage,
  type VersionChoice,
} from "@telorun/deploy-protocol";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { output } from "../output.js";
import { WORKSPACE_FILENAME } from "../workspace-marker.js";
import { buildWithRelease, thisTelo, type BuildWithReleaseOptions, type ReleaseBuild, type RunningTelo } from "./build-with-release.js";
import type { ControlPlane } from "./control-plane-client.js";
import { releaseMirrorOf } from "./control-plane-release-mirror.js";
import { ControlPlaneRefusal, DeployCanceled, DeployError, notFound, type DeployErrorCode } from "./deploy-error.js";
import { requiredInputs, supplyMissingInputs } from "./deploy-inputs.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { BuildRefused, buildDiagnosticLine, followDeployment, printOutcome, printScope, sourceLine, succeeded } from "./deploy-report.js";
import { ociRepository, type DeployDestination, type DeploySession } from "./deploy-session.js";
import { applicationManifest, DeploySettingsError, workspacePath, workspaceTelo } from "./deploy-settings.js";
import { chooseTelo, entryRequiresTelo, markerTelo, type TeloChoice } from "./deploy-telo.js";
import { git, GitError } from "./git.js";
import { judgeSources, type SourceReason } from "./source-commit.js";

export interface DeployFlowOptions {
  /** A path, or `oci://<host>/<repository>@<version>[#<pin>]`. */
  readonly target: string;
  readonly stage?: string;
  readonly telo?: string;
  /** `--target`: where what is created runs, a target's id or name. */
  readonly placement?: string;
  /** `--name`: the app's slug at the control plane. */
  readonly name?: string;
  readonly create: boolean;
  readonly allowDirty: boolean;
  readonly acceptSource: boolean;
  readonly wait: boolean;
}

export interface DeployFlowDependencies {
  readonly session: DeploySession;
  /** Null where nobody is at a terminal. */
  readonly prompts: DeployPrompts | null;
  /** The telo running; this process unless a test supplies another. */
  readonly running?: RunningTelo;
  readonly build?: (options: BuildWithReleaseOptions) => Promise<ReleaseBuild>;
  readonly obtain?: BuildWithReleaseOptions["obtain"];
  readonly signal?: AbortSignal;
}

/** What is deployed, read from the command line. */
type Source =
  | { readonly kind: "path"; readonly manifest: string; readonly name: string; readonly path: string | null }
  | { readonly kind: "oci"; readonly reference: string; readonly repository: string; readonly version: string; readonly integrity: string | undefined };

type Workspace = ReturnType<typeof workspaceTelo>;

/** What one deploy found missing at the host and creates, in this order, behind one confirmation. */
interface Creation {
  project?: { readonly name: string; readonly slug: string; readonly stage: string | undefined };
  stage?: string;
  app?: CreateApp;
  environment?: true;
}

/** The marker lines a first deploy writes. */
export interface MarkerWrite {
  readonly file: string;
  readonly text: string;
  edit: { -readonly [Key in keyof DeployMarkerEdit]: DeployMarkerEdit[Key] };
}

/** `telo deploy <path | oci://…>`. */
export async function deployApplication(options: DeployFlowOptions, deps: DeployFlowDependencies): Promise<void> {
  const out = output();
  const { session, prompts, signal } = deps;
  const running = deps.running ?? thisTelo();
  const read = readSource(options.target, session.cwd);
  const workspace = workspaceTelo(read.kind === "path" ? path.dirname(read.manifest) : session.cwd);
  if (workspace) refuseOverridePaths(workspace.root, workspace.marker, workspace.telo);

  const destination = await session.destination(options.stage);
  const controlPlane = await session.controlPlane(destination.address);
  let project = await session.project(destination, { allowNone: true });
  const marker = await plannedMarker(destination, options.stage, workspace, read, session.cwd);
  // A first deploy records the app's path in the workspace its marker lines make.
  const source: Source =
    read.kind === "path" && read.path === null && marker ? { ...read, path: markerRelativePath(marker.file, read.manifest) } : read;

  const displayName = source.kind === "path" ? source.name : source.repository.split("/").pop()!;
  const appSource: AppSourceChoice =
    source.kind === "path" ? { type: "workspace", name: source.name, ...(source.path !== null ? { path: source.path } : {}) } : { type: "oci", ref: source.repository };
  const appRequest: CreateApp = {
    name: displayName.slice(0, 100),
    slug: options.name ?? slugOf(displayName),
    source: appSource,
    ...(source.kind === "path" && workspace && project ? { missingPaths: await missingPaths(session, controlPlane, project, workspace.root) } : {}),
  };

  const creation: Creation = {};
  let stage: Stage | undefined;
  let app: App | undefined;
  let environment: Environment | undefined;
  if (project) {
    app = await findApp(session, controlPlane, project, source, options.name);
    const { body } = await controlPlane.call("lookup", { query: { project: project.id, stage: options.stage, app: app?.id }, ...(signal ? { signal } : {}) });
    stage = body.stage ?? undefined;
    environment = body.environment ?? undefined;
    if (!stage) creation.stage = options.stage ?? "production";
    if (!app) creation.app = appRequest;
    if (!environment) creation.environment = true;
  } else {
    const named = path.basename(workspace?.root ?? (source.kind === "path" ? path.dirname(source.manifest) : session.cwd));
    creation.project = { name: named.slice(0, 100), slug: slugOf(named), stage: options.stage };
    creation.app = appRequest;
    creation.environment = true;
  }

  const created: string[] = [];
  if (Object.keys(creation).length > 0) {
    await confirmCreation(creation, destination, marker, session.cwd, options, prompts);
    const placement = await placementOf(controlPlane, options.placement, signal);
    if (!project) {
      project = await createProject(controlPlane, creation.project!, placement, signal);
      created.push(`project ${project.slug}`);
    }
    if (creation.stage) {
      stage = await createStage(controlPlane, project, creation.stage, placement, signal);
      created.push(`stage ${stage.slug}`);
    }
    if (!app) {
      app = await createApp(controlPlane, project, appRequest, options, prompts, signal);
      created.push(`app ${app.slug}`);
    }
    const { body } = await controlPlane.call("lookup", { query: { project: project.id, stage: stage?.id ?? options.stage, app: app.id }, ...(signal ? { signal } : {}) });
    stage = body.stage ?? undefined;
    if (!stage) throw new DeployError("ERR_DEPLOY_NOT_CONFIGURED", `Project ${project.slug} has no stage after it was created; ${controlPlane.address} found no placement for one. Pass --target.`, { project: project.id });
    environment = body.environment ?? undefined;
    if (!environment) {
      controlPlane.requireFeatures("createEnvironment");
      environment = (await controlPlane.call("createEnvironment", { path: { app: app.id }, body: { stageId: stage.id }, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
      created.push(`${app.slug} in ${stage.slug}`);
    }
  }
  if (marker && marker.edit.deploy) marker.edit.deploy = { ...marker.edit.deploy, project: project!.id };

  const telo = await chooseTelo({
    flag: options.telo,
    marker: workspace ? markerTelo(workspace.telo, source.kind === "path" ? source.path : source.reference) : undefined,
    controlPlane,
    environment,
    app,
    running,
    requires: source.kind === "path" ? entryRequiresTelo(source.manifest) : undefined,
    ...(signal ? { signal } : {}),
  });
  // The smallest marker states the telo too, so the next deploy of this commit runs the same one.
  if (marker && workspace?.telo === undefined && options.telo === undefined) stateTeloInMarker(marker, telo.version);
  printScope(app!, stage!, `telo ${telo.version} (${telo.source})`);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-"));
  try {
    let version: VersionChoice;
    let provenance: ProvenanceChoice | undefined;
    let archive: { file: string; digest: string; bytes: number } | undefined;
    if (source.kind === "oci") {
      version = { type: "oci", version: source.version, ref: source.repository, ...(source.integrity !== undefined ? { integrity: source.integrity } : {}) };
    } else {
      if (!controlPlane.host.discovery.versionTypes.includes("archive")) controlPlane.requireFeatures("putArchive");
      const document = await build(source.manifest, telo, scratch, controlPlane, running, deps);
      const commit = await judgeSources({ sources: document.sources, application: path.dirname(source.manifest) });
      if (commit.total > 0) refuseUncommitted(commit, options.allowDirty);
      provenance = {
        ...(commit.repository !== undefined ? { repository: commit.repository } : {}),
        ...(commit.commit !== undefined ? { commit: commit.commit, gitIgnoredFiles: commit.gitIgnoredFiles } : {}),
        ...(source.path !== null ? { path: source.path } : {}),
        ...(commit.total > 0 ? { dirty: true } : {}),
      };
      archive = { file: document.archive!.file, digest: document.archive!.digest, bytes: document.archive!.bytes };
      out.errLine(`  ${commit.commit === undefined ? `no git: ${archive.digest}` : sourceLine({ repository: null, commit: commit.commit, path: null, dirty: commit.total > 0, gitIgnoredFiles: commit.gitIgnoredFiles })}`);
      await supplyMissingInputs({ controlPlane, environment: environment!, app: app!, stage: stage!, session }, requiredInputs(document), prompts, signal);
      await warnSameCommitOtherContent(controlPlane, environment!, provenance, telo.version, archive.digest, signal);
      await upload(controlPlane, project!, archive, signal);
      version = { type: "archive", digest: archive.digest };
    }

    if (marker?.edit.deploy) {
      fs.writeFileSync(marker.file, editDeployMarker(marker.text, marker.edit));
      out.errLine(`  wrote ${path.relative(session.cwd, marker.file) || marker.file}`);
    }

    const deployment = await createDeployment(controlPlane, project!, app!, appSource, environment!, version, telo, provenance, archive, prompts, signal);
    out.errLine(`  ${deployment.id}  ${deployment.status}`);
    const finished = options.wait ? await followDeployment(controlPlane, deployment, signal) : deployment;
    if (options.wait) printOutcome(finished);
    out.emit({
      ok: !options.wait || succeeded(finished),
      controlPlane: controlPlane.address,
      project: { id: project!.id, slug: project!.slug },
      stage: { id: stage!.id, slug: stage!.slug },
      app: { id: app!.id, slug: app!.slug },
      created,
      telo,
      deployment: { id: finished.id, status: finished.status, version: finished.version, provenance: finished.provenance, error: finished.error },
    });
    if (options.wait && !succeeded(finished)) process.exitCode = 1;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** A reference's pin, `sha256-<base64url>` as Telo writes it, as the deploy protocol carries it: `sha256-<64 hex>`. */
function wireIntegrity(pin: string, target: string): string {
  // Read as Telo reads a pin: padded and standard base64 spellings fold to unpadded base64url.
  const written = pin.startsWith("sha256-") ? pin.slice("sha256-".length).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_") : "";
  const digest = Buffer.from(written, "base64url");
  if (digest.length !== 32 || digest.toString("base64url") !== written) {
    throw new DeployError("ERR_DEPLOY_APP_REQUIRED", `${target} carries the pin '${pin}', which is no sha256-<base64url> of 32 bytes; write the one \`telo upgrade\` writes.`);
  }
  return `sha256-${digest.toString("hex")}`;
}

/** A path is anything holding `/` and `.` or `..`; `oci://` is a published application. */
function readSource(target: string, cwd: string): Source {
  if (target.startsWith("oci://")) {
    const [reference, pin] = target.split("#", 2) as [string, string | undefined];
    const at = reference.lastIndexOf("@");
    if (at === -1 || at === reference.length - 1) {
      throw new DeployError("ERR_DEPLOY_APP_REQUIRED", `${target} names no version: write oci://<host>/<repository>@<version or digest>[#<pin>].`);
    }
    return { kind: "oci", reference: target, repository: ociRepository(target), version: reference.slice(at + 1), integrity: pin === undefined ? undefined : wireIntegrity(pin, target) };
  }
  const found = applicationManifest(path.resolve(cwd, target));
  if ("problem" in found) throw new DeployError("ERR_DEPLOY_APP_REQUIRED", `${found.problem}; name the directory of an Application, or its manifest.`);
  return { kind: "path", manifest: found.manifest, name: found.name, path: workspacePath(found.manifest) };
}

/** An override of `telo:` naming no Application refuses every deploy of the workspace. */
function refuseOverridePaths(root: string, marker: string, telo: TeloSettings | undefined): void {
  const probe = (relative: string): ApplicationProbe => {
    const target = path.join(root, ...relative.split("/"));
    if (!fs.existsSync(target)) return "missing";
    return "problem" in applicationManifest(target) ? (fs.existsSync(path.join(target, "telo.yaml")) || fs.statSync(target).isFile() ? "other" : "missing") : "application";
  };
  const problems = checkOverridePaths(telo, probe, path.basename(marker));
  if (problems.length > 0) throw new DeploySettingsError(marker, problems.map((problem) => problem.message));
}

/** A slug from a name: `OrderService` is `order-service`. */
export function slugOf(name: string): string {
  const slug = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  return slug === "" ? "app" : slug;
}

/** The project's app this deploy is of: by `--name`, the source path the host recorded, its name, or its repository. */
async function findApp(session: DeploySession, controlPlane: ControlPlane, project: Project, source: Source, name: string | undefined): Promise<App | undefined> {
  const apps = await session.apps(controlPlane, project);
  if (name !== undefined) return apps.find((app) => app.slug === name || app.id === name);
  if (source.kind === "oci") return apps.find((app) => app.source.type === "oci" && app.source.ref === source.repository);
  const byPath = source.path === null ? undefined : apps.find((app) => app.source.type === "workspace" && app.source.path === source.path);
  if (byPath) return byPath;
  const byName = apps.filter((app) => app.source.type === "workspace" && app.source.name === source.name);
  return byName.length === 1 ? byName[0] : undefined;
}

/** The recorded source paths this checkout does not have, which a client with a checkout always sends. */
async function missingPaths(session: DeploySession, controlPlane: ControlPlane, project: Project, root: string): Promise<string[]> {
  return (await session.apps(controlPlane, project))
    .flatMap((app) => (app.source.type === "workspace" && app.source.path !== null ? [app.source.path] : []))
    .filter((recorded) => !fs.existsSync(path.join(root, ...recorded.split("/"), "telo.yaml")));
}

/**
 * The marker lines a first deploy writes: the control plane and the project where nothing names
 * them — into the workspace's marker, or a new one at the repository's root — and a stage's project
 * where the marker sends the stage to a control plane of its own and names none there. A link
 * outside a workspace is never written, and neither is what a flag named.
 */
async function plannedMarker(destination: DeployDestination, stage: string | undefined, workspace: Workspace, source: Source, cwd: string): Promise<MarkerWrite | undefined> {
  let file: string;
  let edit: DeployMarkerEdit;
  if (destination.settings?.kind === "link" || destination.from === "--control-plane") return undefined;
  if (destination.settings?.kind === "marker") {
    if (destination.project !== null) return undefined;
    file = destination.settings.file;
    edit = { deploy: destination.projectRequired && stage !== undefined ? { stage } : {} };
  } else {
    file = workspace?.marker ?? path.join((await repositoryRoot(source.kind === "path" ? path.dirname(source.manifest) : cwd)) ?? (source.kind === "path" ? path.dirname(source.manifest) : cwd), WORKSPACE_FILENAME);
    edit = { deploy: { controlPlane: destination.address } };
  }
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  try {
    // Refused now, before anything is created, rather than after.
    editDeployMarker(text, { ...edit, deploy: { ...edit.deploy, project: "prj_00000000" } });
  } catch (error) {
    throw new DeploySettingsError(file, [`${(error as Error).message} Write deploy.controlPlane and deploy.project yourself, or pass --create with --project.`]);
  }
  return { file, text, edit };
}

/**
 * The directory of `manifest` relative to the marker `file`'s, as a workspace path. Both are read as
 * the filesystem spells them: git names the repository's root that way, while the manifest keeps the
 * spelling it was given — a link, or a Windows 8.3 short name.
 */
export function markerRelativePath(file: string, manifest: string): string {
  const relative = path.relative(fs.realpathSync.native(path.dirname(file)), fs.realpathSync.native(path.dirname(manifest)));
  return relative.split(path.sep).join("/") || ".";
}

/** Writes `version` into the planned marker unless it already states one or is no exact release (`X+unreleased`). */
export function stateTeloInMarker(marker: MarkerWrite, version: string): void {
  if (!existingMarkerHasTelo(marker) && isExactTeloVersion(version)) marker.edit.telo = version;
}

function existingMarkerHasTelo(marker: MarkerWrite): boolean {
  return /^telo\s*:/m.test(marker.text);
}

async function repositoryRoot(directory: string): Promise<string | undefined> {
  try {
    return (await git(directory, ["rev-parse", "--show-toplevel"])).trim() || undefined;
  } catch (error) {
    // Outside a repository there is no root but the directory itself.
    if (error instanceof GitError) return undefined;
    throw error;
  }
}

/** One confirmation for everything a deploy creates; CI passes `--create`. */
async function confirmCreation(creation: Creation, destination: DeployDestination, marker: MarkerWrite | undefined, cwd: string, options: DeployFlowOptions, prompts: DeployPrompts | null): Promise<void> {
  const parts = [
    ...(creation.project ? [`project '${creation.project.name}' with stage '${creation.project.stage ?? "production"}'`] : []),
    ...(creation.stage ? [`stage '${creation.stage}'`] : []),
    ...(creation.app ? [`app '${creation.app.slug}'`] : []),
    ...(!creation.app && creation.environment ? ["the app in that stage"] : []),
  ];
  const writes = marker?.edit.deploy ? ` and write deploy: into ${path.relative(cwd, marker.file) || marker.file}` : "";
  const question = `Create at ${destination.address}: ${parts.join(", ")}${writes}?`;
  if (options.create) return;
  if (!prompts) {
    const code: DeployErrorCode = creation.project ? "ERR_DEPLOY_PROJECT_REQUIRED" : creation.app || creation.environment ? "ERR_DEPLOY_APP_REQUIRED" : "ERR_DEPLOY_NOT_CONFIGURED";
    throw new DeployError(code, `Nothing was created: ${parts.join(", ")} would be created at ${destination.address}${writes}. Pass --create, or deploy at a terminal to be asked.`, { create: parts });
  }
  if (!(await prompts.confirm(question, creation.project !== undefined))) throw new DeployCanceled("Nothing was created or deployed.");
}

/** The placement a target names, by id or name. */
export async function placementOf(controlPlane: ControlPlane, placement: string | undefined, signal: AbortSignal | undefined): Promise<PlacementChoice | undefined> {
  if (placement === undefined) return undefined;
  if (isId(placement)) return { kind: "target", targetId: placement };
  controlPlane.requireFeatures("listTargets");
  const targets = (await controlPlane.call("listTargets", { query: { limit: 100 }, ...(signal ? { signal } : {}) })).body.items;
  const target = targets.find((candidate) => candidate.name === placement);
  if (!target) throw notFound(controlPlane.address, `There is no target named '${placement}' (${targets.map((candidate) => candidate.name).join(", ") || "there are none"}).`);
  return { kind: "target", targetId: target.id };
}

async function createProject(controlPlane: ControlPlane, project: NonNullable<Creation["project"]>, placement: PlacementChoice | undefined, signal: AbortSignal | undefined): Promise<Project> {
  controlPlane.requireFeatures("createProject");
  const body = {
    name: project.name,
    slug: project.slug,
    ...(placement ? { placement } : {}),
    ...(project.stage !== undefined ? { stage: { name: project.stage, slug: project.stage } } : {}),
  };
  return (await controlPlane.call("createProject", { body, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
}

async function createStage(controlPlane: ControlPlane, project: Project, slug: string, placement: PlacementChoice | undefined, signal: AbortSignal | undefined): Promise<Stage> {
  controlPlane.requireFeatures("createStage");
  return (await controlPlane.call("createStage", { path: { project: project.id }, body: { name: slug, slug, ...(placement ? { placement } : {}) }, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
}

/**
 * Creates the app. Where the host says the source looks like another app's — moved, or renamed — a
 * person chooses: the same app, whose source is then updated and which keeps its data, values and
 * addresses; or a new one. CI says which with `--accept-source`, a new app; `--create` never does.
 */
async function createApp(controlPlane: ControlPlane, project: Project, request: CreateApp, options: DeployFlowOptions, prompts: DeployPrompts | null, signal: AbortSignal | undefined): Promise<App> {
  controlPlane.requireFeatures("createApp");
  const create = async (acceptSource: boolean): Promise<App> =>
    (await controlPlane.call("createApp", { path: { project: project.id }, body: { ...request, ...(acceptSource ? { acceptSource } : {}) }, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
  try {
    return await create(options.acceptSource);
  } catch (error) {
    if (!(error instanceof ControlPlaneRefusal) || error.code !== "app_source_mismatch" || options.acceptSource) throw error;
    if (!prompts) throw error;
    const candidates = (Array.isArray(error.problem.apps) ? error.problem.apps : []) as { id: string; slug: string }[];
    const chosen = await prompts.choose(`${request.slug} looks like an app the project has, moved or renamed:`, [
      ...candidates.map((candidate) => `the same app as ${candidate.slug}, moved or renamed (it keeps its data, values and addresses)`),
      "a new app",
    ]);
    if (chosen === null) throw new DeployCanceled("Nothing was created or deployed.");
    if (chosen === candidates.length) return create(true);
    return updateSource(controlPlane, candidates[chosen]!.id, request.source, signal);
  }
}

/** Says an app is the same one, moved or renamed: its source becomes what this checkout has. */
async function updateSource(controlPlane: ControlPlane, appId: string, source: AppSourceChoice, signal: AbortSignal | undefined): Promise<App> {
  controlPlane.requireFeatures("updateApp");
  const current = await controlPlane.call("getApp", { path: { app: appId }, ...(signal ? { signal } : {}) });
  const version = current.version ?? current.body.version;
  return (await controlPlane.call("updateApp", { path: { app: appId }, body: { source }, ifMatch: version, ...(signal ? { signal } : {}) })).body;
}

/** Builds the archive with the deployment's telo, whose full check refuses it with its diagnostics. */
async function build(manifest: string, telo: TeloChoice, scratch: string, controlPlane: ControlPlane, running: RunningTelo, deps: DeployFlowDependencies): Promise<NonNullable<ReleaseBuild["document"]> & { archive: NonNullable<ReleaseBuild["document"]["archive"]> }> {
  const out = output();
  const directory = path.join(scratch, "archive");
  fs.mkdirSync(directory);
  const result = await (deps.build ?? buildWithRelease)({
    manifest,
    telo: telo.version,
    output: directory,
    report: (line) => out.errLine(out.stderr.dim(`  ${line}`)),
    running,
    ...(controlPlane.supports("teloVersions") ? { mirror: releaseMirrorOf(controlPlane) } : {}),
    ...(deps.obtain ? { obtain: deps.obtain } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  const { document } = result;
  for (const diagnostic of document.diagnostics) out.errLine(buildDiagnosticLine(diagnostic));
  for (const refusal of document.refusals) out.errLine(`${out.stderr.error("error")}  ${refusal.message}  ${out.stderr.dim(refusal.code)}`);
  if (!document.ok || document.archive === null) throw new BuildRefused(telo.version, document);
  return document as typeof document & { archive: NonNullable<typeof document.archive> };
}

const REMEDIES: Readonly<Record<SourceReason, string>> = {
  modified: "commit it",
  untracked: "commit it, or ignore it in .gitignore when it is produced",
  outside_repository: "move it into the repository, or deploy from a checkout that holds it",
  submodule_moved: "commit the submodule's commit in its parent",
  lockfile_not_committed: "commit the lockfile",
  lockfile_missing: "install with a package manager that writes a lockfile, and commit it",
};

/** Files the commit does not fix refuse the deploy, unless `--allow-dirty` records that they did. */
function refuseUncommitted(commit: Awaited<ReturnType<typeof judgeSources>>, allowDirty: boolean): void {
  const out = output();
  const lines = commit.violations.slice(0, 20).map((violation) => `  ${violation.path}  ${violation.reason}: ${REMEDIES[violation.reason]}`);
  if (commit.total > lines.length) lines.push(`  and ${commit.total - lines.length} more`);
  if (allowDirty) {
    out.errLine(`${out.stderr.warn("warning")}  ${commit.total} file${commit.total === 1 ? " is" : "s are"} not fixed by the commit; the deployment records that (--allow-dirty):`);
    for (const line of lines) out.errLine(line);
    return;
  }
  throw new DeployError(
    "ERR_DEPLOY_SOURCE_NOT_COMMITTED",
    `${commit.total} file${commit.total === 1 ? " is" : "s are"} not fixed by the commit, so the deployment would not be what the commit says; nothing was uploaded. Pass --allow-dirty to deploy them anyway, recorded as dirty.\n${lines.join("\n")}`,
    { total: commit.total, files: commit.violations.map(({ path: file, reason }) => ({ path: file, reason })) },
  );
}

/** The environment's latest deployment had the same commit, path and telo and another content: said, never refused. */
async function warnSameCommitOtherContent(controlPlane: ControlPlane, environment: Environment, provenance: ProvenanceChoice, telo: string, digest: string, signal: AbortSignal | undefined): Promise<void> {
  if (environment.latestDeploymentId === null || provenance.commit === undefined || provenance.dirty) return;
  const latest = (await controlPlane.call("getDeployment", { path: { deployment: environment.latestDeploymentId }, ...(signal ? { signal } : {}) })).body;
  const same =
    latest.provenance?.commit === provenance.commit &&
    latest.provenance.path === (provenance.path ?? null) &&
    !latest.provenance.dirty &&
    latest.runtime?.telo === telo &&
    latest.version.type === "archive" &&
    latest.version.digest !== digest;
  if (!same) return;
  const out = output();
  out.errLine(`${out.stderr.warn("warning")}  ${latest.id} deployed the same commit, path and telo with other content. Either installed packages differ from what the lockfile fixes, or git-ignored files the archive holds changed.`);
}

async function upload(controlPlane: ControlPlane, project: Project, archive: { file: string; digest: string; bytes: number }, signal: AbortSignal | undefined): Promise<void> {
  const out = output();
  if (await controlPlane.holdsArchive(project.id, archive.digest, signal)) {
    out.errLine(`  ${controlPlane.address} holds the archive already`);
    return;
  }
  await controlPlane.putArchive(project.id, archive.digest, () => fs.createReadStream(archive.file), archive.bytes, signal);
  out.errLine(`  uploaded ${archive.bytes} bytes`);
}

/**
 * Creates the deployment under one `Idempotency-Key`, so a retry yields one. An archive the project
 * no longer holds is uploaded again; a source the host takes for another app's is resolved as
 * creating one is, at a terminal.
 */
async function createDeployment(
  controlPlane: ControlPlane,
  project: Project,
  app: App,
  appSource: AppSourceChoice,
  environment: Environment,
  version: VersionChoice,
  telo: TeloChoice,
  provenance: ProvenanceChoice | undefined,
  archive: { file: string; digest: string; bytes: number } | undefined,
  prompts: DeployPrompts | null,
  signal: AbortSignal | undefined,
): Promise<Deployment> {
  const idempotencyKey = randomUUID();
  const body = { version, runtime: { telo: telo.version }, ...(provenance ? { provenance } : {}) };
  for (let attempt = 0; ; attempt++) {
    try {
      return (await controlPlane.call("createDeployment", { path: { environment: environment.id }, body, idempotencyKey, ...(signal ? { signal } : {}) })).body;
    } catch (error) {
      if (!(error instanceof ControlPlaneRefusal) || attempt > 0) throw error;
      if (error.code === "archive_missing" && archive) {
        await controlPlane.putArchive(project.id, archive.digest, () => fs.createReadStream(archive.file), archive.bytes, signal);
        continue;
      }
      if (error.code === "app_source_mismatch" && prompts) {
        const chosen = await prompts.choose(`${app.slug} was recorded at another path or under another name:`, [
          `the same app, moved or renamed (it keeps its data, values and addresses)`,
          `not the same app: deploy nothing, and name a new one with --name`,
        ]);
        if (chosen !== 0) throw new DeployCanceled("Nothing was deployed.");
        await updateSource(controlPlane, app.id, appSource, signal);
        continue;
      }
      throw error;
    }
  }
}
