/** Why a telo release cannot be used for a deploy. */
export type DeployReleaseCode = "telo_release_unavailable" | "telo_version_unsupported" | "release_signature_invalid";

export class DeployReleaseError extends Error {
  constructor(
    readonly code: DeployReleaseCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "DeployReleaseError";
  }
}
