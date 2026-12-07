import { invoke } from "@tauri-apps/api/core";

import { IdentityProviderUnavailableError, type RunnerTokenAnswer, type RunnerTokenHolder } from "./runner-token";

/** What a shell token command (`control_plane_sign_in`, `control_plane_token`) answers. */
type ShellTokenAnswer =
  | { status: "token"; accessToken: string; expiresIn: number }
  | { status: "proofRequired"; tokenEndpoint: string; nonce?: string | null }
  | { status: "reauthorizing"; tokenEndpoint: string; nonce?: string | null };

/** A shell command's refusal, by the code it rejected with. */
export class ShellCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ShellCommandError";
  }
}

/** The shell codes that mean the issuer could not be reached: retryable, and shown. */
const UNREACHABLE = new Set(["identity_provider_unreachable", "control_plane_unreachable"]);

/**
 * A token holder that is a desktop shell command. The webview signs a proof
 * for the token endpoint the shell names (with the nonce it hands back), and
 * the shell sends the token request with that proof — refreshing a grant it
 * keeps, or redeeming a code it authorized — and answers the access token
 * only. No refresh token crosses into the webview.
 */
export function shellTokenHolder(command: string, args: (resource: string) => Record<string, unknown>): RunnerTokenHolder {
  return {
    async exchange(resource, proof): Promise<RunnerTokenAnswer> {
      let answer: ShellTokenAnswer;
      try {
        answer = await invoke<ShellTokenAnswer>(command, { ...args(resource), proof });
      } catch (err) {
        throw shellError(err);
      }
      if (answer.status === "token") {
        return { kind: "token", accessToken: answer.accessToken, expiresIn: answer.expiresIn };
      }
      return {
        kind: answer.status === "reauthorizing" ? "reauthorizing" : "proof",
        tokenEndpoint: answer.tokenEndpoint,
        ...(answer.nonce ? { nonce: answer.nonce } : {}),
      };
    },
  };
}

/** A shell command's rejection as an error carrying its code. */
export function shellError(err: unknown): Error {
  if (typeof err === "object" && err !== null) {
    const { code, message } = err as { code?: unknown; message?: unknown };
    if (typeof code === "string" && typeof message === "string") {
      return UNREACHABLE.has(code) ? new IdentityProviderUnavailableError(message) : new ShellCommandError(code, message);
    }
  }
  return err instanceof Error ? err : new Error(String(err));
}
