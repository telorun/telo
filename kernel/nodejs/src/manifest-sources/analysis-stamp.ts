import type { LoadedGraph } from "@telorun/analyzer";
import { createHash, randomUUID } from "crypto";
import { statSync } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { fileURLToPath } from "url";
import type { Logger } from "@telorun/sdk";
import {
  readCacheKeyVersion,
  readCheckoutFingerprint,
  readKernelVersion,
  reportUndeterminableVersion,
} from "../runtime-versions.js";

/**
 * Hash-keyed analysis cache: a tiny JSON sidecar under `.telo/cache/analysis/`
 * recording that an exact set of manifest bytes — under specific
 * `@telorun/kernel` and `@telorun/analyzer` package versions — passed
 * `analyzer.analyzeErrors`. The next `kernel.load` reads the sidecar
 * and, if signatures match, skips the per-resource validation walk.
 *
 * ONE STAMP PER ENTRY, in a directory keyed by a hash of the entry URL.
 * A single file holding a single signature was per-app only because every app
 * used to get its own `.telo` beside its manifest; once the cache root is shared
 * across a workspace, one file means each app overwrites the last — A stamps, B
 * misses and overwrites, forever. That is a permanent 100% miss with no error to
 * show for it, worst in the test suite, where a kernel is spawned per manifest
 * and the cache matters most.
 *
 * A DIRECTORY rather than several records in one file, because two kernels
 * loading different manifests concurrently would otherwise read-modify-write the
 * same JSON and lose each other's entry — and concurrent loads are the normal
 * case, not the exception.
 *
 * NOT under `manifests/`, which holds cached module manifests keyed by transport.
 * A verdict about an entry is not a manifest; filing it there made the directory
 * mean two things.
 */


/** File-format version of the analysis stamp envelope. Only bumped when
 *  the on-disk *layout* changes (new fields, restructured payload). The
 *  *semantic* invalidation — "did the analyzer's logic change?" — is
 *  handled by baking the resolved `@telorun/analyzer` / `@telorun/kernel`
 *  package versions into the signature itself, so any pnpm/npm install
 *  that bumps either package automatically invalidates every stamp on
 *  disk; in a source checkout, whose versions never move, a fingerprint of
 *  the linked Telo packages' code does the same on every edit. A
 *  hand-maintained integer for that purpose would silently mask
 *  newly-stricter validation until the next manifest edit. */
const ANALYSIS_STAMP_FORMAT_VERSION = 1;

const KERNEL_VERSION = readKernelVersion();
const ANALYZER_VERSION = readCacheKeyVersion("@telorun/analyzer");

export interface AnalysisStamp {
  version: number;
  signature: string;
}

/**
 * Whether this installation can key the analysis cache at all.
 *
 * A version neither side can determine is not a version both sides agree on:
 * keyed on a placeholder, one kernel's verdict is served to another. So an
 * undeterminable version disables the cache — every load re-analyses, which is
 * slower and correct — and says so once, through the caller's logger: every
 * kernel diagnostic goes through the logging pipeline, where a `LoggingHost`
 * can see it, rather than to a raw stream nothing is watching.
 */
function analysisCacheKeyable(log?: Logger): boolean {
  if (KERNEL_VERSION && ANALYZER_VERSION) return true;
  reportUndeterminableVersion("analysis", ["@telorun/kernel", "@telorun/analyzer"], (message) =>
    log?.error(message),
  );
  return false;
}

/** Hash every owner + partial file in `graph` together with the resolved
 *  `@telorun/kernel` and `@telorun/analyzer` versions into one content
 *  signature. Two loads of the same manifest set under the same package
 *  versions produce the same signature; any edit to any reachable file —
 *  any pnpm/npm install that bumps the kernel or analyzer, or in a checkout
 *  any edit to the linked Telo packages' code — flips it.
 *  This is what the kernel uses to decide whether the previous analyzer
 *  run's verdict still applies. */
