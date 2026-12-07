import { isModuleKind, readModuleSources, type LoadedModule } from "@telorun/analyzer";
import {
  APP_ROOT,
  ArchiveError,
  packArchive,
  type ArchiveBounds,
  type ArchiveIndex,
  type ArchiveFile,
} from "@telorun/application-archive";
import { TELO_RUNTIME_VERSION, resolveEntryDir } from "@telorun/kernel";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { readModuleArtifacts } from "../bundle/warm-layers.js";
import { displaySourcePath, type Logger } from "../logger.js";
import { resolveManifestInput } from "../manifest-input.js";
import { localPathOf, type ApplicationClosure } from "../package/application-closure.js";
import { ApplicationFilesError, collectApplicationFiles, type ApplicationFiles } from "../package/application-files.js";
import { checkApplication } from "./deploy-application.js";
import { LockedPackages } from "./locked-packages.js";
import { DeployFindings, inTree, treeRootOf, type DeployApplication, type DeployBuildDocument } from "./deploy-contract.js";
import { executableBit, type IsExecutable } from "./git-file-mode.js";

/** The archive's name in the output directory. */
export const ARCHIVE_FILE = "application.tar.gz";

export interface BuildArchiveOptions {
  /** Absolute path of the application's manifest, or of the directory holding it. */
  readonly manifest: string;
  /** An empty directory the archive is written to. */
  readonly output: string;
  /** The absolute root of the tree the manifest lies in: what diagnostics are placed against and a lockfile search stops at.
   *  Required from generation 2 on; generation 1 places them against the workspace root, else the manifest's directory. */
  readonly root?: string;
  /** The generation asked for: from 2 on, a package the tree's lockfile fixes and nothing installed is fetched. */
  readonly contract: number;
  readonly log: Logger;
  readonly report: (message: string) => void;
  readonly bounds?: Partial<ArchiveBounds>;
  readonly isExecutable?: IsExecutable;
}

/**
 * Check an application and pack it into an archive: the manifests of the application, of the
 * applications it runs and of every module reached by a relative import, the files they claim, and
 * their built controllers and browser entries. Nothing is packed once anything refuses it.
 */
