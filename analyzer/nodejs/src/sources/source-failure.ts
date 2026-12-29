/** Why a manifest source could not hand over a module, from one closed set. A
 *  source names the kind; the import-failure step words it, so every transport
 *  reports a failure in the same sentence whatever its own error said. */
export type SourceFailureKind = "not-found" | "not-a-module" | "unreadable" | "refused" | "unreachable";

/** Why the bytes of a manifest are no text (`manifestTextOf`): `value` is the
 *  byte (`invalid-utf-8`) or the character (`control-character`) found, at a
 *  1-based `line` and `column`, the column in UTF-16 units and not counting a
 *  leading byte order mark. A UTF-16 file has none of the three. */
export interface ManifestTextProblem {
  problem: "utf-16" | "invalid-utf-8" | "control-character";
  value?: number;
  line?: number;
  column?: number;
}

/**
 * The failure a `ManifestSource` throws when it cannot read what it was asked
 * for. `location` is the canonical URL it was asked for (`file://`, `oci://`,
 * `https://`), never an OS path; `status` is the HTTP status a `refused` reply
 * carried, and `askedOf` the addresses the source asked, in order, where they are
 * not the location's own host. The transport's own error is kept as `cause` and nowhere else. An
 * integrity or pin mismatch is not a source failure.
 */
export class ManifestSourceFailure extends Error {
  readonly sourceFailure: SourceFailureKind;
  readonly location: string;
  readonly status?: number;
  readonly askedOf?: readonly string[];
  /** Why the content is no text; only an `unreadable` failure carries one. */
  readonly textProblem?: ManifestTextProblem;

  constructor(
    sourceFailure: SourceFailureKind,
    location: string,
    options: {
      status?: number;
      askedOf?: readonly string[];
      textProblem?: ManifestTextProblem;
      cause?: unknown;
    } = {},
  ) {
    if (options.textProblem !== undefined && sourceFailure !== "unreadable") {
      throw new TypeError(`A '${sourceFailure}' source failure carries no textProblem; only 'unreadable' does.`);
    }
    super(
      sourceFailureSentence({
        sourceFailure,
        location,
        status: options.status,
        askedOf: options.askedOf,
        textProblem: options.textProblem,
      }),
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "ManifestSourceFailure";
    this.sourceFailure = sourceFailure;
    this.location = location;
    if (options.status !== undefined) this.status = options.status;
    if (options.askedOf !== undefined) this.askedOf = options.askedOf;
    if (options.textProblem !== undefined) this.textProblem = options.textProblem;
  }
}

/** The sentence a source failure is reported with, after
 *  `Cannot resolve import '<alias>' → '<source>': `. */
export function sourceFailureSentence(failure: {
  sourceFailure: SourceFailureKind;
  location: string;
  status?: number;
  askedOf?: readonly string[];
  textProblem?: ManifestTextProblem;
}): string {
  const loc = failure.askedOf?.length
    ? `${failure.location} (asked of ${failure.askedOf.join(", then ")})`
    : failure.location;
  switch (failure.sourceFailure) {
    case "not-found":
      return `nothing exists at ${loc}.`;
    case "not-a-module":
      return `${loc} is not a module: it holds no telo.yaml.`;
    case "unreadable":
      return failure.textProblem
        ? `${loc} exists but cannot be read: ${textProblemReason(failure.textProblem)}`
        : `${loc} exists but cannot be read.`;
    case "refused":
      return `the host refused the request for ${loc} (HTTP ${failure.status ?? "error"}).`;
    case "unreachable":
      return `${loc} cannot be reached: no connection to its host could be made.`;
  }
}

/** The clause an `unreadable` sentence ends with for content that is no text. */
function textProblemReason({ problem, value = 0, line, column }: ManifestTextProblem): string {
  const hex = (digits: number) => value.toString(16).toUpperCase().padStart(digits, "0");
  switch (problem) {
    case "utf-16":
      return "it starts with a UTF-16 byte order mark, and a manifest is UTF-8 text; save the file as UTF-8.";
    case "invalid-utf-8":
      return (
        `the byte 0x${hex(2)} at line ${line}, column ${column} is not UTF-8, and a manifest is UTF-8 text; ` +
        "save the file as UTF-8, or name the manifest if this is another file."
      );
    case "control-character":
      return (
        `it holds the control character U+${hex(4)} at line ${line}, column ${column}, which no manifest may hold; ` +
        "write it as an escape in a double-quoted value, or name the manifest if this is another file."
      );
  }
}

/** The source failure `error` is, read off its `sourceFailure` member — a value
 *  crossing a package boundary may come from another copy of this module. */
export function sourceFailureOf(error: unknown): ManifestSourceFailure | undefined {
  if (!(error instanceof Error)) return undefined;
  const kind = (error as { sourceFailure?: unknown }).sourceFailure;
  const location = (error as { location?: unknown }).location;
  return isSourceFailureKind(kind) && typeof location === "string"
    ? (error as ManifestSourceFailure)
    : undefined;
}

function isSourceFailureKind(value: unknown): value is SourceFailureKind {
  return (
    value === "not-found" ||
    value === "not-a-module" ||
    value === "unreadable" ||
    value === "refused" ||
    value === "unreachable"
  );
}

/** A filesystem read's failure, by the errno code the host reported: a path
 *  that does not exist (or runs through a file) is `not-found`, anything else
 *  `unreadable`. Browser-safe: the caller supplies the error and the URL. */
export function fileSourceFailure(error: unknown, location: string): ManifestSourceFailure {
  const code = (error as { code?: unknown } | undefined)?.code;
  return new ManifestSourceFailure(
    code === "ENOENT" || code === "ENOTDIR" ? "not-found" : "unreadable",
    location,
    { cause: error },
  );
}

/** A request answered with a non-2xx status: `not-found` for 404, else
 *  `refused`, carrying the status. */
export function httpSourceFailure(status: number, location: string, cause?: unknown): ManifestSourceFailure {
  return status === 404
    ? new ManifestSourceFailure("not-found", location, { cause })
    : new ManifestSourceFailure("refused", location, { status, cause });
}
