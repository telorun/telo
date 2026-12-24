import type { ConfigurationChange, Deployment, Stage } from "@telorun/deploy-protocol";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { output } from "../output.js";
import { buildWithRelease, thisTelo, type BuildWithReleaseOptions, type ReleaseBuild, type RunningTelo } from "./build-with-release.js";
import { ControlPlaneRefusal } from "./deploy-error.js";
import { sourceLine, versionText } from "./deploy-report.js";
import { operandKind, type DeploySession, type Located } from "./deploy-session.js";
import { applicationManifest, surroundingApplication, workspaceTelo } from "./deploy-settings.js";
import { markerTelo } from "./deploy-telo.js";
import { git, GitError } from "./git.js";

/** How a stage stands against what `telo deploy` would deploy now. */
export type StageState = "up to date" | "behind" | "ahead" | "different" | "unknown";

export interface StatusOptions {
  readonly allStages: boolean;
  readonly exitCode: boolean;
}

export interface StatusDependencies {
  readonly session: DeploySession;
  readonly running?: RunningTelo;
  readonly build?: (options: BuildWithReleaseOptions) => Promise<ReleaseBuild>;
  readonly signal?: AbortSignal;
}

/** What a stage is compared with: the checkout, a published application, or the stage before it. */
interface Basis {
  readonly kind: "checkout" | "oci" | "previous";
  readonly commit?: string;
  readonly telo?: string;
  readonly manifest?: string;
  readonly directory?: string;
  readonly reference?: string;
}

export interface StageStatus {
  readonly stage: { readonly id: string; readonly slug: string; readonly isDefault: boolean; readonly elsewhere: boolean };
  readonly runs: {
    readonly deploymentId: string;
    readonly commit: string | null;
    readonly telo: string | null;
    readonly version: Deployment["version"];
    readonly dirty: boolean;
    readonly gitIgnoredFiles: number | null;
  } | null;
  readonly state: StageState;
  readonly code: {
    readonly state: StageState | "same";
    readonly commits?: number;
    /** What was compared: the commits, or the archive digests where the commits cannot say. */
    readonly basis?: "commit" | "digest";
    /** Why the digests were compared: the deployment's commit is not in the clone, or it was deployed with changes. */
    readonly reason?: "commitMissing" | "dirty";
    readonly note?: string;
  } | null;
  readonly telo: { readonly from: string; readonly to: string } | null;
  readonly values: ConfigurationChange | null;
  /** Why the environment runs nothing, or null while it runs. */
  readonly suspended: { readonly reason: string; readonly text: string } | null;
  readonly scaleToZero: boolean | null;
  readonly scaledToZero: boolean | null;
  readonly scaleStatus: string | null;
  readonly scaleErrorCode: string | null;
  readonly scaleErrorMessage: string | null;
  readonly scaleErrorDetail: string | null;
  readonly hint: string | null;
}

/**
 * `telo deploy status [<app>]`: which stages are behind what this checkout and its marker would
 * deploy — in code, in telo, and in values saved but not deployed. The comparison is the client's;
 * the host only reports what it recorded.
 */
