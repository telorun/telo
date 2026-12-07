import { TELO_RUNTIME_VERSION } from "@telorun/kernel";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_CLI_ENV } from "../app-cli-switch.js";
import { EXIT_REFUSED } from "../exit-status.js";
import { isCarrierEntry } from "../package/carrier-entry.js";
import { runningAsBinary } from "../package/carrier.js";
import { DEPLOY_CONTRACTS, treeRootOf, type DeployBuildDocument } from "./deploy-contract.js";
import { obtainRelease, type ObtainReleaseOptions, type ObtainedRelease } from "./obtain-release.js";
import { githubReleases, mirroredReleases, type ReleaseMirror } from "./release-places.js";

export interface BuildWithReleaseOptions {
  /** Absolute path of the application's manifest. */
  readonly manifest: string;
  /** The exact telo version that builds it. */
  readonly telo: string;
  /** An empty directory of the caller's the archive is written to. */
  readonly output: string;
  /** The control plane's copy of telo's releases, where it has one. */
  readonly mirror?: ReleaseMirror;
  /** One line of human progress. */
  readonly report?: (message: string) => void;
  readonly signal?: AbortSignal;
  /** How a release is found and what it is verified against, beyond the defaults. */
  readonly obtain?: Omit<ObtainReleaseOptions, "version" | "report">;
  /** The telo running, and how to run it again. */
  readonly running?: RunningTelo;
}

export interface RunningTelo {
  readonly version: string;
  readonly invocation: () => { command: string; args: readonly string[]; env?: Readonly<Record<string, string>> };
}

export interface ReleaseBuild {
  readonly document: DeployBuildDocument;
  /** Absolute path of the archive; null when the application was refused. */
  readonly archive: string | null;
  /** The deploy contract generation it was built by. */
  readonly contract: number;
}

/**
 * Check and build an application with one release of telo — this one, run again, when it is that
 * release; otherwise the release's own signed executable.
 */
export async function buildWithRelease(options: BuildWithReleaseOptions): Promise<ReleaseBuild> {
  const { manifest, telo, output, report = () => {} } = options;
  const release = await releaseToRun(options, report);
  const { status, stdout } = await runRelease(
    release,
    ["deploy", "build", manifest, "--contract", String(release.contract), ...(release.contract >= 2 ? ["--root", treeRootOf(manifest)] : []), "--output", output],
    report,
    options.signal,
  );
  const document = readDocument(stdout, status, telo, release.contract);
  const file = document.archive?.file;
  if (file !== undefined && (path.dirname(path.resolve(file)) !== path.resolve(output) || !fs.existsSync(file))) {
    throw new Error(`telo ${telo} says it wrote the archive '${file}', which is not a file of '${output}'.`);
  }
  return { document, archive: file ?? null, contract: release.contract };
}

type Invocation = Pick<ObtainedRelease, "command" | "args" | "contract"> & { env?: Readonly<Record<string, string>> };

async function releaseToRun(options: BuildWithReleaseOptions, report: (message: string) => void): Promise<Invocation> {
  const running = options.running ?? thisTelo();
  // A build made while a version is pending is `X+unreleased`, which is no release: the numbers
  // matching, the release is still fetched.
  if (running.version === options.telo) return { ...running.invocation(), contract: Math.max(...DEPLOY_CONTRACTS) };
  return obtainRelease({
    places: [...(options.mirror ? [mirroredReleases(options.mirror)] : []), githubReleases()],
    ...options.obtain,
    version: options.telo,
    report,
  });
}

/** The telo this process is, and the command that starts it again. */
export function thisTelo(): RunningTelo {
  return { version: TELO_RUNTIME_VERSION, invocation: selfInvocation };
}

/** An npm install and a checkout are a script the running Node starts; a standalone binary is the
 *  command, told to be the CLI in case it carries an application. */
export function selfInvocation(): { command: string; args: readonly string[]; env?: Readonly<Record<string, string>> } {
  if (runningAsBinary()) {
    if (!isCarrierEntry()) throw new Error("this executable is not telo's own, so it cannot run its telo again.");
    return { command: process.execPath, args: [], env: { [APP_CLI_ENV]: "1" } };
  }
  return { command: process.execPath, args: [ownBin()] };
}

function ownBin(): string {
  for (let dir = path.dirname(fileURLToPath(import.meta.url)); ; dir = path.dirname(dir)) {
    const bin = path.join(dir, "bin", "telo.mjs");
    if (fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(bin)) {
      // The entry this process started from when it is one of this package's (a checkout run from its
      // TypeScript source has no built one), else the built entry.
      const started = process.argv[1] ? path.resolve(process.argv[1]) : undefined;
      return started && path.dirname(started) === path.join(dir, "bin") && fs.existsSync(started) ? started : bin;
    }
    if (path.dirname(dir) === dir) throw new Error("this telo cannot find its own program to run it again.");
  }
}

/** What belongs to the asking CLI and to a host, never to a release building an archive. */
const WITHHELD = /^TELO_(DEPLOY|HOST|NEED)_/i;

function childEnvironment(added: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !WITHHELD.test(name))),
    ...added,
  };
}

/** Far past any document; a release that writes without end is stopped. */
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;

function runRelease(
  release: Invocation,
  args: readonly string[],
  report: (message: string) => void,
  signal: AbortSignal | undefined,
): Promise<{ status: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(release.command, [...release.args, ...args], {
      env: childEnvironment(release.env),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...(signal ? { signal } : {}),
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let excess = false;
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= MAX_DOCUMENT_BYTES) chunks.push(chunk);
      else if (!excess) {
        excess = true;
        child.kill();
      }
    });
    let line = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      const lines = (line + text).split("\n");
      line = lines.pop()!;
      for (const complete of lines) report(complete);
    });
    child.on("error", (err) => reject(signal?.aborted ? (signal.reason ?? err) : new Error(`${release.command} could not be started: ${err.message}`, { cause: err })));
    child.on("close", (code, killed) => {
      if (line) report(line);
      if (excess) reject(new Error(`${release.command} wrote more than ${MAX_DOCUMENT_BYTES} bytes.`));
      else if (code === null) reject(new Error(`${release.command} was ended by ${killed}.`));
      else resolve({ status: code, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

/** The document a release answered, held to the contract's shape as far as this CLI acts on it. */
function readDocument(stdout: string, status: number, telo: string, contract: number): DeployBuildDocument {
  if (status === EXIT_REFUSED) throw new Error(`telo ${telo} refused to be asked for deploy contract ${contract}; what it printed says why.`);
  let document: unknown;
  try {
    document = JSON.parse(stdout);
  } catch {
    throw new Error(`telo ${telo} ended with status ${status} and answered no deploy document; what it printed says why.`);
  }
  const read = document as Partial<DeployBuildDocument> | null;
  const whole =
    read !== null &&
    typeof read === "object" &&
    read.contract === contract &&
    typeof read.ok === "boolean" &&
    read.ok === (status === 0) &&
    Array.isArray(read.diagnostics) &&
    Array.isArray(read.refusals) &&
    Array.isArray(read.sources) &&
    (read.archive === null
      ? !read.ok
      : typeof read.archive?.file === "string" && typeof read.archive.digest === "string" && read.ok);
  if (!whole) throw new Error(`telo ${telo} ended with status ${status} and a deploy document of another shape than contract ${contract}.`);
  return document as DeployBuildDocument;
}