export function computeAnalysisSignature(
  graph: LoadedGraph,
  options: { appKey?: string; entryUrl?: string } = {},
): string {
  // **Every signature covers the CONTENT of every reachable file.** What an
  // `appKey` changes is only how each file is IDENTIFIED, and it exists because
  // the ordinary identity — the file's absolute source URL — does not survive
  // being loaded from somewhere else: a packaged application unpacks at a
  // digest-keyed path that has nothing to do with where it was built, so every
  // start re-ran the whole validation walk, silently, a miss being the designed
  // quiet recovery.
  //
  // Identifying files relocatably rather than replacing the content hash with
  // the key is the whole point. A verdict keyed on the payload alone is a
  // verdict about the PAYLOAD while the load is from an unpacked TREE, and after
  // the first unpack nothing binds the two — a tree truncated by a full disk or
  // half-restored from a backup would hit the stamp and boot a manifest nothing
  // had validated.
  const { appKey, entryUrl } = options;
  const entryDir = appKey !== undefined && entryUrl ? directoryOf(entryUrl) : undefined;
  const entries: Array<[string, string]> = [];
  const fileEntries = (modules: LoadedGraph["modules"]) => {
    for (const [, mod] of modules) {
      for (const file of [mod.owner, ...mod.partials]) {
        const digest = createHash("sha256").update(file.text).digest("hex");
        entries.push([entryDir ? relocatableIdentity(file, entryDir) : file.source, digest]);
      }
    }
  };
  fileEntries(graph.modules);
  // A child application the entry runs is checked against what it declares, so
  // its files are part of what the verdict is about — and so is a source that
  // did not load, which a later load may find.
  for (const [fromFile, loads] of graph.applicationSources ?? []) {
    for (const [source, load] of loads) {
      if ("graph" in load) {
        fileEntries(load.graph.modules);
        continue;
      }
      const from = entryDir ? relocatableIdentity({ source: fromFile }, entryDir) : fromFile;
      entries.push([`application-source:${from}\0${source}`, `failed:${load.failure.error.message}`]);
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256")
    .update(
      JSON.stringify({
        kernel: KERNEL_VERSION,
        analyzer: ANALYZER_VERSION,
        checkout: readCheckoutFingerprint() ?? null,
        ...(appKey !== undefined ? { app: appKey } : {}),
        files: entries,
      }),
    )
    .digest("hex");
}

/**
 * A name for one file that is the same wherever the tree holding it sits.
 *
 * A remote module is named by the pinned ref it was requested as — content-
 * addressed already, and identical on both machines. A local file is named by
 * its path relative to the entry's own directory, which is a property of the
 * manifests rather than of the machine: a payload preserves those offsets
 * exactly so that relative imports keep resolving inside it.
 */
function relocatableIdentity(
  file: { source: string; requestedUrl?: string },
  entryDir: string,
): string {
  const requested = file.requestedUrl;
  if (requested && /^[a-z][a-z0-9+.-]*:/i.test(requested) && !requested.startsWith("file:")) {
    return requested;
  }
  const local = localPathOf(file.source);
  if (!local) return file.source;
  return path.relative(entryDir, local).split(path.sep).join("/");
}

function directoryOf(entryUrl: string): string | undefined {
  const local = localPathOf(entryUrl);
  if (!local) return undefined;
  try {
    return statSync(local).isDirectory() ? local : path.dirname(local);
  } catch {
    return path.dirname(local);
  }
}

/** An on-disk path for a loader source URL, or `undefined` for a remote one. */
function localPathOf(source: string): string | undefined {
  if (source.startsWith("file://")) return fileURLToPath(source);
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? undefined : source;
}

/** Where one entry's stamp lives: `<analysisDir>/<hash of entry URL>.json`.
 *
 *  Keyed by the entry URL rather than by its directory, because two manifests in
 *  one directory (an app and its test harness) are two entries with two verdicts,
 *  and a shared cache root makes the directory a far weaker discriminator than it
 *  used to be. */
function stampPath(analysisDir: string, entryUrl: string): string {
  const id = createHash("sha256").update(entryUrl).digest("hex").slice(0, 32);
  return path.join(analysisDir, `${id}.json`);
}

/** Read the stamped analysis verdict for `entryUrl`, or `undefined` when
 *  missing / unreadable / format-mismatched. The `version` field is the
 *  on-disk *format* version; semantic invalidation flows through the
 *  signature (which embeds package versions). A future format change bumps
 *  `version` so older kernels reading a newer stamp (or vice versa) discard
 *  rather than misparse.
 *
 *  A pre-workspace-anchor `.telo/manifests/.validated.json` is simply never
 *  looked at: it is a file where this layout wants a directory, so neither
 *  version of the kernel can misread the other's. */
export async function readAnalysisStamp(
  entryUrl: string,
  analysisDir: string,
  log?: Logger,
): Promise<AnalysisStamp | undefined> {
  if (!analysisCacheKeyable(log)) return undefined;
  try {
    const text = await fs.readFile(stampPath(analysisDir, entryUrl), "utf-8");
    const parsed = JSON.parse(text) as Partial<AnalysisStamp>;
    if (
      parsed?.version === ANALYSIS_STAMP_FORMAT_VERSION &&
      typeof parsed?.signature === "string"
    ) {
      return parsed as AnalysisStamp;
    }
  } catch {
    // missing / unreadable / unparseable — treat as cache miss
  }
  return undefined;
}

/** Persist the analysis verdict so the next `kernel.load` can skip the
 *  per-resource validation walk when the manifest set is unchanged.
 *  Idempotent; safe to call after every successful load. */
export async function writeAnalysisStamp(
  entryUrl: string,
  signature: string,
  analysisDir: string,
  log?: Logger,
): Promise<void> {
  if (!analysisCacheKeyable(log)) return;
  const stamp: AnalysisStamp = {
    version: ANALYSIS_STAMP_FORMAT_VERSION,
    signature,
  };
  const target = stampPath(analysisDir, entryUrl);
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Temp file + rename, as the controller-source cache does. Two kernels loading
  // the SAME entry concurrently — the normal case for a shared root, where a test
  // suite runs many manifests at once — would otherwise interleave writes to one
  // path. A torn stamp is read as a miss rather than as a wrong verdict, so the
  // cost is a silent re-validation, but rename makes it unrepresentable for the
  // price of one syscall.
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(stamp), "utf-8");
  await fs.rename(tmp, target);
}
