import { formatRuntimeFailure, type RuntimeFailure } from "@telorun/sdk";
import * as path from "path";
import { fileURLToPath } from "url";
import type { ReportedTest } from "./suite-result.js";

/** GitHub keeps this many error annotations per step and drops the rest silently. */
export const ANNOTATIONS_PER_STEP = 10;
/** The longest annotation message, in bytes, before it is cut. */
export const ANNOTATION_MESSAGE_MAX_BYTES = 4 * 1024;
export const ANNOTATION_TRUNCATED = "… (truncated; full output in the job log)";
export const ANNOTATION_OVERFLOW = "More tests failed than GitHub annotates in one step; see the job summary";

export function escapeCommandProperty(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export function escapeCommandMessage(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** Cuts on a line boundary so that the text and the closing line fit `maxBytes`. */
export function truncateMessage(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const room = maxBytes - Buffer.byteLength(`\n${ANNOTATION_TRUNCATED}`);
  const kept: string[] = [];
  let used = 0;
  for (const line of text.split("\n")) {
    const size = Buffer.byteLength(line) + (kept.length ? 1 : 0);
    if (used + size > room) break;
    kept.push(line);
    used += size;
  }
  if (kept.length === 0) {
    // A first line longer than the whole budget is cut by characters.
    let first = "";
    for (const char of text.split("\n")[0]!) {
      if (Buffer.byteLength(first + char) > room) break;
      first += char;
    }
    kept.push(first);
  }
  return `${kept.join("\n")}\n${ANNOTATION_TRUNCATED}`;
}

/** Paths of a CI job's checkout; sources outside the workspace are shown absolute. */
export class Workspace {
  readonly #root: string | undefined;

  constructor(root: string | undefined) {
    this.#root = root ? path.resolve(root) : undefined;
  }

  /** The POSIX path of `absolute` relative to the workspace, or `undefined` outside it. */
  relative(absolute: string): string | undefined {
    if (!this.#root) return undefined;
    const rel = path.relative(this.#root, absolute);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
    return rel.split(path.sep).join("/");
  }

  /** A failure's source (a `file://` URL) as the job shows it. */
  display = (source: string): string => {
    const absolute = source.startsWith("file://") ? fileURLToPath(source) : source;
    return this.relative(absolute) ?? absolute;
  };
}

function firstLocated(failure: RuntimeFailure): RuntimeFailure["location"] {
  if (failure.location) return failure.location;
  for (const nested of failure.diagnostics ?? []) {
    const found = firstLocated(nested);
    if (found) return found;
  }
  return undefined;
}

/** One `::error` workflow command for a failed test. */
export function annotationFor(test: ReportedTest, workspace: Workspace): string {
  const failure = test.failure!;
  const located = firstLocated(failure);
  const locatedFile =
    located && located.source.startsWith("file://") ? workspace.relative(fileURLToPath(located.source)) : undefined;
  const file = locatedFile ?? workspace.relative(test.file);
  const properties: string[] = [];
  if (file !== undefined) properties.push(`file=${escapeCommandProperty(file)}`);
  if (locatedFile !== undefined) {
    properties.push(`line=${located!.line}`, `col=${located!.column}`);
  }
  properties.push(`title=${escapeCommandProperty(test.name)}`);
  const message = truncateMessage(
    formatRuntimeFailure(failure, workspace.display).replace(/\n$/, ""),
    ANNOTATION_MESSAGE_MAX_BYTES,
  );
  return `::error ${properties.join(",")}::${escapeCommandMessage(message)}`;
}
