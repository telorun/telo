import type { ApplicationContract } from "@telorun/analyzer";
import path from "node:path";
import type { JsonDiagnostic } from "../logger.js";
import { findWorkspaceRoot } from "../workspace-marker.js";
import type { NeedsReport } from "../needs-report.js";

/**
 * The versioned machine contract `telo deploy build` and `telo deploy prepare` answer, spoken
 * between releases: the CLI asking and the release asked are rarely the same build. Normative:
 * `kernel/specs/deploy-contract.md`. Documents are open — a reader ignores members it does not
 * know — and a change a reader could not ignore is a new generation.
 */

/** The generations this release answers, and the CLI of it asks for. Generation 2: `build` takes a source
 *  tree and fetches the packages its lockfile fixes that are not installed. */
export const DEPLOY_CONTRACTS: readonly number[] = [1, 2];

/** The telo version that first answered a generation, named to whoever asks a release older than every common one. */
export const DEPLOY_CONTRACT_SINCE: Readonly<Record<number, string>> = { 1: "0.143.0", 2: "0.144.0" };

/** The release's lowest supported telo: what answers the oldest generation this CLI speaks. */
export function lowestSupportedTelo(): string {
  return DEPLOY_CONTRACT_SINCE[Math.min(...DEPLOY_CONTRACTS)]!;
}

export type DeployRefusalCode =
  | "ERR_DEPLOY_SOURCE_TOO_LARGE"
  | "ERR_DEPLOY_IMPORT_UNPINNED"
  | "ERR_DEPLOY_CONTROLLER_NOT_PORTABLE";

/** A reason the application cannot be deployed that a correct application may still have. */
export interface DeployRefusal {
  readonly code: DeployRefusalCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface DeployApplication {
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
}

/** The application's declared inputs, as `telo module manifest --json` reports them. */
export type DeployInputs = Pick<ApplicationContract, "variables" | "secrets" | "ports">;

interface DeployDocument {
  /** The generation asked for. */
  readonly contract: number;
  /** The release answering. */
  readonly telo: string;
  /** False when any error diagnostic or refusal exists. */
  readonly ok: boolean;
  /** As `telo check -o json` reports them. */
  readonly diagnostics: readonly JsonDiagnostic[];
  readonly refusals: readonly DeployRefusal[];
}

/** A diagnostic of a place the tree does not hold: it names no file, line or column. */
export type UnplacedDiagnostic = Omit<JsonDiagnostic, "file" | "line" | "column">;

/** What `telo deploy build` answers. */
export interface DeployBuildDocument extends DeployDocument {
  readonly archive: {
    /** Absolute path of the archive, in the output directory. */
    readonly file: string;
    readonly digest: string;
    readonly bytes: number;
    readonly unpackedBytes: number;
    /** Entries of the archive, its index included. */
    readonly files: number;
  } | null;
  /** Null when the manifest is no application that loads. */
  readonly application: DeployApplication | null;
  readonly inputs: DeployInputs | null;
  readonly needs: NeedsReport | null;
  /** Absolute paths of every file read to make the archive. */
  readonly sources: readonly string[];
}

/** What `telo deploy prepare` answers. */
export interface DeployPrepareDocument extends Omit<DeployDocument, "diagnostics"> {
  readonly diagnostics: readonly (JsonDiagnostic | UnplacedDiagnostic)[];
}

/** `closure.json`, at the root of a prepared tree. */
export interface DeployClosure {
  readonly format: 1;
  readonly telo: string;
  readonly kernel: string;
  readonly platform: {
    readonly os: string;
    readonly arch: string;
    readonly libc: string | null;
    readonly abi: string;
  };
  /** What `telo run` is given: a path in the tree (`app/telo.yaml`), or the `oci://` reference. */
  readonly entry: string;
  readonly application: DeployApplication;
  readonly inputs: DeployInputs;
  readonly needs: NeedsReport;
  readonly warnings: readonly JsonDiagnostic[];
}

/** One document's findings, gathered as the work finds them. */
export class DeployFindings {
  readonly diagnostics: JsonDiagnostic[] = [];
  readonly refusals: DeployRefusal[] = [];

  get ok(): boolean {
    return this.refusals.length === 0 && this.diagnostics.every((diagnostic) => diagnostic.severity !== "error");
  }

  /** A failure no diagnostic of the analysis names, at a manifest. */
  error(file: string, message: string, code?: string): void {
    this.diagnostics.push({ file, line: 1, column: 1, severity: "error", ...(code ? { code } : {}), message });
  }

  /** Once for each reason, however many applications of the closure reach it. */
  refuse(refusal: DeployRefusal): void {
    if (!this.refusals.some((held) => held.message === refusal.message)) this.refusals.push(refusal);
  }
}

/** The tree a document's diagnostics are placed in: the workspace of `entry` when it lies in one, else its directory. */
export function treeRootOf(entry: string): string {
  const directory = path.dirname(path.resolve(entry));
  return findWorkspaceRoot(directory) ?? directory;
}

/**
 * Each diagnostic with a `file` that is a `/`-separated path relative to `root`, never absolute and never holding
 * `..`: one reported outside the tree (a cached module, a URL) is placed at `entry` instead, line 1 column 1.
 */
export function inTree(diagnostics: readonly JsonDiagnostic[], root: string, entry: string): JsonDiagnostic[] {
  const relative = (file: string): string | undefined => (file.includes("://") ? undefined : treeRelative(root, file));
  const home = relative(entry) ?? path.basename(entry);
  return diagnostics.map((diagnostic) => {
    const file = relative(diagnostic.file);
    return file === undefined ? { ...diagnostic, file: home, line: 1, column: 1 } : { ...diagnostic, file };
  });
}

/**
 * Each diagnostic with a `file` that is a `/`-separated path relative to `root`, never absolute and never holding
 * `..`; one reported outside the tree (a cached module, a URL, a pinned reference) keeps its message and loses
 * its place.
 */
export function withinTree(diagnostics: readonly JsonDiagnostic[], root: string): (JsonDiagnostic | UnplacedDiagnostic)[] {
  return diagnostics.map((diagnostic) => {
    const found = diagnostic.file.includes("://") ? undefined : treeRelative(root, diagnostic.file);
    if (found !== undefined) return { ...diagnostic, file: found };
    const unplaced: Record<string, unknown> = { ...diagnostic };
    delete unplaced.file;
    delete unplaced.line;
    delete unplaced.column;
    return unplaced as UnplacedDiagnostic;
  });
}

function treeRelative(root: string, file: string): string | undefined {
  const found = path.relative(root, path.resolve(file));
  if (found === "" || found === ".." || found.startsWith(`..${path.sep}`) || path.isAbsolute(found)) return undefined;
  return found.split(path.sep).join("/");
}
