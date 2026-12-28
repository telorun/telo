import { flattenForAnalyzer, type PlatformTarget } from "@telorun/analyzer";
import {
  Kernel,
  LocalFileSource,
  LocalManifestCacheSource,
  TELO_RUNTIME_VERSION,
  defaultTransportRegistry,
  prepareControllers,
  resolveEntryDir,
  writeManifestCache,
  type RuntimeDiagnostic,
} from "@telorun/kernel";
import { NOOP_LOGGER, type Logger as KernelLogger } from "@telorun/sdk";
import * as fs from "node:fs";
import * as path from "node:path";
import { collectControllerJobs } from "../commands/install.js";
import { writeNestedOriginDigests } from "../bundle/nested-origin-digests.js";
import { stageLocalSources } from "../bundle/stage-local-sources.js";
import { describeGaps, warmModuleLayers } from "../bundle/warm-layers.js";
import { displaySourcePath, resolveLocationParts, type Logger } from "../logger.js";
import { applicationReference, localPathOf, type ApplicationClosure } from "../package/application-closure.js";
import { instantiatedKinds } from "../package/portability.js";
import { checkApplication, type CheckedApplication } from "./deploy-application.js";
import { DeployFindings, withinTree, type DeployClosure, type DeployPrepareDocument } from "./deploy-contract.js";

/** Names of a prepared tree, below its root. */
export const CLOSURE_CACHE = "cache";
export const CLOSURE_APP = "app";
export const CLOSURE_FILE = "closure.json";

export interface PrepareClosureOptions {
  /** What is prepared: an unpacked archive's manifest (absolute, in `<output>/app`), or a pinned `oci://` reference. */
  readonly entry: string;
  readonly platform: PlatformTarget & { os: string; arch: string; abi: string };
  /** The tree's root, at the path it will be mounted at to run. */
  readonly output: string;
  /** The generation asked for. */
  readonly contract: number;
  readonly log: Logger;
  readonly report: (message: string) => void;
}

/**
 * Turn an unpacked archive, or a published application, into a tree a kernel runs from with no
 * network and nothing to write: every manifest, every layer the target platform loads, the files
 * `sources:` blocks stage and every cache a start would fill, for the application and each
 * application it runs. No module code is run.
 */
export async function prepareClosure(options: PrepareClosureOptions): Promise<DeployPrepareDocument> {
  const { entry, output, log, report } = options;
  const findings = new DeployFindings();
  const document = (): DeployPrepareDocument => ({
    contract: options.contract,
    telo: TELO_RUNTIME_VERSION,
    ok: findings.ok,
    diagnostics: withinTree(findings.diagnostics, path.join(output, CLOSURE_APP)),
    refusals: findings.refusals,
  });
  const cacheRoot = path.join(output, CLOSURE_CACHE);
  fs.mkdirSync(cacheRoot, { recursive: true });

  report("checking");
  const checked = await checkApplication({ entryPath: entry, cacheRoot, cacheSealed: false }, findings, log, {
    cacheWrite: true,
  });
  if (!checked.closure || !findings.ok) return document();

  try {
    await warm(checked.closure, { ...options, cacheRoot }, findings);
    for (const application of [checked.closure.entry, ...checked.closure.children]) {
      const target = application === checked.closure.entry ? entry : applicationReference(application);
      report(`warming the analysis of ${displaySourcePath(target)}`);
      await warmAnalysis(target, cacheRoot, findings);
    }
  } catch (err) {
    const code = (err as { code?: unknown } | undefined)?.code;
    findings.error(
      displaySourcePath(entry),
      err instanceof Error ? err.message : String(err),
      typeof code === "string" ? code : undefined,
    );
  }
  // What only a check reads; a run never does.
  fs.rmSync(path.join(cacheRoot, "dependency-verdicts"), { recursive: true, force: true });
  if (findings.ok) writeClosureFile(checked, options, findings);
  return document();
}

