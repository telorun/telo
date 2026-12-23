import { type InvokeContext, InvokeError, type ResourceContext, getRefIdentity } from "@telorun/sdk";
import type { OperationInputs, OperationName, OperationOutput, TabEntry } from "./operation-contract.js";
import { ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED } from "./playwright-error.js";

/**
 * `Playwright.Host` in code — where browsers run. Normative text:
 * `modules/playwright/docs/host-contract.md`.
 */

/** The contract generation a host answers from `abi()`. */
export const PLAYWRIGHT_HOST_ABI = "playwright_host-1";

/** `Playwright.SessionOptions` as a caller wrote it: every member optional. */
export interface SessionOptions {
  viewport?: { width: number | bigint; height: number | bigint };
  userAgent?: string;
  locale?: string;
  timeZone?: string;
  extraHeaders?: Record<string, string>;
  replay?: boolean;
}

export interface PerformRequest<O extends OperationName = OperationName> {
  session: string;
  operation: O;
  /** Everything the kind takes but `session` and `replay`, typed as its contract types it. */
  inputs: OperationInputs<O>;
  /** Of a journaled operation: whether it is recorded and replayed. Default true. */
  replay?: boolean;
}

export interface PlaywrightHost {
  /** The generation of this contract the host implements. */
  abi(): string;
  /** Open `session`, minted by the caller. Repeating it with equal options answers the
   *  same session. */
  open(request: { session: string; options: SessionOptions }, ctx: InvokeContext): Promise<{ tabs: TabEntry[] }>;
  close(request: { session: string }, ctx: InvokeContext): Promise<void>;
  perform<O extends OperationName>(request: PerformRequest<O>, ctx: InvokeContext): Promise<OperationOutput<O>>;
}

function hasHostMethods(value: unknown): value is Omit<PlaywrightHost, "abi"> & { abi?: unknown } {
  const host = value as Partial<PlaywrightHost> | undefined;
  return typeof host?.open === "function" && typeof host.close === "function" && typeof host.perform === "function";
}

/**
 * The host at a `Playwright.Host` slot. One implementing no generation of the
 * contract, or another than this module reads, is refused by name with
 * `ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED`.
 */
export function resolvePlaywrightHost(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
): PlaywrightHost {
  const host = ctx.resolveRef(value, hasHostMethods, describe, "Playwright.Host");
  const answered: unknown = typeof host.abi === "function" ? host.abi() : null;
  if (answered === PLAYWRIGHT_HOST_ABI) return host as PlaywrightHost;
  const abi = typeof answered === "string" ? answered : null;
  const identity = getRefIdentity(host);
  const named = identity ? `${identity.kind} "${identity.name}"` : "the referenced resource";
  throw new InvokeError(
    ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED,
    `${describe()}: the browser host ${named} answers the host contract ` +
      `${abi === null ? "of no generation (it has no abi())" : `'${abi}'`}, and this module reads only '${PLAYWRIGHT_HOST_ABI}'. ` +
      `Use a version of the host's module answering '${PLAYWRIGHT_HOST_ABI}'.`,
    { abi, supported: [PLAYWRIGHT_HOST_ABI] },
  );
}
