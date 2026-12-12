import type { Kernel } from "@telorun/kernel";
import type { Logger } from "./logger.js";
import { output } from "./output.js";

/**
 * Sources that resolve from already-on-disk artifacts and aren't worth
 * surfacing in the default view — neither a network nor a compile happened,
 * so no `ControllerWorkStarted` was emitted for them either and there is no
 * row to close. A load reporting one of these renders nothing at all.
 * `node_modules` (workspace pnpm — kept visible because it's the path users
 * hit when developing modules and want to see resolved) still prints its
 * terminal line. `--verbose` bypasses this filter and shows every source.
 */
const SILENT_SOURCES = new Set(["cache", "local"]);

/**
 * Subscribe to ControllerLoading / ControllerLoaded / ControllerLoadFailed
 * events and render a minimal progress trail. By default a no-op when stdout
 * is not a TTY (so CI logs and the dockerised `telorun/telo` service stay
 * clean); pass `force: true` to render unconditionally so `--verbose`
 * captured logs include the lines too.
 *
 * The `⬇ <purl>` line is opened by `ControllerWorkStarted` — emitted by the
 * sub-loader that is about to install, compile or fetch — so it appears
 * exactly when a wait begins and for the whole of it. A warm start enters no
 * such branch, emits no such event, and therefore prints nothing at any
 * point: there is no speculative line to take back. `ControllerLoaded`
 * overwrites the row in place via cursor-up + clear-line, so one wait shows as
 * one line that morphs from `⬇` to `✓`; when no work happened it prints a
 * plain `✓` for a source worth recording (`node_modules`, or anything under
 * `--verbose`) and nothing for `cache`/`local`.
 *
 * Concurrent loads each occupy their own line: each pending entry tracks
 * how many lines back from the cursor it lives, and incoming Loadings push
 * existing entries one further up. Loads overlap the rest of startup, so
 * anything else written to stdout or stderr while a row is open (a log line,
 * the application's output) leaves that row where no cursor arithmetic can
 * find it: its `✓` / `✗` is then printed as a fresh line instead.
 *
 * Stdout-as-TTY also gives us cursor movement. On the `force` path
 * (e.g. piped `--verbose` capture) there is none — we skip the
 * in-progress `⬇` line entirely (we'd never be able to rewrite it later) and
 * emit only the terminal `✓` / `✗` line at `Loaded` / `Failed`. That keeps
 * captured logs orphan-free at the cost of no in-progress feedback in piped
 * output.
 */
