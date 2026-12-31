/** The codes `telo hub` reports, and part of every command that reads a hub key. */
export type HubErrorCode =
  | "ERR_HUB_UNRECOGNIZED"
  | "ERR_HUB_UNREACHABLE"
  | "ERR_HUB_SIGN_IN_UNSUPPORTED"
  | "ERR_HUB_API_KEY_INVALID"
  | "ERR_HUB_API_KEY_REFUSED";

/** A failure a `telo hub` command names. Its message never quotes a key. */
export class HubError extends Error {
  constructor(
    readonly code: HubErrorCode,
    message: string,
    /** Whether trying again later may succeed. */
    readonly temporary = false,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "HubError";
  }
}
