import { discover } from "../../../control-plane/discovery";

/**
 * Where the `/v1` routes of a control plane's runner protocol are, and the
 * audience a sign-in token for them is asked for: its discovery's `runner`
 * (`/runner/v1/…`) and its address.
 */
export interface RunnerAddress {
  /** Routes are `<base>/v1/…`. */
  base: string;
  audience: string;
}

const resolved = new Map<string, RunnerAddress>();

/** Throws, saying why, when the address answers no discovery of a control
 *  plane that serves editor sessions. */
export async function resolveRunnerAddress(address: string, fetchImpl: typeof fetch = fetch): Promise<RunnerAddress> {
  const known = resolved.get(address);
  if (known) return known;
  let answer: Awaited<ReturnType<typeof discover>>;
  try {
    answer = await discover(address, fetchImpl);
  } catch (err) {
    throw new Error(`Couldn't reach ${address}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (answer.kind !== "control-plane") {
    throw new Error(`${address} is not a server Studio can sign in to and run on.`);
  }
  const { runner } = answer.controlPlane;
  if (!runner || !runner.endsWith("/v1/")) {
    throw new Error(`${answer.controlPlane.name} (${address}) runs no workspaces from Studio.`);
  }
  const found = { base: runner.slice(0, -"/v1/".length), audience: address };
  resolved.set(address, found);
  return found;
}

/** Hold `address` as resolved to `found`, as a discovery would (tests). */
export function rememberRunnerAddress(address: string, found: RunnerAddress): void {
  resolved.set(address, found);
}

/** Forget what was resolved (tests). */
export function forgetResolvedRunnerAddresses(): void {
  resolved.clear();
}
