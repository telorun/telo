/**
 * The `telo:` and `deploy:` blocks of `telo-workspace.yaml`: the telo version a
 * workspace's applications are deployed on, and where they deploy.
 *
 * Only deploying reads them. `telo run`, `telo check` and the editors keep using
 * the telo they run, and a malformed block is reported to whoever reads that
 * block (`diagnosticsFor(…, "telo" | "deploy")`), never to a run.
 *
 * Pure and browser-safe: the one check that needs the filesystem — an override
 * key must name an Application — takes an injected reader.
 */

import { reportUnknownKeys, type MarkerReport, type WorkspaceDiagnostic } from "@telorun/release";
import { isMap, isScalar, parseDocument } from "yaml";

/** `0.150.0`, `0.150.0-rc.2`: a full triple, no range, no build metadata. */
const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-rc\.(0|[1-9]\d*))?$/;
/** A repository on a registry host, lowercase, no tag and no digest. */
const OCI_REPOSITORY = /^oci:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?(\/[a-z0-9]+([._-][a-z0-9]+)*)+$/;
/**
 * A project id is the control plane's to judge; the marker only holds it to the
 * shape every id has — a short lowercase kind prefix, `_`, an opaque body — so a
 * typo is caught and a longer real id is never refused.
 */
const PROJECT_ID = /^[a-z]{3,4}_[A-Za-z0-9]{1,64}$/;
/** Stage names follow the slugs of a project: lowercase letters, digits and `-`, starting with a letter. */
const STAGE_NAME = /^[a-z][a-z0-9-]{0,62}$/;

export interface TeloOverride {
  /** `path`: a workspace-relative application path; `repository`: an `oci://` repository. */
  readonly kind: "path" | "repository";
  /** Normalized: POSIX workspace-relative path, or the repository as written. */
  readonly key: string;
  /** The key as written, which is what a diagnostic anchors on. */
  readonly written: string;
  readonly version: string;
}

export interface TeloSettings {
  readonly version?: string;
  readonly overrides: readonly TeloOverride[];
}

export interface DeployStage {
  readonly controlPlane?: string;
  readonly project?: string;
}

export interface DeploySettings {
  readonly controlPlane: string;
  readonly project?: string;
  readonly stages: Readonly<Record<string, DeployStage>>;
}

export interface DeployTarget {
  readonly controlPlane: string;
  readonly project: string | null;
  /** The marker maps this stage to a control plane or project of its own. */
  readonly stageMapped: boolean;
}

export interface TeloVersionChoice {
  readonly version: string;
  readonly source: "telo.overrides" | "telo.version";
}

export function isExactTeloVersion(text: string): boolean {
  return EXACT_VERSION.test(text);
}

// ---------------------------------------------------------------------------
// telo:
// ---------------------------------------------------------------------------

/** A workspace-relative application path in its one spelling, or the reason it has none. */
export function normalizeApplicationPath(written: string): { path: string } | { problem: string } {
  const posix = written.replace(/\\/g, "/");
  if (posix.startsWith("/") || /^[A-Za-z]:/.test(posix)) {
    return { problem: "is an absolute path; write it relative to the workspace" };
  }
  if (/[*?[\]]/.test(posix)) return { problem: "holds a glob character; name one application" };
  const segments: string[] = [];
  for (const segment of posix.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return { problem: "leaves the workspace through '..'" };
    segments.push(segment);
  }
  if (segments.length === 0) return { problem: "names the workspace itself, not an application" };
  return { path: segments.join("/") };
}