export async function status(operand: string | undefined, options: StatusOptions, deps: StatusDependencies): Promise<void> {
  const { session, signal } = deps;
  const out = output();
  const located = await session.locate(operand);
  const basis = await basisOf(operand, located, session.cwd);
  const stages: { stage: Stage; located: Located | null; elsewhere: boolean }[] = [];
  if (options.allStages) {
    const mapped = new Set(Object.keys((await session.destination(undefined)).settings?.deploy.stages ?? {}));
    for (const stage of await session.stages(located.controlPlane, located.project)) {
      if (mapped.has(stage.slug)) continue;
      stages.push({ stage, located: await locateOrNull(session, located, stage.slug), elsewhere: false });
    }
    for (const name of mapped) {
      const elsewhere = await session.locate(operand, name).catch((error: unknown) => {
        if (error instanceof ControlPlaneRefusal && error.code === "not_found") return null;
        throw error;
      });
      if (elsewhere) stages.push({ stage: elsewhere.stage, located: elsewhere, elsewhere: true });
    }
  } else {
    stages.push({ stage: located.stage, located, elsewhere: false });
  }

  const digest = checkoutDigest(basis, deps);
  const statuses: StageStatus[] = [];
  let previous: Deployment | null = null;
  for (const { stage, located: at, elsewhere } of stages) {
    const deployment = at?.environment.currentDeploymentId ? (await at.controlPlane.call("getDeployment", { path: { deployment: at.environment.currentDeploymentId }, ...(signal ? { signal } : {}) })).body : null;
    statuses.push(await compare(session, stage, elsewhere, at, deployment, basis.kind === "previous" ? previousBasis(previous) : basis, digest));
    previous = deployment ?? previous;
  }

  const appSlug = located.app.slug;
  if (basis.kind === "checkout") out.line(`${appSlug} · workspace: ${basis.commit ? `commit ${basis.commit.slice(0, 7)}` : "no commit"}, telo ${basis.telo ?? "not set in the marker"}`);
  else if (basis.kind === "oci") out.line(`${appSlug} · ${basis.reference}`);
  else out.line(`${appSlug} · each stage compared with the one before it`);
  out.line();
  const rows = statuses.map((entry) => [
    `${entry.stage.slug}${entry.stage.isDefault ? " (default)" : ""}${entry.stage.elsewhere ? " (elsewhere)" : ""}`,
    entry.runs ? `${sourceLine({ repository: null, commit: entry.runs.commit, path: null, dirty: entry.runs.dirty, gitIgnoredFiles: entry.runs.gitIgnoredFiles }, entry.runs.version.type === "oci" ? entry.runs.version.version : versionText(entry.runs.version, true))}${entry.runs.telo ? `, telo ${entry.runs.telo}` : ""}` : "nothing",
    entry.state,
  ]);
  const widths = [0, 1].map((column) => Math.max(column === 0 ? 5 : 4, ...rows.map((row) => row[column]!.length)) + 2);
  out.line(`${"STAGE".padEnd(widths[0]!)}${"RUNS".padEnd(widths[1]!)}STATE`);
  statuses.forEach((entry, index) => {
    const row = rows[index]!;
    out.line(`${row[0]!.padEnd(widths[0]!)}${row[1]!.padEnd(widths[1]!)}${row[2]}`);
    const indent = " ".repeat(widths[0]! + 2);
    const code = entry.code === null ? null : codeLine(entry.code);
    if (code !== null) out.line(`${indent}code   ${code}`);
    if (entry.telo) out.line(`${indent}telo   ${entry.telo.from} -> ${entry.telo.to}`);
    if (entry.values) out.line(`${indent}values ${describeValues(entry.values)}`);
    if (entry.suspended) out.line(`${indent}state  ${entry.suspended.text}`);
    for (const line of scaleLines(entry, indent)) out.line(line);
  });
  const hints = statuses.filter((entry) => entry.hint !== null);
  if (hints.length > 0) out.line();
  for (const entry of hints) out.line(`${entry.stage.slug}: ${entry.hint}`);

  const behind = statuses.some((entry) => entry.state === "behind");
  out.emit({
    ok: true,
    controlPlane: located.controlPlane.address,
    project: { id: located.project.id, slug: located.project.slug },
    app: { id: located.app.id, slug: appSlug },
    basis,
    stages: statuses,
  });
  if (options.exitCode && behind) process.exitCode = 1;
}

async function locateOrNull(session: DeploySession, located: Located, stage: string): Promise<Located | null> {
  try {
    return await session.locateApp(located.controlPlane, located.project, located.app, stage);
  } catch (error) {
    if (error instanceof ControlPlaneRefusal && error.code === "not_found") return null;
    throw error;
  }
}

/** The checkout around the app's manifest, a published reference named on the command line, or nothing to compare with. */
async function basisOf(operand: string | undefined, located: Located, cwd: string): Promise<Basis> {
  if (operand !== undefined && operandKind(operand) === "oci") return { kind: "oci", reference: operand };
  const manifest =
    operand !== undefined && operandKind(operand) === "path"
      ? (() => {
          const found = applicationManifest(path.resolve(cwd, operand));
          return "problem" in found ? undefined : found.manifest;
        })()
      : located.app.source.type === "workspace"
        ? recordedManifest(located, cwd)
        : undefined;
  if (manifest === undefined) return { kind: "previous" };
  const directory = path.dirname(manifest);
  const workspace = workspaceTelo(directory);
  const relative = workspace ? path.relative(workspace.root, directory).split(path.sep).join("/") || "." : null;
  const telo = workspace ? markerTelo(workspace.telo, relative)?.version : undefined;
  return { kind: "checkout", directory, manifest, ...((await headOf(directory)) !== undefined ? { commit: (await headOf(directory))! } : {}), ...(telo !== undefined ? { telo } : {}) };
}

/** The app's manifest in this checkout, where the host recorded its path. */
function recordedManifest(located: Located, cwd: string): string | undefined {
  if (located.app.source.type !== "workspace") return undefined;
  const around = surroundingApplication(cwd);
  const workspace = workspaceTelo(cwd);
  if (located.app.source.path !== null && workspace) {
    const found = applicationManifest(path.join(workspace.root, ...located.app.source.path.split("/")));
    if (!("problem" in found)) return found.manifest;
  }
  return around && around.name === located.app.source.name ? around.manifest : undefined;
}