async function warm(
  closure: ApplicationClosure,
  options: PrepareClosureOptions & { cacheRoot: string },
  findings: DeployFindings,
): Promise<void> {
  const { graph } = closure;
  const { entry, platform, cacheRoot, report } = options;
  const entryDir = resolveEntryDir(entry) ?? "";
  const manifestsDir = path.join(cacheRoot, "manifests");
  const shown = displaySourcePath(entry);

  await writeManifestCache(graph, entryDir, manifestsDir);
  await writeNestedOriginDigests(graph, manifestsDir);
  const warmed = await warmModuleLayers(graph, entryDir, manifestsDir, platform, cacheRoot, defaultTransportRegistry());
  if (warmed.gaps.length > 0) findings.error(shown, describeGaps(warmed.gaps));
  report(`materialized ${warmed.materialized} module layers`);

  const staged = await stageLocalSources(graph, platform);
  for (const failure of staged.failures) findings.error(shown, failure);
  for (const unpinned of staged.unpinned) {
    findings.error(shown, `${unpinned} has no pin, so it cannot be staged. Run \`telo release stage --pin\` to write one.`);
  }
  if (staged.staged > 0) report(`staged ${staged.staged} source files`);
  if (!findings.ok) return;

  // What importing each bundle would write beside it, written now; a kind nothing declares is never loaded.
  const manifests = [closure.entry, ...closure.children].flatMap((application) => flattenForAnalyzer(application));
  const jobs = collectControllerJobs(manifests);
  const unwritten: string[] = [];
  const prepared = await prepareControllers(
    jobs.map((job) => ({
      purls: job.purls,
      baseUri: job.baseUri,
      artifact: warmed.artifacts.get(job.baseUri),
      libraries: warmed.libraries.get(job.baseUri),
    })),
    { cacheRoot, platform, log: warningsTo(unwritten) },
  );
  for (const warning of new Set(unwritten)) findings.error(shown, warning);
  const used = instantiatedKinds(manifests);
  prepared.forEach(({ ready, reasons }, index) => {
    if (ready.length > 0) return;
    const job = jobs[index]!;
    const kinds = job.definitions.filter((definition) => used.has(definition.name));
    if (kinds.length === 0) return;
    findings.error(
      shown,
      `${kinds.map((kind) => kind.name).join(", ")} has no controller a run on ${platform.os}/${platform.arch} could load:\n` +
        reasons.map(({ purl, reason }) => `  ${purl}\n    ${reason}`).join("\n"),
    );
  });
}

/** The kernel's own load, stopped before anything is created: it writes the verdict, the parses, the validators and the emitted expressions a start reads. */
async function warmAnalysis(target: string, cacheRoot: string, findings: DeployFindings): Promise<void> {
  const kernel = new Kernel({
    sources: [new LocalFileSource(), new LocalManifestCacheSource(resolveEntryDir(target) ?? "", path.join(cacheRoot, "manifests"))],
    // Standard output holds the document and nothing else.
    stdout: process.stderr,
  });
  try {
    await kernel.load(target, { analyzeOnly: true, cacheDir: cacheRoot });
  } catch (err) {
    const attached = (err as { diagnostics?: RuntimeDiagnostic[] } | undefined)?.diagnostics;
    if (!attached?.length) throw err;
    const graph = kernel.getLoadedGraph();
    for (const diagnostic of attached) {
      const { origin, message } = diagnostic;
      const at = graph && origin ? resolveLocationParts(graph, { message, range: origin.range, data: origin }, target) : undefined;
      findings.diagnostics.push({
        ...(at ?? { file: displaySourcePath(target), line: 1, column: 1 }),
        severity: "error",
        ...(diagnostic.code ? { code: diagnostic.code } : {}),
        ...(diagnostic.rule ? { rule: diagnostic.rule } : {}),
        message,
      });
    }
  }
}

function writeClosureFile(checked: CheckedApplication, options: PrepareClosureOptions, findings: DeployFindings): void {
  const { entry, platform, output } = options;
  const local = !entry.startsWith("oci://");
  const closure: DeployClosure = {
    format: 1,
    telo: TELO_RUNTIME_VERSION,
    kernel: "node",
    platform: { os: platform.os, arch: platform.arch, libc: platform.libc ?? null, abi: platform.abi },
    entry: local
      ? path.relative(output, localPathOf(checked.closure!.entry.rootSource)!).split(path.sep).join("/")
      : entry,
    application: checked.application!,
    inputs: checked.inputs!,
    needs: checked.needs!,
    warnings: findings.diagnostics.filter((diagnostic) => diagnostic.severity !== "error"),
  };
  fs.writeFileSync(path.join(output, CLOSURE_FILE), `${JSON.stringify(closure, null, 2)}\n`);
}

/** A logger keeping what it is warned of; the rest of what a preparation logs is progress. */
function warningsTo(warnings: string[]): KernelLogger {
  const warn: KernelLogger["warn"] = (message, attributes, options) => {
    const error = options?.error;
    const where = attributes && typeof attributes === "object" ? Object.values(attributes).join(" ") : "";
    warnings.push([message, where, error instanceof Error ? error.message : ""].filter(Boolean).join(": "));
  };
  const logger: KernelLogger = { ...NOOP_LOGGER, warn, error: warn, with: () => logger };
  return logger;
}