export function readTeloBlock(raw: unknown, where: string, report: MarkerReport): TeloSettings | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) {
    report("WORKSPACE_INVALID_VALUE", `${where}: 'telo' has no value. Write the version applications deploy on, e.g. 'telo: 0.150.0'.`, ["telo"]);
    return undefined;
  }
  if (typeof raw === "string") {
    return readVersion(raw, where, ["telo"], report) ? { version: raw, overrides: [] } : undefined;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    report(
      "WORKSPACE_INVALID_VALUE",
      `${where}: 'telo' must be an exact version ('telo: 0.150.0') or a mapping with 'version' and/or 'overrides'.`,
      ["telo"],
    );
    return undefined;
  }
  const block = raw as Record<string, unknown>;
  reportUnknownKeys(block, ["version", "overrides"], where, ["telo"], report);
  if (block.version === undefined && block.overrides === undefined) {
    report("WORKSPACE_INVALID_VALUE", `${where}: 'telo' holds neither 'version' nor 'overrides'. Give at least one.`, ["telo"]);
    return undefined;
  }
  let version: string | undefined;
  if (block.version !== undefined) {
    if (readVersion(block.version, where, ["telo", "version"], report)) version = block.version as string;
  }
  const overrides: TeloOverride[] = [];
  if (block.overrides !== undefined) {
    const map = block.overrides;
    if (map === null || typeof map !== "object" || Array.isArray(map)) {
      report(
        "WORKSPACE_INVALID_VALUE",
        `${where}: 'telo.overrides' must be a mapping from an application path or an oci:// repository to a version.`,
        ["telo", "overrides"],
      );
    } else {
      const seen = new Map<string, string>();
      for (const [written, value] of Object.entries(map)) {
        const at: (string | number)[] = ["telo", "overrides", written];
        const key = readOverrideKey(written, where, at, report);
        const valid = readVersion(value, where, at, report);
        if (!key) continue;
        const earlier = seen.get(key.key);
        if (earlier !== undefined) {
          report(
            "WORKSPACE_INVALID_VALUE",
            `${where}: 'telo.overrides' names '${key.key}' twice ('${earlier}' and '${written}'). Keep one.`,
            at,
          );
          continue;
        }
        seen.set(key.key, written);
        if (valid) overrides.push({ ...key, written, version: value as string });
      }
    }
  }
  return { ...(version !== undefined ? { version } : {}), overrides };
}

function readVersion(value: unknown, where: string, at: (string | number)[], report: MarkerReport): boolean {
  const name = at.join(".");
  if (typeof value !== "string") {
    report("WORKSPACE_INVALID_VALUE", `${where}: '${name}' must be an exact telo version such as 0.150.0, written as text.`, at);
    return false;
  }
  if (!EXACT_VERSION.test(value)) {
    report(
      "WORKSPACE_INVALID_VALUE",
      `${where}: '${name}' is '${value}', which is not an exact published version. ` +
        `Write a full major.minor.patch (a candidate as 0.150.0-rc.1); ranges such as '^0.150.0' or '>=0.150.0' are not accepted, because one commit must give one runtime.`,
      at,
    );
    return false;
  }
  return true;
}

function readOverrideKey(
  written: string,
  where: string,
  at: (string | number)[],
  report: MarkerReport,
): { kind: "path" | "repository"; key: string } | undefined {
  if (written.startsWith("oci://")) {
    if (!OCI_REPOSITORY.test(written)) {
      report(
        "WORKSPACE_INVALID_VALUE",
        `${where}: override key '${written}' is not an oci:// repository. Write host/path in lowercase with no tag, digest or trailing slash, e.g. 'oci://ghcr.io/acme/status'.`,
        at,
      );
      return undefined;
    }
    return { kind: "repository", key: written };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(written)) {
    report("WORKSPACE_INVALID_VALUE", `${where}: override key '${written}' is a URL other than oci://. Name a workspace path or an oci:// repository.`, at);
    return undefined;
  }
  const normalized = normalizeApplicationPath(written);
  if ("problem" in normalized) {
    report("WORKSPACE_INVALID_VALUE", `${where}: override key '${written}' ${normalized.problem}.`, at);
    return undefined;
  }
  return { kind: "path", key: normalized.path };
}

/** What a host can say about a workspace-relative path. */
export type ApplicationProbe = "application" | "other" | "missing";

/**
 * Diagnostics for every path override naming no Application. The filesystem
 * read is the caller's: `probe` answers what the manifest at a workspace-relative
 * path (a file, or a directory holding `telo.yaml`) is.
 */
