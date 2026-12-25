import {
  Loader,
  flattenForAnalyzer,
  modulesRead,
  type LoadedGraph,
  type PlatformTarget,
} from "@telorun/analyzer";
import {
  Kernel,
  LocalFileSource,
  LocalManifestCacheSource,
  createArchiveReader,
  defaultTransportRegistry,
  readOwnerManifest,
  resolveEntryDir,
  writeManifestCache,
  type OwnerManifest,
  type SiblingLibraryMap,
} from "@telorun/kernel";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { derivationRoot } from "../bill-of-materials/derivation-root.js";
import {
  describeUnattributed,
  recordSubjectOf,
} from "../bundle/module-bill-of-materials.js";
import { findModuleDoc } from "../commands/manifest-imports.js";
import { readFilesPatterns } from "../bundle/manifest-text.js";
import { readSources, stagedEntriesOf } from "../bundle/staged-files.js";
import { storedLayerDirectory } from "@telorun/kernel";
import { defaultCustomTags } from "@telorun/templating";
import { parseAllDocuments } from "yaml";
import { packagedModuleRecord } from "./local-module-record.js";
import { MODULE_LICENSE_FILE, selectFiles } from "../bundle/select-files.js";
import { BILL_OF_MATERIALS_FILE } from "@telorun/analyzer";
import { cliVersion } from "../distribution-versions.js";
import { stageModule } from "../release/stage.js";
import { writeNestedOriginDigests } from "../bundle/nested-origin-digests.js";
import { describeGaps, warmModuleLayers } from "../bundle/warm-layers.js";
import {
  APP_PREFIX,
  CACHE_PREFIX,
  PAYLOAD_INDEX,
  analysisKeyFor,
  directoryEntries,
  moduleSourceOf,
  packPayload,
  type AppIndex,
  type AppModuleRecord,
} from "./app-payload.js";
import { loadChildApplications, localPathOf, type ApplicationClosure } from "./application-closure.js";
import { collectApplicationFiles, localModulesOf, writeApplicationFiles } from "./application-files.js";
import { describeRefusals, unportableKinds } from "./portability.js";

/**
 * Assemble everything a packaged application needs, for one platform.
 *
 * **The payload is a pure function of the closure**: the tar's framing is pinned
 * by the kernel's own writer and nothing here records when it ran, so packaging
 * the same application twice produces the same bytes and the same digest — which
 * is what lets a rebuilt-but-unchanged binary reuse the unpack directory already
 * on the machine instead of leaving a second copy of the same tree behind. A
 * build timestamp in the index would be one field that quietly undoes that.
 *
 * Three things distinguish this from `telo install`, and all three are the same
 * fact: a packaged app has no lazy path. The warm must be complete (which
 * `telo install` now enforces for everyone), every local module must be carried
 * BUILT rather than as source (nothing compiles on the target machine, and the
 * payload has no bundler to compile with), and the analysis verdict must be
 * keyed by something that survives being unpacked somewhere else.
 */

export interface PackageBuildOptions {
  readonly manifestPath: string;
  readonly platform: PlatformTarget;
  /** One line per step, on stderr through the caller's seam. */
  readonly report: (message: string) => void;
  /** Set for a desktop app: its identity, which the index records, and the
   *  helper to carry in the payload under `name` when the platform's bundle
   *  keeps it there. */
  readonly desktop?: {
    readonly identifier: string;
    readonly helper?: { readonly file: string; readonly name: string };
  };
}

export interface PackageBuildResult {
  readonly payload: Buffer;
  readonly index: AppIndex;
}

