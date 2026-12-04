import { isExactTeloVersion, rangeAccepts, readRequires, teloVersionFor, type TeloSettings, type VersionRange } from "@telorun/analyzer";
import { TELO_RUNTIME_VERSION } from "@telorun/kernel";
import * as fs from "node:fs";
import { parseAllDocuments } from "yaml";
import type { App, Deployment, Environment } from "@telorun/deploy-protocol";
import type { ControlPlane } from "./control-plane-client.js";
import { DeployError } from "./deploy-error.js";
import type { RunningTelo } from "./build-with-release.js";

/** The telo a deployment runs, and what chose it. */
export interface TeloChoice {
  readonly version: string;
  /** `--telo`, `telo.overrides`, `telo.version`, `the environment's latest deployment`, `the app's latest deployment`, `this telo`. */
  readonly source: string;
}

/** Why `--telo` is refused before anything is asked, or `undefined` for an exact release or this build's own identity. */
export function teloFlagProblem(value: unknown, running: string = TELO_RUNTIME_VERSION): string | undefined {
  if (value === undefined || value === running) return undefined;
  if (typeof value === "string" && isExactTeloVersion(value)) return undefined;
  const own = isExactTeloVersion(running) ? "" : `, or this build's own ${running}`;
  return `--telo '${String(value)}' is no exact telo release; write one such as 0.150.0, or 0.150.0-rc.1${own}.`;
}

/** The telo the marker gives an app: its override, else the block's version. */
export function markerTelo(telo: TeloSettings | undefined, app: string | null): TeloChoice | undefined {
  if (app === null) return telo?.version === undefined ? undefined : { version: telo.version, source: "telo.version" };
  const choice = teloVersionFor(telo, app);
  return choice ? { version: choice.version, source: choice.source } : undefined;
}

/** The `requires.telo` the entry manifest's module document declares; none when it declares none or cannot be read (the build reports that). */
export function entryRequiresTelo(manifest: string): VersionRange | undefined {
  try {
    const document = parseAllDocuments(fs.readFileSync(manifest, "utf8"))[0];
    const value: unknown = document?.toJS();
    if (typeof value !== "object" || value === null) return undefined;
    return readRequires(value as Record<string, unknown>).block.telo;
  } catch {
    return undefined;
  }
}

/**
 * A deployment's telo, the first of: `--telo`; the marker's line for the app; the environment's
 * latest deployment, else the app's latest; this telo, which an unreleased build is not.
 */
export async function chooseTelo(options: {
  readonly flag: string | undefined;
  readonly marker: TeloChoice | undefined;
  readonly controlPlane: ControlPlane;
  readonly environment: Environment | undefined;
  readonly app: App | undefined;
  readonly running: RunningTelo;
  /** The entry's `requires.telo`, which this telo must admit to be the fallback. */
  readonly requires?: VersionRange | undefined;
  readonly signal?: AbortSignal;
}): Promise<TeloChoice> {
  if (options.flag !== undefined) return { version: options.flag, source: "--telo" };
  if (options.marker) return options.marker;
  const { controlPlane, signal } = options;
  const telo = async (id: string | null): Promise<Deployment | undefined> =>
    id === null ? undefined : (await controlPlane.call("getDeployment", { path: { deployment: id }, ...(signal ? { signal } : {}) })).body;
  const latest = (await telo(options.environment?.latestDeploymentId ?? null))?.runtime?.telo;
  if (latest) return { version: latest, source: "the environment's latest deployment" };
  if (options.app && controlPlane.supports("apps.create")) {
    const environments = (await controlPlane.call("listEnvironments", { path: { app: options.app.id }, query: { limit: 100 }, ...(signal ? { signal } : {}) })).body.items;
    const found: Deployment[] = [];
    for (const environment of environments) {
      const deployment = await telo(environment.latestDeploymentId);
      if (deployment?.runtime) found.push(deployment);
    }
    const newest = found.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
    if (newest?.runtime) return { version: newest.runtime.telo, source: "the app's latest deployment" };
  }
  if (!isExactTeloVersion(options.running.version)) {
    throw new DeployError(
      "ERR_DEPLOY_TELO_UNRELEASED",
      `This telo is ${options.running.version}, which is no release, and nothing names the telo to deploy on. Pass --telo <version>, or write 'telo: <version>' in telo-workspace.yaml; a control plane that runs this build's image deploys it with --telo ${options.running.version}.`,
      { running: options.running.version },
    );
  }
  if (options.requires && !rangeAccepts(options.requires, options.running.version)) {
    throw new DeployError(
      "ERR_DEPLOY_TELO_NOT_ADMITTED",
      `The application requires telo '${options.requires.raw}', which this telo ${options.running.version} does not satisfy, and nothing names the telo to deploy on. Pass --telo <version>, or write 'telo: <version>' in telo-workspace.yaml.`,
      { running: options.running.version, requires: options.requires.raw },
    );
  }
  return { version: options.running.version, source: "this telo" };
}
