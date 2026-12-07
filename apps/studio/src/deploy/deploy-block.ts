import {
  editDeployMarker,
  isExactTeloVersion,
  normalizeControlPlane,
  readWorkspaceConfig,
  resolveDeployTarget,
  teloVersionFor,
  type DeployMarkerEdit,
  type DeploySettings,
  type TeloSettings,
} from "@telorun/analyzer";

export const WORKSPACE_MARKER = "telo-workspace.yaml";

/** What a workspace's marker says about deploying. */
export interface DeployBlock {
  settings: DeploySettings | undefined;
  telo: TeloSettings | undefined;
  /** Errors in what deploying reads; any refuses a deploy. */
  problems: string[];
}

/** The marker's `deploy:` and `telo:` blocks; no marker reads as none written. */
export function readDeployBlock(markerText: string | null): DeployBlock {
  if (markerText === null) return { settings: undefined, telo: undefined, problems: [] };
  const read = readWorkspaceConfig(markerText, WORKSPACE_MARKER);
  const problems = read.diagnostics
    .filter((d) => d.severity === "error" && (d.path === undefined || d.path.length === 0 || d.path[0] === "deploy" || d.path[0] === "telo"))
    .map((d) => d.message);
  return { settings: read.config.deploy, telo: read.config.telo, problems };
}

/** One environment a person may deploy to: a stage of a control plane's project. */
export interface DeployEnvironment {
  /** The stage's slug; null is the project's default stage. */
  stage: string | null;
  controlPlane: string;
  /** Null where the marker names none yet. */
  project: string | null;
  /** The marker maps this stage itself. */
  mapped: boolean;
}

/**
 * The environments of the marker: the stage the block's own project serves by default, then every
 * stage it maps. `remoteStages` are the slugs the block's project holds at its control plane; they
 * join the list as stages of the block, so a stage nobody wrote down is still reachable.
 */
export function deployEnvironments(settings: DeploySettings | undefined, remoteStages: readonly string[] = []): DeployEnvironment[] {
  if (!settings) return [];
  const names = [...Object.keys(settings.stages)];
  for (const slug of remoteStages) if (!names.includes(slug)) names.push(slug);
  const out: DeployEnvironment[] = [];
  const base = resolveDeployTarget(settings)!;
  out.push({ stage: null, controlPlane: base.controlPlane, project: base.project, mapped: false });
  for (const stage of names) {
    const target = resolveDeployTarget(settings, stage)!;
    out.push({ stage, controlPlane: target.controlPlane, project: target.project, mapped: target.stageMapped });
  }
  return out;
}

/** Whether two control plane addresses are one, in the spelling the marker keeps. */
export function sameControlPlane(a: string, b: string): boolean {
  const left = normalizeControlPlane(a);
  const right = normalizeControlPlane(b);
  return "url" in left && "url" in right && left.url === right.url;
}

/**
 * The lines a deploy writes into the marker, as the CLI's first deploy does: nothing where the marker
 * already sends the stage to this control plane and project; the block's `controlPlane` and `project`
 * where there is no `deploy:`; the project where the marker names none; and the stage's own entry
 * where the stage goes to another control plane. Null writes nothing.
 */
export function deployMarkerEdit(
  settings: DeploySettings | undefined,
  choice: { controlPlane: string; stage: string | null },
  project: string,
): DeployMarkerEdit | null {
  if (!settings) return { deploy: { controlPlane: choice.controlPlane, project } };
  const target = resolveDeployTarget(settings, choice.stage ?? undefined)!;
  if (sameControlPlane(target.controlPlane, choice.controlPlane)) {
    if (target.project !== null) return null;
    return { deploy: choice.stage !== null && target.stageMapped ? { stage: choice.stage, project } : { project } };
  }
  if (choice.stage === null) {
    throw new Error(`The marker deploys by default to ${target.controlPlane}; name a stage to deploy to ${choice.controlPlane}.`);
  }
  return { deploy: { stage: choice.stage, controlPlane: choice.controlPlane, project } };
}

/** The marker's text with the edit written; refused (the CLI's wording) where the block cannot be extended. */
export function writeDeployMarker(markerText: string | null, edit: DeployMarkerEdit): string {
  return editDeployMarker(markerText ?? "", edit);
}

/** The telo a deployment runs: the marker's line for the app, else the version the module is edited against when that is a release. */
export function chooseDeployTelo(
  telo: TeloSettings | undefined,
  appPath: string | null,
  edited: string | undefined,
): { version: string; source: "telo.overrides" | "telo.version" | "the version edited against" } | null {
  const marked =
    appPath === null || appPath === "."
      ? telo?.version === undefined
        ? null
        : { version: telo.version, source: "telo.version" as const }
      : teloVersionFor(telo, appPath);
  if (marked) return marked;
  if (edited !== undefined && isExactTeloVersion(edited)) return { version: edited, source: "the version edited against" };
  return null;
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