function previousBasis(previous: Deployment | null): Basis {
  return previous ? { kind: "previous", ...(previous.provenance?.commit ? { commit: previous.provenance.commit } : {}), ...(previous.runtime ? { telo: previous.runtime.telo } : {}), reference: JSON.stringify(previous.version) } : { kind: "previous" };
}

async function headOf(directory: string): Promise<string | undefined> {
  try {
    return (await git(directory, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).trim() || undefined;
  } catch (error) {
    if (error instanceof GitError) return undefined;
    throw error;
  }
}

async function commitKnown(directory: string, commit: string): Promise<boolean> {
  try {
    await git(directory, ["cat-file", "-e", `${commit}^{commit}`]);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.status !== null) return false;
    throw error;
  }
}

async function isAncestor(directory: string, ancestor: string, of: string): Promise<boolean> {
  try {
    await git(directory, ["merge-base", "--is-ancestor", ancestor, of]);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.status === 1) return false;
    throw error;
  }
}

/** The archive digest of the checkout, built once and only when a commit cannot be compared. */
function checkoutDigest(basis: Basis, deps: StatusDependencies): (telo: string) => Promise<string | { problem: string }> {
  let built: Promise<string | { problem: string }> | undefined;
  return (telo) => {
    if (built) return built;
    if (basis.manifest === undefined) return Promise.resolve({ problem: "there is no checkout to build" });
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-status-"));
    built = (deps.build ?? buildWithRelease)({ manifest: basis.manifest, telo: basis.telo ?? telo, output: scratch, running: deps.running ?? thisTelo(), ...(deps.signal ? { signal: deps.signal } : {}) })
      .then(({ document }) => document.archive?.digest ?? { problem: "the checkout does not build" })
      .finally(() => fs.rmSync(scratch, { recursive: true, force: true }));
    return built;
  };
}

async function compare(session: DeploySession, stage: Stage, elsewhere: boolean, located: Located | null, deployment: Deployment | null, basis: Basis, digest: (telo: string) => Promise<string | { problem: string }>): Promise<StageStatus> {
  const identity = { id: stage.id, slug: stage.slug, isDefault: stage.isDefault, elsewhere };
  if (!located || !deployment) {
    return { stage: identity, runs: null, state: "unknown", code: null, telo: null, values: null, suspended: located ? suspensionOf(located.environment) : null, ...scaleOf(located?.environment ?? null), hint: located ? "nothing serves here yet" : "the app is not in this stage" };
  }
  const runs = {
    deploymentId: deployment.id,
    commit: deployment.provenance?.commit ?? null,
    telo: deployment.runtime?.telo ?? null,
    version: deployment.version,
    dirty: deployment.provenance?.dirty ?? false,
    gitIgnoredFiles: deployment.provenance?.gitIgnoredFiles ?? null,
  };
  let code: StageStatus["code"] = null;
  if (basis.kind === "oci") {
    const version = deployment.version.type === "oci" ? deployment.version : undefined;
    const reference = basis.reference!.split("#")[0]!;
    const asked = reference.slice(reference.lastIndexOf("@") + 1);
    code = { state: version && (version.version === asked || version.digest === asked) ? "same" : "different" };
  } else if (basis.kind === "previous") {
    code = basis.reference === undefined ? null : { state: basis.reference === JSON.stringify(deployment.version) ? "same" : "behind" };
  } else if (!runs.dirty && basis.commit !== undefined && runs.commit !== null && (await commitKnown(basis.directory!, runs.commit))) {
    if (runs.commit === basis.commit) code = { state: "same", basis: "commit" };
    else if (await isAncestor(basis.directory!, runs.commit, basis.commit)) code = { state: "behind", basis: "commit", commits: Number((await git(basis.directory!, ["rev-list", "--count", `${runs.commit}..${basis.commit}`])).trim()) };
    else if (await isAncestor(basis.directory!, basis.commit, runs.commit)) code = { state: "ahead", basis: "commit", commits: Number((await git(basis.directory!, ["rev-list", "--count", `${basis.commit}..${runs.commit}`])).trim()) };
    else code = { state: "different", basis: "commit" };
  } else if (deployment.version.type === "archive" || (deployment.version.type === "source" && deployment.version.archive !== null)) {
    // A commit this clone lacks, or one deployed with changes, says nothing of the content: the archives do.
    const reason = runs.dirty ? "dirty" : "commitMissing";
    const short = runs.commit?.slice(0, 7);
    const note = runs.dirty
      ? short ? `deployed with changes not in ${short}` : "deployed with changes, and no commit recorded"
      : short === undefined ? "no commit recorded" : basis.commit === undefined ? "this checkout has no commit" : `${short} is not in this clone`;
    const built = await digest(runs.telo ?? basis.telo ?? "");
    // A source is compared by the archive built from it.
    const deployed = deployment.version.type === "source" ? deployment.version.archive : deployment.version.digest;
    code = typeof built === "string" ? { state: built === deployed ? "same" : "different", basis: "digest", reason, note } : { state: "unknown", note: built.problem };
  } else {
    code = { state: "unknown", note: "nothing to compare" };
  }
  const telo = basis.telo !== undefined && runs.telo !== null && basis.telo !== runs.telo ? { from: runs.telo, to: basis.telo } : null;
  const values = located.environment.configurationChanged;
  const states = [code?.state ?? "unknown", telo ? "behind" : "same", values ? "behind" : "same"];
  const state: StageState = states.includes("different")
    ? "different"
    : states.includes("behind")
      ? "behind"
      : states.includes("ahead")
        ? "ahead"
        : states.includes("unknown")
          ? "unknown"
          : "up to date";
  const app = located.app.slug;
  let hint: string | null = null;
  if (code?.state === "behind" || telo) hint = basis.kind === "checkout" && !stage.isDefault ? `telo deploy promote ${app} ${stage.slug}` : session.nextCommand("<path>", stage);
  else if (values) hint = `${session.nextCommand(`redeploy ${app}`, stage)}    applies the saved value${(values.variables.length + values.needs.length) === 1 ? "" : "s"}`;
  return { stage: identity, runs, state, code, telo, values, suspended: suspensionOf(located.environment), ...scaleOf(located.environment), hint };
}

