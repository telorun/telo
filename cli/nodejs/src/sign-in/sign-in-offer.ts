import type { RunnerCredentialRequest } from "@telorun/share-tunnel";

import { InputInterrupted, processInterrupts, readAnswerLine, type PromptInput, type PromptInterrupts } from "../application-input-prompt.js";
import { output, type Output } from "../output.js";
import { personIsAtTerminal, type TerminalStreams } from "../person-at-terminal.js";
import type { SignInCredentialAnswer, SignInCredentialProvider } from "../share/control-plane-credentials.js";

/** Asks the person at the terminal whether to sign in now. */
export interface SignInOffer {
  /** `message` is why the stored sign-in does not do, when it is more than absent. */
  accept(address: string, message: string | undefined): Promise<boolean>;
}

/** The offer a command makes, or `undefined` when nobody is at the terminal
 *  (stdin and stderr are not both TTYs, or `--no-input`): then nothing is asked. */
export function terminalSignInOffer(
  streams: TerminalStreams & { stdin: PromptInput },
  out: Output = output(),
  interrupts: PromptInterrupts = processInterrupts,
): SignInOffer | undefined {
  if (!personIsAtTerminal(streams)) return undefined;
  return {
    async accept(address, message) {
      if (message !== undefined) out.errLine(message);
      out.errPrompt(`Sign in to ${address} now? [Y/n] `);
      let answer: string | null;
      try {
        answer = await readAnswerLine(streams.stdin, false, interrupts);
      } catch (error) {
        if (error instanceof InputInterrupted) return false;
        throw error;
      }
      if (answer === null) {
        out.errLine();
        return false;
      }
      return /^\s*(y(es)?)?\s*$/i.test(answer);
    },
  };
}

/**
 * `credentials`, except that a sign-in-required answer is first offered a login: accepted, `login`
 * runs the control plane's `oauth` way as `telo auth login <address>` does and the request is asked
 * again, so the command carries on as signed in. Declined, or with no `offer`, the answer stands.
 * `login` rejects with its own failure. For requests made before the application starts: once it
 * runs, stdin is its own.
 */
export function offeringSignIn(
  credentials: SignInCredentialProvider,
  address: string,
  login: () => Promise<void>,
  offer: SignInOffer | undefined,
): SignInCredentialProvider {
  if (offer === undefined) return credentials;
  let declined = false;
  return {
    async credential(request: RunnerCredentialRequest): Promise<SignInCredentialAnswer> {
      const answer = await credentials.credential(request);
      if (answer.outcome !== "sign-in-required" || declined) return answer;
      if (!(await offer.accept(address, answer.message))) {
        declined = true;
        return answer;
      }
      await login();
      return credentials.credential(request);
    },
  };
}