export function checkOverridePaths(
  telo: TeloSettings | undefined,
  probe: (path: string) => ApplicationProbe,
  where = "telo-workspace.yaml",
): WorkspaceDiagnostic[] {
  const out: WorkspaceDiagnostic[] = [];
  for (const override of telo?.overrides ?? []) {
    if (override.kind !== "path") continue;
    const found = probe(override.key);
    if (found === "application") continue;
    out.push({
      code: "WORKSPACE_INVALID_VALUE",
      severity: "error",
      message:
        found === "missing"
          ? `${where}: 'telo.overrides' key '${override.written}' names nothing in the workspace. Name the application's directory or manifest.`
          : `${where}: 'telo.overrides' key '${override.written}' is not a Telo.Application, so no deploy reads it. Name an application.`,
      path: ["telo", "overrides", override.written],
    });
  }
  return out;
}

/** The oci repository an `oci://` application reference names, tag and digest removed. */
function repositoryOf(reference: string): string {
  const noDigest = reference.split("@")[0]!;
  const slash = noDigest.lastIndexOf("/");
  const colon = noDigest.indexOf(":", slash + 1);
  return colon === -1 ? noDigest : noDigest.slice(0, colon);
}

/**
 * The telo version an application deploys on: its override, else the block's
 * version, else none. `app` is a workspace-relative path or an `oci://`
 * reference (tag and digest ignored).
 */
export function teloVersionFor(telo: TeloSettings | undefined, app: string): TeloVersionChoice | null {
  if (!telo) return null;
  let kind: "path" | "repository";
  let key: string;
  if (app.startsWith("oci://")) {
    kind = "repository";
    key = repositoryOf(app);
  } else {
    const normalized = normalizeApplicationPath(app);
    if ("problem" in normalized) return null;
    kind = "path";
    key = normalized.path;
  }
  const hit = telo.overrides.find((o) => o.kind === kind && o.key === key);
  if (hit) return { version: hit.version, source: "telo.overrides" };
  return telo.version ? { version: telo.version, source: "telo.version" } : null;
}

// ---------------------------------------------------------------------------
// deploy:
// ---------------------------------------------------------------------------

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/** The control plane address in its one spelling, or the reason it has none. */
export function normalizeControlPlane(written: string): { url: string } | { problem: string } {
  let url: URL;
  try {
    url = new URL(written);
  } catch {
    return { problem: "is not a URL. Write the address, e.g. https://console.telo.cloud/acme" };
  }
  if (url.username !== "" || url.password !== "") return { problem: "carries credentials; a token is given at run time, never in the marker" };
  if (written.includes("?") || written.includes("#")) return { problem: "carries a query or fragment" };
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.test(url.hostname))) {
    return { problem: url.protocol === "http:" ? "is plain http, which is allowed only for a loopback host (localhost, *.localhost, 127.0.0.0/8, [::1])" : "must be an https URL" };
  }
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

export function readDeployBlock(raw: unknown, where: string, report: MarkerReport): DeploySettings | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    report("WORKSPACE_INVALID_VALUE", `${where}: 'deploy' must be a mapping holding 'controlPlane', 'project' and 'stages'.`, ["deploy"]);
    return undefined;
  }
  const block = raw as Record<string, unknown>;
  reportUnknownKeys(block, ["controlPlane", "project", "stages"], where, ["deploy"], report);
  const controlPlane = readControlPlane(block.controlPlane, where, ["deploy", "controlPlane"], report);
  const project = readProject(block.project, where, ["deploy", "project"], report);
  if (block.controlPlane === undefined || block.controlPlane === null) {
    report(
      "WORKSPACE_INVALID_VALUE",
      block.project !== undefined
        ? `${where}: 'deploy.project' has no 'deploy.controlPlane'. A project id means nothing without the control plane that holds it.`
        : `${where}: 'deploy' has no 'controlPlane'. Name the address deploys go to.`,
      ["deploy", block.project !== undefined ? "project" : "controlPlane"],
    );
  }
  const stages: Record<string, DeployStage> = {};
  if (block.stages !== undefined) {
    const map = block.stages;
    if (map === null || typeof map !== "object" || Array.isArray(map)) {
      report("WORKSPACE_INVALID_VALUE", `${where}: 'deploy.stages' must be a mapping from a stage name to { controlPlane?, project? }.`, ["deploy", "stages"]);
    } else {
      for (const [name, entry] of Object.entries(map)) {
        const at: (string | number)[] = ["deploy", "stages", name];
        if (!STAGE_NAME.test(name)) {
          report(
            "WORKSPACE_INVALID_VALUE",
            `${where}: stage name '${name}' is not a slug. Use lowercase letters, digits and '-', starting with a letter, at most 63 characters.`,
            at,
          );
          continue;
        }
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
          report("WORKSPACE_INVALID_VALUE", `${where}: 'deploy.stages.${name}' must be a mapping with 'controlPlane' and/or 'project'. A stage that differs in neither needs no entry.`, at);
          continue;
        }
        const stage = entry as Record<string, unknown>;
        reportUnknownKeys(stage, ["controlPlane", "project"], where, at, report);
        const cp = readControlPlane(stage.controlPlane, where, [...at, "controlPlane"], report);
        const pr = readProject(stage.project, where, [...at, "project"], report);
        if (stage.controlPlane === undefined && stage.project === undefined) {
          report("WORKSPACE_INVALID_VALUE", `${where}: 'deploy.stages.${name}' sets neither 'controlPlane' nor 'project', so it says nothing. Remove it or say how the stage differs.`, at);
          continue;
        }
        if (stage.controlPlane === undefined && block.controlPlane === undefined) continue;
        stages[name] = { ...(cp ? { controlPlane: cp } : {}), ...(pr ? { project: pr } : {}) };
      }
    }
  }
  if (!controlPlane) return undefined;
  return { controlPlane, ...(project ? { project } : {}), stages };
}

