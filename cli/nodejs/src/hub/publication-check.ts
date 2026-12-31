/**
 * Whether a module has a release a hub would index, asked of its registry. A
 * registry that denies access says nothing about it; one that cannot answer is a
 * failure, never "unpublished".
 */
import { defaultTransportRegistry } from "@telorun/kernel";
import { registryReplyOf } from "@telorun/oci-client";
import semver from "semver";
import { isTemporaryFailure } from "../temporary-failure.js";
import type { RegistrationResult } from "./registration.js";

/** `null` for a ref to register; else what to report instead. A URL lists no
 *  versions, so the hub judges it. `denied` is told the status of a refusal. */
export async function publicationCheck(
  ref: string,
  signal: AbortSignal,
  denied: (status: number) => void,
): Promise<RegistrationResult | null> {
  if (!ref.startsWith("oci://")) return null;
  let versions: string[] | null;
  try {
    versions = await untilAborted(defaultTransportRegistry().listVersions(ref), signal);
  } catch (error) {
    signal.throwIfAborted();
    const status = denialStatus(error);
    if (status !== undefined) {
      denied(status);
      return { outcome: "unreadable", indexing: null, error: null };
    }
    return {
      outcome: "failed",
      indexing: null,
      error: {
        code: "registry_unavailable",
        message: error instanceof Error ? error.message : String(error),
        temporary: isTemporaryFailure(error),
      },
    };
  }
  const released = (versions ?? []).some((version) => semver.valid(version) !== null && semver.prerelease(version) === null);
  return released ? null : { outcome: "unpublished", indexing: null, error: null };
}

/** The status of the 401 or 403 the registry answered, along the cause chain. */
function denialStatus(error: unknown): number | undefined {
  for (let current = error, depth = 0; current instanceof Error && depth < 8; current = current.cause, depth++) {
    const reply = registryReplyOf(current);
    if (reply) return reply.status === 401 || reply.status === 403 ? reply.status : undefined;
  }
  return undefined;
}

/** `work`, given up on as `signal` aborts: a registry read takes no signal. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason as Error);
    signal.addEventListener("abort", onAbort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
