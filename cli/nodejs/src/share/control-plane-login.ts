import { normalizeAddress } from "@telorun/deploy-protocol";

import { loginToControlPlane } from "../deploy/control-plane-sign-in.js";
import type { DeployAccess } from "../deploy/control-plane-connection.js";
import { problemOf } from "../deploy/deploy-report.js";
import { outErrLine } from "../output.js";
import { showSignInEvent } from "../sign-in/sign-in-session.js";
import { signInLine } from "../deploy/control-plane-sign-in.js";
import { ShareRefusal } from "./share-refusal.js";

/**
 * The login `telo auth login <address>` runs, over the control plane's `oauth` way alone: the URL to
 * open or the code to enter on stderr, Ctrl-C cancelling. A failure is reported as `telo auth login`
 * reports it, as a {@link ShareRefusal} carrying that code and message.
 */
export async function loginAtTerminal(address: string, access: DeployAccess): Promise<void> {
  const controller = new AbortController();
  const onInterrupt = (): void => controller.abort(new Error("login cancelled"));
  process.once("SIGINT", onInterrupt);
  try {
    const status = await loginToControlPlane(normalizeAddress(address), {
      access,
      prompts: null,
      oauthOnly: true,
      // Sharing takes an account beside whatever this machine deploys with.
      replacesDeployToken: false,
      onEvent: showSignInEvent,
      signal: controller.signal,
    });
    outErrLine(signInLine(status));
  } catch (error) {
    const problem = problemOf(error);
    if (problem === undefined) throw error;
    throw new ShareRefusal(problem.code, problem.message);
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}
