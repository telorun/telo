/**
 * What a hub says about a sign-in: whether it takes keys, and whose a key is.
 */
import { HubClient, type HubAccess } from "./hub-client.js";
import { HubError } from "./hub-error.js";
import { HubRequestFailure } from "./hub-request-failure.js";

const HUB_PROBE_TIMEOUT_MS = 10_000;

/** Refuses a hub that announces no API key sign-in. */
export async function requireHubSignIn(hub: HubClient, signal?: AbortSignal): Promise<void> {
  const discovery = await asHubError(hub.discover({ ...(signal ? { signal } : {}) }));
  if (!discovery.signIn.includes("api-key")) {
    throw new HubError(
      "ERR_HUB_SIGN_IN_UNSUPPORTED",
      `${hub.address} announces no sign-in this telo can use. Registering there still works, anonymously or with TELO_HUB_API_KEY.`,
    );
  }
}

/** Whose `key` is at this hub, as the hub says now. */
export async function confirmHubKey(hub: HubClient, key: string, signal?: AbortSignal): Promise<HubAccess> {
  return asHubError(hub.getAccess(key, { ...(signal ? { signal } : {}) }));
}

/** Whether `address` answers as a hub: what a command given the wrong address asks. */
export async function answersAsHub(address: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await new HubClient(address, { timeoutMs: HUB_PROBE_TIMEOUT_MS }).discover({ ...(signal ? { signal } : {}) });
    return true;
  } catch (error) {
    // Not known to be a hub; the caller reports its own failure.
    if (error instanceof HubRequestFailure) return false;
    throw error;
  }
}

async function asHubError<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (!(error instanceof HubRequestFailure)) throw error;
    const code =
      error.failure === "refused"
        ? "ERR_HUB_API_KEY_REFUSED"
        : error.failure === "unexpected"
          ? "ERR_HUB_UNRECOGNIZED"
          : "ERR_HUB_UNREACHABLE";
    throw new HubError(code, error.message, error.temporary, { cause: error });
  }
}
