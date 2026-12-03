export type ReleaseSignatureErrorCode = "release_signature_invalid" | "release_older";

/** `release_signature_invalid`: the release cannot be trusted. `release_older`: it is older than what runs. */
export class ReleaseSignatureError extends Error {
  readonly code: ReleaseSignatureErrorCode;

  constructor(code: ReleaseSignatureErrorCode, message: string) {
    super(message);
    this.name = "ReleaseSignatureError";
    this.code = code;
  }
}

export function invalid(message: string): ReleaseSignatureError {
  return new ReleaseSignatureError("release_signature_invalid", message);
}