function readControlPlane(raw: unknown, where: string, at: (string | number)[], report: MarkerReport): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || raw === "") {
    report("WORKSPACE_INVALID_VALUE", `${where}: '${at.join(".")}' must be the control plane's address, an https URL.`, at);
    return undefined;
  }
  const normalized = normalizeControlPlane(raw);
  if ("problem" in normalized) {
    report("WORKSPACE_INVALID_VALUE", `${where}: '${at.join(".")}' (${raw}) ${normalized.problem}.`, at);
    return undefined;
  }
  return normalized.url;
}

function readProject(raw: unknown, where: string, at: (string | number)[], report: MarkerReport): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || !PROJECT_ID.test(raw)) {
    report(
      "WORKSPACE_INVALID_VALUE",
      `${where}: '${at.join(".")}' must be a project id as the control plane printed it (a short prefix, '_', then letters and digits, e.g. prj_7Qk2Ab3x). Do not write a project's name.`,
      at,
    );
    return undefined;
  }
  return raw;
}

/**
 * Where a stage deploys. `project` alone in a stage is another project on the
 * block's control plane; `controlPlane` alone never inherits the block's project.
 */
export function resolveDeployTarget(deploy: DeploySettings | undefined, stage?: string): DeployTarget | null {
  if (!deploy) return null;
  const mapped = stage === undefined ? undefined : deploy.stages[stage];
  if (!mapped) return { controlPlane: deploy.controlPlane, project: deploy.project ?? null, stageMapped: false };
  if (mapped.controlPlane !== undefined) {
    return { controlPlane: mapped.controlPlane, project: mapped.project ?? null, stageMapped: true };
  }
  return { controlPlane: deploy.controlPlane, project: mapped.project ?? deploy.project ?? null, stageMapped: true };
}

// ---------------------------------------------------------------------------
// The first deploy's write
// ---------------------------------------------------------------------------

export interface DeployMarkerEdit {
  /** The exact telo version, written as `telo: <version>` or at `telo.version`. */
  readonly telo?: string;
  readonly deploy?: {
    readonly controlPlane?: string;
    readonly project?: string;
    /** Writes into `deploy.stages.<name>` instead of the block. */
    readonly stage?: string;
  };
}

/**
 * The marker text with `telo:` / `deploy:` set. Edits are splices over the
 * scalar's span or inserted lines, so comments, order, quoting and every other
 * block stay byte for byte; a new `telo` goes first, a new `deploy` last. Text
 * of a marker that does not exist yet is `""`. Values are held to the reader's
 * own rules, so what is written reads back. A block the edit must extend that is
 * written in flow style (`deploy: { … }`) is refused rather than reformatted.
 */
