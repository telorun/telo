import type { Logger } from "@telorun/sdk";

/**
 * Report that something could not be stored under a cache root judged writable
 * (`kernel/specs/runtime-seam.md` §9): the warning `TELO_CACHE_WRITE_FAILED`,
 * through `log`, else the process's warning channel. Never a failure of whoever
 * wrote: `what` names the content that is missing from the cache, `instead` what
 * the run goes on with. `TELO_CACHE_DIR` is named as the repair of a cause the
 * operating system gave.
 */
export function reportCacheWriteFailure(
  failure: { readonly cacheRoot: string; readonly what: string; readonly instead: string; readonly cause: unknown },
  log: Logger | undefined,
): void {
  const { cacheRoot, what, instead, cause } = failure;
  const reason = cause instanceof Error ? cause.message : String(cause);
  const fromSystem = typeof (cause as NodeJS.ErrnoException | undefined)?.syscall === "string";
  const message =
    `${what} could not be stored under the cache ${cacheRoot}: ${reason}. ${instead}` +
    (fromSystem ? " Set TELO_CACHE_DIR to a directory that can be written." : "");
  if (log) log.warn(message, { "telo.diagnostic.code": "TELO_CACHE_WRITE_FAILED", "telo.cache.dir": cacheRoot });
  else process.emitWarning(message, { code: "TELO_CACHE_WRITE_FAILED" });
}