export function attachControllerProgress(
  kernel: Kernel,
  log: Logger,
  options: { force?: boolean } = {},
): void {
  const out = output();
  // Never render into a machine surface. Only `run` attaches this today and
  // `run` is exempt from `-o json`, so this guard is currently unreachable —
  // it is here because `--verbose` forces rendering past the TTY check, so a
  // future `install --verbose -o json` would otherwise interleave progress
  // lines into the payload.
  if (out.isJson) return;
  const canRewrite = out.canRewriteLines;
  if (!options.force && !canRewrite) {
    attachPlainProgress(kernel, log, out);
    return;
  }

  /** `stale` once something else was written below the row. */
  type Pending = { linesBack: number; stale: boolean };
  // Keyed by `<emitter-namespace> <purl>` (see `attemptKey`). Two
  // definitions referencing the same controller PURL must each get their
  // own pending entry; a purl-only key would let a concurrent peer's
  // `Loaded` rewrite the wrong row. The kernel namespaces every event as
  // `<defname>.<eventName>`, so the prefix is enough to disambiguate —
  // one definition can't have two attempts in flight (the loader resolves
  // candidates serially within a single `load()` call, and emits Loading
  // only for the one that resolved).
  const pending = new Map<string, Pending>();

  function attemptKey(eventName: string, purl: string): string {
    const dot = eventName.lastIndexOf(".");
    const ns = dot >= 0 ? eventName.slice(0, dot) : "";
    return `${ns} ${purl}`;
  }

  /** Whether this resolve is worth a line at all. */
  function worthReporting(source: string): boolean {
    return Boolean(options.force) || !SILENT_SOURCES.has(source);
  }

  function workLine(purl: string, work: string): string {
    return `  ${log.dim("⬇")} ${formatPurl(purl)} ${log.dim(`${work}…`)}`;
  }
  function loadedLine(purl: string, source: string, ms: number | undefined): string {
    const meta = ms !== undefined ? `(${source}, ${formatMs(ms)})` : `(${source})`;
    return `  ${log.ok("✓")} ${formatPurl(purl)} ${log.dim(meta)}`;
  }
  function failedLine(purl: string | undefined, error: string): string {
    return `  ${log.error("✗")} ${purl ? formatPurl(purl) : "<unknown>"}: ${error}`;
  }

  /**
   * Bump every pending entry's `linesBack` by one. Called immediately after a
   * println so existing entries — and the just-printed one — reflect their
   * new distance from the (now one-row-lower) cursor.
   */
  function bumpAfterPrint(): void {
    for (const entry of pending.values()) entry.linesBack += 1;
  }

  // Every write reaching either stream while a row is open, told apart from
  // this trail's own by `writingOwn` (writes are synchronous).
  let writingOwn = false;
  let stopWatching: (() => void) | undefined;
  function own(write: () => void): void {
    writingOwn = true;
    try {
      write();
    } finally {
      writingOwn = false;
    }
  }

  function opened(key: string): void {
    pending.set(key, { linesBack: 0, stale: false });
    stopWatching ??= out.watchWrites(() => {
      if (writingOwn) return;
      for (const entry of pending.values()) entry.stale = true;
    });
  }

  /** A fresh line of the trail's own, below every open row. */
  function printLine(text: string): void {
    own(() => out.line(text));
    bumpAfterPrint();
  }

  function closed(key: string): void {
    pending.delete(key);
    if (pending.size > 0) return;
    stopWatching?.();
    stopWatching = undefined;
  }

  /**
   * Replace the in-place `⬇ …` line for `key` with `text`. Only an open row
   * nothing else has written below can be found: otherwise return false so the
   * caller prints `text` as a fresh line instead.
   */
  function rewriteRow(key: string, text: string): boolean {
    const entry = pending.get(key);
    if (!entry || entry.stale) return false;
    let rewritten = false;
    own(() => {
      rewritten = out.rewriteLine(entry.linesBack, text);
    });
    return rewritten;
  }

  /** Close the row for `key` with `text`, rewriting it in place when it can be found. */
  function closeRow(key: string, text: string): boolean {
    if (!pending.has(key)) return false;
    const rewritten = rewriteRow(key, text);
    closed(key);
    if (!rewritten) printLine(text);
    return true;
  }

  kernel.on("*.ControllerWorkStarted", (event: any) => {
    const purl: string | undefined = event?.payload?.purl;
    if (!purl) return;
    if (!canRewrite) return; // see comment by `canRewrite` declaration
    const key = attemptKey(event.name, purl);
    // One row per attempt: an install followed by a compile is one wait, so a
    // second work event re-labels the row rather than opening another. A row
    // something was written below keeps its first label.
    const work: string = event?.payload?.work ?? "working";
    if (pending.has(key)) {
      rewriteRow(key, workLine(purl, work));
      return;
    }
    opened(key);
    printLine(workLine(purl, work));
  });

  kernel.on("*.ControllerLoaded", (event: any) => {
    const purl: string | undefined = event?.payload?.purl;
    if (!purl) return;
    const key = attemptKey(event.name, purl);
    const source: string = event?.payload?.source ?? "unknown";
    const ms: number | undefined = event?.payload?.durationMs;
    const text = loadedLine(purl, source, ms);
    // A row exists iff work was reported, and work is always worth recording —
    // the source filter only decides whether a load that did *no* work is.
    if (closeRow(key, text)) return;
    if (worthReporting(source)) printLine(text);
  });

  kernel.on("*.ControllerLoadFailed", (event: any) => {
    const purl: string | undefined = event?.payload?.purl;
    const error: string = event?.payload?.error ?? "unknown error";
    const text = failedLine(purl, error);
    if (!purl || !closeRow(attemptKey(event.name, purl), text)) printLine(text);
  });

  // A candidate this environment cannot host: its row is erased, and nothing new is printed.
  kernel.on("*.ControllerLoadSkipped", (event: any) => {
    const purl: string | undefined = event?.payload?.purl;
    if (!purl) return;
    const key = attemptKey(event.name, purl);
    if (!pending.has(key)) return;
    rewriteRow(key, "");
    closed(key);
  });
}