export function editDeployMarker(text: string, edit: DeployMarkerEdit): string {
  if (edit.telo !== undefined && !EXACT_VERSION.test(edit.telo)) {
    throw new Error(`'${edit.telo}' is not an exact telo version.`);
  }
  const target = edit.deploy;
  if (target?.controlPlane !== undefined) {
    const n = normalizeControlPlane(target.controlPlane);
    if ("problem" in n) throw new Error(`Control plane '${target.controlPlane}' ${n.problem}.`);
  }
  if (target?.project !== undefined && !PROJECT_ID.test(target.project)) {
    throw new Error(`'${target.project}' is not a project id.`);
  }
  if (target?.stage !== undefined && !STAGE_NAME.test(target.stage)) {
    throw new Error(`'${target.stage}' is not a stage name.`);
  }

  let out = text;
  if (edit.telo !== undefined) {
    const doc = parseDocument(out);
    const existing = doc.get("telo", true);
    out = isMap(existing)
      ? setAtPath(out, ["telo", "version"], edit.telo, false)
      : setAtPath(out, ["telo"], edit.telo, true);
  }
  if (target) {
    const base = target.stage ? ["deploy", "stages", target.stage] : ["deploy"];
    if (target.controlPlane !== undefined) {
      out = setAtPath(out, [...base, "controlPlane"], (normalizeControlPlane(target.controlPlane) as { url: string }).url, false);
    }
    if (target.project !== undefined) out = setAtPath(out, [...base, "project"], target.project, false);
  }
  return out;
}

/** Set a plain scalar at `path`, creating the missing levels. `first` puts a new top-level key at the top. */
function setAtPath(text: string, path: readonly string[], value: string, first: boolean): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error(`The marker is not valid YAML: ${doc.errors[0]!.message}`);
  const root = doc.contents;
  if (root !== null && !isMap(root)) throw new Error("The marker must be a YAML mapping.");

  let node: unknown = root;
  let depth = 0;
  let indent = 0;
  let last: { range?: [number, number, number] } | undefined;
  while (depth < path.length && isMap(node)) {
    if (node.flow) throw new Error(`'${path.slice(0, depth).join(".") || "the marker"}' is written in flow style; add '${path[depth]}' to it by hand.`);
    const first0 = node.items[0]?.key as { range?: [number, number, number] } | undefined;
    indent = first0?.range ? columnOf(text, first0.range[0]) : 0;
    last = node as unknown as typeof last;
    const pair = node.items.find((item) => (item.key as { value?: unknown }).value === path[depth]);
    if (!pair) break;
    const child = pair.value;
    depth++;
    if (depth === path.length) {
      if (!isScalar(child) || !child.range) throw new Error(`'${path.join(".")}' is not a plain value; edit it by hand.`);
      return text.slice(0, child.range[0]) + value + text.slice(child.range[1]);
    }
    node = child;
    last = undefined;
    if (isMap(child)) continue;
    if (child === null || child === undefined || (isScalar(child) && child.value === null)) {
      throw new Error(`'${path.slice(0, depth).join(".")}' has no value to extend; edit it by hand.`);
    }
    throw new Error(`'${path.slice(0, depth).join(".")}' is not a mapping; edit it by hand.`);
  }

  const remaining = path.slice(depth);
  const lines = remaining.map((key, i) => `${" ".repeat(indent + 2 * i)}${key}:${i === remaining.length - 1 ? ` ${value}` : ""}`);
  const block = lines.join("\n") + "\n";
  const atRoot = depth === 0;
  if (atRoot && first) return block + (text.trim() === "" ? "" : (text.startsWith("\n") ? "" : "\n") + text);
  if (!last?.range) {
    const body = text.endsWith("\n") || text === "" ? text : `${text}\n`;
    return body + (body.trim() === "" ? "" : "\n") + block;
  }
  // After the line holding the last item of the mapping being extended.
  let end = last.range[1];
  while (end > last.range[0] && /\s/.test(text[end - 1]!)) end--;
  const eol = text.indexOf("\n", end);
  const at = eol === -1 ? text.length : eol + 1;
  const before = eol === -1 ? `${text}\n` : text.slice(0, at);
  return before + (atRoot ? "\n" : "") + block + text.slice(at);
}

function columnOf(text: string, offset: number): number {
  return offset - (text.lastIndexOf("\n", offset - 1) + 1);
}
