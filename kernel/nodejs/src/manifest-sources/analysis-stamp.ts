import type { LoadedGraph } from "@telorun/analyzer";
import { createHash } from "crypto";
import { statSync } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { fileURLToPath } from "url";
import type { Logger } from "@telorun/sdk";
import { publishCacheFile } from "../cache-entries.js";
import {
  readCacheKeyVersion,
  readCheckoutFingerprint,
  readKernelVersion,
  reportUndeterminableVersion,
} from "../runtime-versions.js";

/**
 * Hash-keyed analysis cache under `.telo/cache/analysis/`: one content entry per
 * verdict, named by the analysis signature — a digest of every reachable file's
 * identity and bytes under specific `@telorun/kernel` and `@telorun/analyzer`
 * versions (in a source checkout, a fingerprint of the linked Telo packages'
 * code too). Its presence says that exact set passed `analyzer.analyzeErrors`,
 * so the next `kernel.load` computing the same signature skips the
 * per-resource validation walk.
 *
 * Named by the signature rather than by the entry, because a verdict is a fact
 * about content: an entry's later edit is another entry, never a rewrite of this
 * one, so the kernels of one shared cache — several apps, a test suite spawning
 * one per manifest — record verdicts side by side with no read-modify-write, and
 * a stamp in use never changes beneath a reader.
 *
 * NOT under `manifests/`, which holds cached module manifests keyed by transport.
 * A verdict about an entry is not a manifest; filing it there made the directory
 * mean two things.
 */

const KERNEL_VERSION = readKernelVersion();
const ANALYZER_VERSION = readCacheKeyVersion("@telorun/analyzer");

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

/** Where the verdict for `signature` lives: `<analysisDir>/<signature>`. */
function stampPath(analysisDir: string, signature: string): string {
  return path.join(analysisDir, signature);
}

/** Whether a verdict for `signature` is recorded. A pre-workspace-anchor
 *  `.telo/manifests/.validated.json` and an entry-keyed stamp of an earlier
 *  kernel are never looked at: neither is named by a signature. */
export async function hasAnalysisStamp(
  signature: string,
  analysisDir: string,
  log?: Logger,
): Promise<boolean> {
  if (!analysisCacheKeyable(log)) return false;
  try {
    return (await fs.stat(stampPath(analysisDir, signature))).isFile();
  } catch {
    return false;
  }
}

/** Record the verdict for `signature`, so the next `kernel.load` computing it
 *  skips the per-resource validation walk. A verdict already recorded is left
 *  alone. */
export async function writeAnalysisStamp(
  signature: string,
  analysisDir: string,
  log?: Logger,
): Promise<void> {
  if (!analysisCacheKeyable(log)) return;
  if (await hasAnalysisStamp(signature, analysisDir)) return;
  await fs.mkdir(analysisDir, { recursive: true });
  await publishCacheFile(stampPath(analysisDir, signature), "");
}