export async function buildArchive(options: BuildArchiveOptions): Promise<DeployBuildDocument> {
  const { manifest, log, report } = options;
  const findings = new DeployFindings();
  if (options.contract >= 2 && options.root === undefined) throw new Error("generation 2 builds against a root.");
  const root = options.contract >= 2 ? path.resolve(options.root!) : treeRootOf(manifest);
  const document = (rest: Partial<DeployBuildDocument>): DeployBuildDocument => ({
    contract: options.contract,
    telo: TELO_RUNTIME_VERSION,
    ok: findings.ok,
    diagnostics: inTree(findings.diagnostics, root, manifestFile(manifest)),
    refusals: findings.refusals,
    archive: null,
    application: null,
    inputs: null,
    needs: null,
    sources: [],
    ...rest,
  });

  const input = await resolveManifestInput(manifest);
  if (input.packaged) {
    findings.error(displaySourcePath(manifest), "is a packaged application, which is deployed as it is. Name the manifest it was packaged from.");
    return document({});
  }
  report("checking");
  const checked = await checkApplication(input, findings, log, { cacheWrite: true });
  const read = { application: checked.application, inputs: checked.inputs, needs: checked.needs };
  if (!checked.closure || !checked.application || !findings.ok) return document(read);

  // Real, as the bundler names every file it reads: a symlinked temp directory (macOS) would split the two.
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-")));
  try {
    const packages = options.contract >= 2 ? new LockedPackages(path.join(scratch, "packages"), root) : undefined;
    const collected = await collect(checked.closure, scratch, packages, findings, report);
    if (!collected) return document(read);
    const packed = await pack(checked.closure, checked.application, collected, options, findings);
    return document({ ...read, archive: packed ?? null, sources: sourcesOf(collected, packages) });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The module files a pinned `sources:` entry fetches, which whoever prepares the archive stages. */
function stagedFromPins(module: LoadedModule): string[] {
  const { sources } = readModuleSources(module.owner.manifests.find((m) => m && isModuleKind(m.kind)));
  return sources.flatMap((source) =>
    source.entries.filter((entry) => entry.kind === "link" || entry.pin !== undefined).map((entry) => entry.path),
  );
}

/** What was read to make the archive: a fetched package is named by the lockfile fixing it, never by where it was laid out. */
function sourcesOf(collected: ApplicationFiles, packages: LockedPackages | undefined): string[] {
  if (!packages) return [...collected.sources];
  const store = packages.store + path.sep;
  return [...new Set([...collected.sources.filter((source) => !source.startsWith(store)), ...packages.read])].sort();
}

async function collect(
  closure: ApplicationClosure,
  scratch: string,
  packages: LockedPackages | undefined,
  findings: DeployFindings,
  report: (message: string) => void,
): Promise<ApplicationFiles | undefined> {
  const entryPath = localPathOf(closure.entry.rootSource)!;
  const entryDir = resolveEntryDir(entryPath)!;
  try {
    const { libraries } = readModuleArtifacts(closure.graph, entryDir, path.join(scratch, "manifests"));
    return await collectApplicationFiles({
      closure,
      entryPath,
      entryDir,
      libraries,
      buildCache: scratch,
      archive: true,
      ...(packages ? { packages } : {}),
      leftOut: ({ module }) => stagedFromPins(module),
      report,
    });
  } catch (err) {
    const at = err instanceof ApplicationFilesError ? err.manifestPath : entryPath;
    const cause = err instanceof ApplicationFilesError ? err.cause : err;
    const code = (cause as { code?: unknown } | undefined)?.code;
    findings.error(
      displaySourcePath(at),
      err instanceof Error ? err.message : String(err),
      typeof code === "string" ? code : undefined,
    );
    return undefined;
  }
}

async function pack(
  closure: ApplicationClosure,
  application: DeployApplication,
  collected: ApplicationFiles,
  options: BuildArchiveOptions,
  findings: DeployFindings,
): Promise<DeployBuildDocument["archive"] | undefined> {
  const isExecutable = options.isExecutable ?? executableBit();
  const file = path.join(options.output, ARCHIVE_FILE);
  const at = (relative: string): string => `${APP_ROOT}/${relative}`;
  const index: ArchiveIndex = {
    format: 1,
    builtBy: TELO_RUNTIME_VERSION,
    application: {
      name: application.name,
      ...(application.version === undefined ? {} : { version: application.version }),
    },
    entry: at(collected.entryRelative),
    modules: collected.modules.map(({ module, manifestRelative, owner }) => ({
      path: at(manifestRelative),
      name: owner.name ?? "",
      kind: module.owner.manifests.some((m) => m?.kind === "Telo.Application") ? "application" : "library",
    })),
  };
  try {
    const files = collected.files.map(({ path: relative, from, linked, content }): ArchiveFile =>
      from !== undefined
        ? {
            path: at(relative),
            executable: isExecutable(linked?.target ?? from),
            size: fs.statSync(from).size,
            open: () => fs.createReadStream(from),
          }
        : { path: at(relative), size: content!.length, open: () => Readable.from([content!]) },
    );
    const { stream, result } = packArchive({
      index,
      files,
      createHasher: () => createHash("sha256"),
      ...(options.bounds ? { bounds: options.bounds } : {}),
    });
    await pipeline(Readable.fromWeb(stream as import("node:stream/web").ReadableStream), fs.createWriteStream(file, { flags: "wx" }));
    const { digest, entries, unpackedBytes, compressedBytes } = await result;
    return { file, digest, bytes: compressedBytes, unpackedBytes, files: entries };
  } catch (err) {
    fs.rmSync(file, { force: true });
    if (!(err instanceof ArchiveError)) throw err;
    if (err.code === "archive_too_large") {
      findings.refuse({
        code: "ERR_DEPLOY_SOURCE_TOO_LARGE",
        message: `The application cannot be deployed: ${err.message}`,
        details: { limit: err.reason },
      });
    } else {
      findings.error(displaySourcePath(localPathOf(closure.entry.rootSource)!), err.message);
    }
    return undefined;
  }
}

/** The manifest the document is about: the one named, or the `telo.yaml` of the directory named. */
function manifestFile(manifest: string): string {
  return fs.existsSync(manifest) && fs.statSync(manifest).isDirectory() ? path.join(manifest, "telo.yaml") : manifest;
}