/** The six scale members as the host served them; null where the app is not in the stage or an older host leaves one out. */
function scaleOf(environment: Located["environment"] | null): Pick<StageStatus, "scaleToZero" | "scaledToZero" | "scaleStatus" | "scaleErrorCode" | "scaleErrorMessage" | "scaleErrorDetail"> {
  return {
    scaleToZero: environment?.scaleToZero ?? null,
    scaledToZero: environment?.scaledToZero ?? null,
    scaleStatus: environment?.scaleStatus ?? null,
    scaleErrorCode: environment?.scaleErrorCode ?? null,
    scaleErrorMessage: environment?.scaleErrorMessage ?? null,
    scaleErrorDetail: environment?.scaleErrorDetail ?? null,
  };
}

/** The sublines a stage's scale adds: the one `state` line that applies, then a failing scale with its message and detail. */
function scaleLines(entry: StageStatus, indent: string): string[] {
  const lines: string[] = [];
  if (!entry.suspended) {
    if (entry.scaledToZero) lines.push(`${indent}state  scaled to zero`);
    else if (entry.scaleToZero && entry.scaleStatus !== "failing") lines.push(`${indent}state  scales to zero when idle`);
  }
  if (entry.scaleStatus === "failing") {
    lines.push(`${indent}scale  failing${entry.scaleErrorCode ? `  ${entry.scaleErrorCode}` : ""}`);
    if (entry.scaleErrorMessage) lines.push(`${indent}  ${entry.scaleErrorMessage}`);
    if (entry.scaleErrorDetail) for (const line of entry.scaleErrorDetail.split("\n")) lines.push(`${indent}  ${line}`);
  }
  return lines;
}

/** Why an environment runs nothing, in words: one its user closed says so. */
function suspensionOf(environment: Located["environment"]): StageStatus["suspended"] {
  if (!environment.suspended) return null;
  const reason = environment.suspendedReason ?? "requested";
  const text = reason === "finished" ? "closed by the user" : reason === "restored" ? "suspended after a restore" : "suspended";
  return { reason, text };
}

/** The code line of a stage, or null where the code is the same by its commit. */
function codeLine(code: NonNullable<StageStatus["code"]>): string | null {
  if (code.basis === "digest") return code.state === "same" ? `same content; ${code.note}` : code.reason === "dirty" ? code.note! : `other content; ${code.note}`;
  if (code.state === "same") return null;
  return `${code.commits !== undefined ? `${code.commits} commit${code.commits === 1 ? "" : "s"}` : code.state}${code.note ? ` (${code.note})` : ""}`;
}

function describeValues(values: ConfigurationChange): string {
  const parts = [...values.variables, ...values.needs, ...values.resources, ...values.volumes];
  return parts.length === 0 ? "changed, not deployed" : `${parts.join(", ")} saved, not deployed`;
}
