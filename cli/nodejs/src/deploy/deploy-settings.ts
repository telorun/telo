import {
  readWorkspaceConfig,
  resolveDeployTarget,
  type DeploySettings,
  type TeloSettings,
  type WorkspaceRead,
} from "@telorun/analyzer";
import { InvalidAddressError, normalizeAddress } from "@telorun/deploy-protocol";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseAllDocuments } from "yaml";
import { findWorkspaceRoot, realPath, WORKSPACE_FILENAME } from "../workspace-marker.js";

/**
 * Where `telo deploy` reads which control plane and project a directory deploys to: walking up from
 * the working directory, in each directory a marker's `deploy:` block first, then
 * `.telo/deploy.json`, which `telo deploy projects link` writes outside a workspace. The nearest
 * directory holding either wins.
 */

export const DEPLOY_LINK_FILE = path.join(".telo", "deploy.json");
export const DEPLOY_LINK_VERSION = 1;

/** A directory's link outside a workspace. */
export interface DeployLink {
  readonly version: typeof DEPLOY_LINK_VERSION;
  readonly controlPlane: string;
  readonly project: string;
}

export interface FoundDeploySettings {
  readonly kind: "marker" | "link";
  /** The file the settings were read from. */
  readonly file: string;
  readonly deploy: DeploySettings;
}

/** Diagnostics of a marker block deploying reads; a run of them refuses the command. */
export class DeploySettingsError extends Error {
  constructor(
    readonly file: string,
    readonly problems: readonly string[],
  ) {
    super(`${file} cannot be read for deploying:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
    this.name = "DeploySettingsError";
  }
}

/** The nearest deploy settings above `from`; undefined when no directory holds any. */
export function findDeploySettings(from: string): FoundDeploySettings | undefined {
  for (let dir = realPath(path.resolve(from)); ; dir = path.dirname(dir)) {
    const marker = path.join(dir, WORKSPACE_FILENAME);
    if (isFile(marker)) {
      const deploy = readMarker(marker).config.deploy;
      if (deploy) return { kind: "marker", file: marker, deploy };
    }
    const link = path.join(dir, DEPLOY_LINK_FILE);
    if (isFile(link)) return { kind: "link", file: link, deploy: readLink(link) };
    if (path.dirname(dir) === dir) return undefined;
  }
}

/** A marker, refused when a block deploying reads holds an error. */
export function readMarker(file: string): WorkspaceRead {
  const text = fs.readFileSync(file, "utf8");
  const read = readWorkspaceConfig(text, path.basename(file));
  const errors = read.diagnostics.filter((diagnostic) => diagnostic.severity === "error" && (diagnostic.path?.[0] === "deploy" || diagnostic.path?.[0] === "telo" || diagnostic.path === undefined || diagnostic.path.length === 0));
  if (errors.length > 0) throw new DeploySettingsError(file, errors.map((diagnostic) => diagnostic.message));
  return read;
}

function readLink(file: string): DeploySettings {
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new DeploySettingsError(file, [`is not JSON: ${(error as Error).message}`]);
  }
  const link = value as Partial<DeployLink> | null;
  if (link === null || typeof link !== "object" || link.version !== DEPLOY_LINK_VERSION || typeof link.controlPlane !== "string" || typeof link.project !== "string") {
    throw new DeploySettingsError(file, [`must hold { "version": ${DEPLOY_LINK_VERSION}, "controlPlane", "project" }; link the directory again with \`telo deploy projects link\``]);
  }
  let controlPlane: string;
  try {
    controlPlane = normalizeAddress(link.controlPlane);
  } catch (error) {
    if (!(error instanceof InvalidAddressError)) throw error;
    throw new DeploySettingsError(file, [`'controlPlane' is no control plane address: ${error.message}`]);
  }
  return { controlPlane, project: link.project, stages: {} };
}

/** The `telo:` block of the marker above `from`, with its directory; undefined outside a workspace. */
export function workspaceTelo(from: string): { root: string; marker: string; telo: TeloSettings | undefined } | undefined {
  const root = findWorkspaceRoot(from);
  if (root === undefined) return undefined;
  const marker = path.join(root, WORKSPACE_FILENAME);
  return { root, marker, telo: readMarker(marker).config.telo };
}

export { resolveDeployTarget };

/** The Application manifest at `target` — a manifest, or a directory holding `telo.yaml` — or why it is none. */
export function applicationManifest(target: string): { manifest: string; name: string } | { problem: string } {
  const resolved = path.resolve(target);
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!stat) return { problem: `${target} does not exist` };
  const manifest = stat.isDirectory() ? path.join(resolved, "telo.yaml") : resolved;
  if (!isFile(manifest)) return { problem: `${target} holds no telo.yaml` };
  const name = applicationName(manifest);
  if (name === undefined) return { problem: `${path.relative(process.cwd(), manifest) || manifest} is not a Telo.Application` };
  return { manifest: realPath(manifest), name };
}

/** The Application whose directory holds `from`, nearest first. */
export function surroundingApplication(from: string): { manifest: string; name: string } | undefined {
  for (let dir = realPath(path.resolve(from)); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "telo.yaml");
    if (isFile(manifest)) {
      const name = applicationName(manifest);
      if (name !== undefined) return { manifest, name };
    }
    if (path.dirname(dir) === dir) return undefined;
  }
}

function applicationName(manifest: string): string | undefined {
  let first;
  try {
    first = parseAllDocuments(fs.readFileSync(manifest, "utf8"))[0];
  } catch {
    return undefined;
  }
  if (!first || !("toJS" in first)) return undefined;
  const doc = first.toJS() as { kind?: unknown; metadata?: { name?: unknown } } | null;
  if (doc?.kind !== "Telo.Application" || typeof doc.metadata?.name !== "string") return undefined;
  return doc.metadata.name;
}

/** An application's directory relative to its workspace, `/`-separated, `.` at the root; null outside one. */
export function workspacePath(manifest: string): string | null {
  const root = findWorkspaceRoot(path.dirname(manifest));
  if (root === undefined) return null;
  return path.relative(root, path.dirname(manifest)).split(path.sep).join("/") || ".";
}

function isFile(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}
