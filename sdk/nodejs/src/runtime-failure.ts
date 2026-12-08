/**
 * The failure that ended a child manifest started through `ctx.runtime.run`, as
 * plain data (`RuntimeRun.failure`, the protocol's `Runtime.Exited.failure`),
 * and the one rendering of it: the text a refused child writes to its stderr.
 *
 * The kernel writes the child's stderr with {@link formatRuntimeFailure} over the
 * same tree it hands the caller, so the text and the structure cannot disagree,
 * and every other reader (a test report, a CI annotation) renders it through the
 * same function rather than holding a renderer of its own.
 */

/** A place in a written manifest: `source` its URL, `line` and `column` 1-based. */
export interface RuntimeFailureLocation {
  source: string;
  line: number;
  column: number;
}

/**
 * One failure: the failure itself at the root, each entry of `diagnostics` one
 * it carries (a load's analysis findings, a nested context's own failures).
 * `location` is present only where the rendering writes a position — a failure
 * located in a written manifest.
 */
export interface RuntimeFailure {
  code?: string;
  message: string;
  details?: string;
  location?: RuntimeFailureLocation;
  diagnostics?: RuntimeFailure[];
}

/** How a location's `source` is written: the caller's choice (relative to the
 *  working directory, to a CI workspace), since the tree carries only the URL. */
export type RuntimeFailureSourceDisplay = (source: string) => string;

/**
 * The child stderr text for `failure` (`kernel/specs/controller-protocol.md`
 * §9.2): the root's message as written, then each diagnostic as
 * `[<CODE>] <first message line>` two spaces in — its further message lines and
 * `details` two spaces further, its own diagnostics likewise — each located entry
 * preceded by `<source>:<line>:<column>` and two spaces, `source` written through
 * `display`. Ends with a newline.
 */
export function formatRuntimeFailure(
  failure: RuntimeFailure,
  display: RuntimeFailureSourceDisplay,
): string {
  const at = (f: RuntimeFailure): string =>
    f.location ? `${display(f.location.source)}:${f.location.line}:${f.location.column}  ` : "";
  const lines = [`${at(failure)}${failure.message}`];
  if (failure.details) lines.push(...failure.details.split("\n").map((line) => `  ${line}`));
  const write = (entries: readonly RuntimeFailure[], indent: string): void => {
    for (const entry of entries) {
      const [first, ...rest] = entry.message.split("\n");
      lines.push(`${indent}${at(entry)}${entry.code ? `[${entry.code}] ` : ""}${first}`);
      const beneath = [...rest, ...(entry.details ? entry.details.split("\n") : [])];
      lines.push(...beneath.map((line) => `${indent}  ${line}`));
      if (entry.diagnostics?.length) write(entry.diagnostics, `${indent}  `);
    }
  };
  if (failure.diagnostics?.length) write(failure.diagnostics, "  ");
  return `${lines.join("\n")}\n`;
}

/**
 * The one-line cause of `failure`: its first leaf — `diagnostics[0]` followed
 * down to an entry with none — as `[<code>] <first line of its message>` (no
 * bracket without a code), then ` (+N more)` when N further leaves follow.
 */
export function runtimeFailureCause(failure: RuntimeFailure): string {
  const leaves: RuntimeFailure[] = [];
  const pending: RuntimeFailure[] = [failure];
  while (pending.length > 0) {
    const entry = pending.pop()!;
    if (entry.diagnostics?.length) {
      for (let i = entry.diagnostics.length - 1; i >= 0; i--) pending.push(entry.diagnostics[i]!);
    } else {
      leaves.push(entry);
    }
  }
  const first = leaves[0]!;
  const line = first.message.split(/\r?\n/, 1)[0] ?? "";
  const more = leaves.length > 1 ? ` (+${leaves.length - 1} more)` : "";
  return `${first.code ? `[${first.code}] ` : ""}${line}${more}`;
}