export async function buildAppPayload(options: PackageBuildOptions): Promise<PackageBuildResult> {
  const { platform, report } = options;
  const entryPath = path.resolve(process.cwd(), options.manifestPath);
  const entryDir = resolveEntryDir(entryPath);
  if (!entryDir) throw new Error(`${options.manifestPath} is not a local manifest`);

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "telo-package-"));
  try {
    const loader = new Loader([new LocalFileSource(), ...defaultTransportRegistry().sources()]);
    const entryGraph = await loader.loadGraph(entryPath, { desugarImports: true, migrate: true });
    const closure = await loadChildApplications(loader, entryGraph, options.manifestPath);
    const graph = closure.graph;
    // Only the entry's own application is packaged; a child's is not the root.
    const manifests = flattenForAnalyzer(entryGraph);

    const application = manifests.find((manifest) => manifest.kind === "Telo.Application");
    if (!application) {
      throw new Error(
        `${options.manifestPath} declares no Telo.Application. A library is imported, never packaged — ` +
          `package the application that imports it.`,
      );
    }

    const refusals = unportableKinds([
      ...manifests,
      ...closure.children.flatMap((child) => flattenForAnalyzer(child)),
    ]);
    if (refusals.length > 0) throw new Error(describeRefusals(refusals));

    const cacheRoot = path.join(staging, CACHE_PREFIX);
    const manifestsDir = path.join(cacheRoot, "manifests");
    fs.mkdirSync(manifestsDir, { recursive: true });
    await writeManifestCache(graph, entryDir, manifestsDir);
    await writeNestedOriginDigests(graph, manifestsDir);

    const warmed = await warmModuleLayers(graph, entryDir, manifestsDir, platform, cacheRoot, defaultTransportRegistry());
    if (warmed.gaps.length > 0) throw new Error(describeGaps(warmed.gaps));
    report(`materialized ${warmed.materialized} module layer${warmed.materialized === 1 ? "" : "s"}`);

    const appRoot = path.join(staging, APP_PREFIX);
    const local = await stageLocalModules({
      closure,
      warmed,
      appRoot,
      entryPath,
      platform,
      cacheRoot,
      report,
    });

    // The analysis verdict, warmed under the key the packaged app will ask with.
    // Runs against the source tree rather than the staged copy: the stamp's key
    // and signature are the payload's, so where the load happened does not enter
    // into it, and the validators it compiles are keyed by schema content.
    const entries = [
      ...directoryEntries(appRoot, APP_PREFIX),
      ...directoryEntries(cacheRoot, CACHE_PREFIX),
    ];
    const analysisKey = analysisKeyFor(entries);
    await warmAnalysis(entryPath, entryDir, cacheRoot, manifestsDir, analysisKey, report);

    const metadata = (application.metadata ?? {}) as Record<string, unknown>;
    const index: AppIndex = {
      format: 1,
      app: {
        name: typeof metadata.name === "string" ? metadata.name : "app",
        ...(typeof metadata.version === "string" ? { version: metadata.version } : {}),
      },
      entry: local.entryRelative ? `${APP_PREFIX}/${local.entryRelative}` : APP_PREFIX,
      platform: {
        os: platform.os ?? "unknown",
        arch: platform.arch ?? "unknown",
        ...(platform.libc ? { libc: platform.libc } : {}),
        ...(platform.abi ? { abi: platform.abi } : {}),
      },
      telo: cliVersion() ?? "unversioned",
      analysisKey,
      ...(options.desktop ? { desktopHost: { identifier: options.desktop.identifier } } : {}),
      modules: local.modules,
    };
    const helper = options.desktop?.helper;

    const payload = await packPayload([
      { name: PAYLOAD_INDEX, content: `${JSON.stringify(index, null, 2)}\n` },
      ...directoryEntries(appRoot, APP_PREFIX),
      ...directoryEntries(cacheRoot, CACHE_PREFIX),
      // Always executable: a payload unpacks to a mode the entry names, and the helper is run.
      ...(helper ? [{ name: helper.name, content: fs.readFileSync(helper.file), executable: true }] : []),
    ]);
    return { payload, index };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** The analysis walk, warmed into the payload's cache under the payload's own
 *  key. `analyzeOnly` stops before instantiation, so no application code runs
 *  and no port is bound. */
async function warmAnalysis(
  entryPath: string,
  entryDir: string,
  cacheRoot: string,
  manifestsDir: string,
  analysisKey: string,
  report: (message: string) => void,
): Promise<void> {
  const kernel = new Kernel({
    sources: [new LocalFileSource(), new LocalManifestCacheSource(entryDir, manifestsDir)],
  });
  await kernel.load(entryPath, { analyzeOnly: true, cacheDir: cacheRoot, analysisKey });
  report("warmed the analysis verdict");
}

interface LocalStaging {
  readonly entryRelative: string;
  readonly modules: AppModuleRecord[];
}

/**
 * Bring every LOCAL module in the closure into the payload, built
 * (`application-files.ts`), with its `sources:` staged for the platform and its
 * record made from the builds and staging above.
 */
async function stageLocalModules(options: {
  closure: ApplicationClosure;
  warmed: { libraries: Map<string, SiblingLibraryMap> };
  appRoot: string;
  entryPath: string;
  platform: PlatformTarget;
  cacheRoot: string;
  report: (message: string) => void;
}): Promise<LocalStaging> {
  const { closure, warmed, appRoot, entryPath, platform, cacheRoot, report } = options;
  const entryDir = resolveEntryDir(entryPath) ?? path.dirname(entryPath);

  const records: AppModuleRecord[] = [];
  for (const module of modulesRead(closure.graph).values()) {
    if (localPathOf(module.owner.source)) continue;
    records.push({
      source: module.owner.requestedUrl ?? module.owner.source,
      delivery: "artifact",
    });
  }

  // Every `sources:` entry first, so a native file or a platform-qualified
  // controller is at its pin before anything copies it.
  const { locals, relative } = localModulesOf(closure, entryDir);
  const archives = createArchiveReader();
  for (const { module, dir, manifestPath } of locals) {
    if (!hasSources(readOwnerManifest(module.owner.text))) continue;
    const result = await stageModule({ key: relative(dir) || ".", dir, manifestPath }, { pin: false, archives });
    if (result.failures.length > 0) {
      const failure = result.failures[0];
      throw new Error(
        `could not stage ${failure.source}/${failure.path} of ${relative(dir) || "the application"}: ${failure.message}`,
      );
    }
  }

  const collected = await collectApplicationFiles({
    closure,
    entryPath,
    entryDir,
    libraries: warmed.libraries,
    buildCache: cacheRoot,
    platform,
    report,
  });
  writeApplicationFiles(appRoot, collected.files);

  const localManifests = [
    entryPath,
    ...locals.map((local) => local.manifestPath).filter((file) => file !== entryPath),
  ];
  for (const { module, dir, manifestPath, manifestRelative, label, owner, claims, browser, codeBundles } of collected.modules) {
    // The record is built from the builds and staging above, for this payload's platform.
    const moduleDoc = findModuleDoc(parseAllDocuments(module.owner.text, { customTags: defaultCustomTags() }));
    const sources = readSources(moduleDoc?.toJSON(), dir);
    const staged = stagedEntriesOf(sources);
    const record = await packagedModuleRecord({
      subject: recordSubjectOf(moduleDoc?.toJSON()),
      claims,
      selected: [
        ...new Set([
          ...selectFiles(dir, readFilesPatterns(module.owner.text), { links: true }),
          ...(fs.existsSync(path.join(dir, MODULE_LICENSE_FILE)) ? [MODULE_LICENSE_FILE] : []),
          ...sources.flatMap((source) => source.notices),
          ...staged.keys(),
        ]),
      ].sort(),
      assetPatterns: owner.assetPatterns,
      native: owner.native.entries,
      sources,
      bundles: [...browser.bundles, ...codeBundles],
      beside: browser.beside,
      platform,
      publishRoot: path.dirname(derivationRoot(manifestPath, entryDir, localManifests) ?? manifestPath),
    });
    for (const line of describeUnattributed(record.unattributed)) report(`sbom ${label}: ${line}`);
    const stored = path.join(storedLayerDirectory(cacheRoot, record.layer.blob), BILL_OF_MATERIALS_FILE);
    fs.mkdirSync(path.dirname(stored), { recursive: true });
    fs.writeFileSync(stored, record.text);

    records.push({
      source: moduleSourceOf(manifestRelative),
      ...(owner.name ? { name: owner.name } : {}),
      ...(owner.version ? { version: owner.version } : {}),
      delivery: "local",
      layers: [record.layer],
    });
  }

  return { entryRelative: collected.entryRelative, modules: records };
}

function hasSources(owner: OwnerManifest): boolean {
  return (owner as unknown as { sources?: unknown }).sources !== undefined;
}
