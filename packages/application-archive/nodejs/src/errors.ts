/** The three refusals an archive meets; `reason` names the rule in a stable kebab-case word. */
export type ArchiveErrorCode = "archive_malformed" | "archive_digest_mismatch" | "archive_too_large";

export class ArchiveError extends Error {
  readonly code: ArchiveErrorCode;
  readonly reason: string;

  constructor(code: ArchiveErrorCode, reason: string, message: string) {
    super(message);
    this.name = "ArchiveError";
    this.code = code;
    this.reason = reason;
  }
}

export function malformed(reason: string, message: string): ArchiveError {
  return new ArchiveError("archive_malformed", reason, message);
}

export function tooLarge(reason: string, message: string): ArchiveError {
  return new ArchiveError("archive_too_large", reason, message);
}