/**
 * Piped output has no cursor to rewrite, so each wait is two lines on stderr —
 * the human surface — `⬇ <purl> <work>…` when it begins and `✓ …` when it ends.
 * A load that did no work reports nothing, so a warm start stays silent.
 */
function attachPlainProgress(kernel: Kernel, log: Logger, out: ReturnType<typeof output>): void {
  const palette = log.err;
  const waiting = new Set<string>();
  const keyOf = (event: any, purl: string): string => {
    const name: string = event.name;
    const dot = name.lastIndexOf(".");
    return `${dot >= 0 ? name.slice(0, dot) : ""} ${purl}`;
  };

  kernel.on("*.ControllerWorkStarted", (event: any) => {
    const purl: string | undefined = event?.payload?.purl;
    if (!purl) return;
    const key = keyOf(event, purl);
    if (waiting.has(key)) return;
    waiting.add(key);
    const work: string = event?.payload?.work ?? "working";
    out.errLine(`  ${palette.dim("⬇")} ${formatPurl(purl)} ${palette.dim(`${work}…`)}`);
  });

  kernel.on("*.ControllerLoaded", (event: any) => {
    const purl: string | undefined = event?.payload?.purl;
    if (!purl || !waiting.delete(keyOf(event, purl))) return;
    const source: string = event?.payload?.source ?? "unknown";
    const ms: number | undefined = event?.payload?.durationMs;
    const meta = ms !== undefined ? `(${source}, ${formatMs(ms)})` : `(${source})`;
    out.errLine(`  ${palette.ok("✓")} ${formatPurl(purl)} ${palette.dim(meta)}`);
  });

  kernel.on("*.ControllerLoadFailed", (event: any) => {
    const purl: string | undefined = event?.payload?.purl;
    const error: string = event?.payload?.error ?? "unknown error";
    if (purl) waiting.delete(keyOf(event, purl));
    out.errLine(`  ${palette.error("✗")} ${purl ? formatPurl(purl) : "<unknown>"}: ${error}`);
  });
}

function formatPurl(purl: string): string {
  // Render as `<type>:<name>@<version>[#entry]` (e.g.
  // `npm:@telorun/assert@0.3.0#events`, `cargo:crate-name@1.2.3`). Drops the
  // `pkg:` scheme prefix and the qualifier query string (`?local_path=…`),
  // but keeps the `#entry` fragment — different entries are different
  // controllers loaded via different `import()` calls, so they're not
  // duplicates and need to be visually distinct.
  let s = purl.startsWith("pkg:") ? purl.slice("pkg:".length) : purl;
  const slash = s.indexOf("/");
  if (slash >= 0) s = `${s.slice(0, slash)}:${s.slice(slash + 1)}`;
  const qIdx = s.indexOf("?");
  if (qIdx < 0) return s;
  // Strip the qualifier block but preserve any `#entry` fragment that follows.
  const hashIdx = s.indexOf("#", qIdx);
  return hashIdx >= 0 ? s.slice(0, qIdx) + s.slice(hashIdx) : s.slice(0, qIdx);
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
