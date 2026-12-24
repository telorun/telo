import type { LogEvent } from "@telorun/deploy-protocol";
import { writePlainJson } from "@telorun/sdk";
import { output } from "../output.js";
import { pause, streamEvents } from "./control-plane-client.js";
import { printScope } from "./deploy-report.js";
import type { DeploySession } from "./deploy-session.js";

export interface LogsOptions {
  readonly follow: boolean;
  readonly since?: string;
  readonly until?: string;
  readonly tail?: number;
  readonly instance?: readonly string[];
  readonly minSeverity?: number;
  readonly search?: string;
}

/** `--since` / `--until`: an RFC 3339 instant, or a span back from now (`30s`, `10m`, `2h`, `1d`). */
export function instantOf(value: string, now: Date = new Date()): string | undefined {
  const span = /^(\d+)(s|m|h|d)$/.exec(value);
  if (span) return new Date(now.getTime() - Number(span[1]) * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[span[2] as "s" | "m" | "h" | "d"]).toISOString();
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

/** The end codes after which a stream following the output is opened again. */
const REOPENED = new Set(["target_unreachable", "source_unavailable"]);

/**
 * `telo deploy logs [<app>]`: the output of every instance, merged by time. Each line goes to stdout
 * — under `-o json` one JSON document per line, per event — and what the stream says of itself to
 * stderr. A stream that closes before its end is opened again after the last line it delivered.
 */
export async function logs(session: DeploySession, operand: string | undefined, options: LogsOptions, signal?: AbortSignal): Promise<void> {
  const out = output();
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const query = {
    follow: options.follow,
    since: options.since === undefined ? undefined : instantOf(options.since),
    until: options.until === undefined ? undefined : instantOf(options.until),
    tail: options.tail,
    instance: options.instance && options.instance.length > 0 ? options.instance : undefined,
    minSeverity: options.minSeverity,
    q: options.search,
  };
  if (located.environment.scaledToZero) out.errLine(`${located.app.slug} is scaled to zero in ${located.stage.slug}.`);
  let lastEventId: string | undefined;
  for (;;) {
    const answer = await located.controlPlane.open("streamLogs", {
      path: { environment: located.environment.id },
      query,
      idleMs: 60_000,
      ...(lastEventId !== undefined ? { lastEventId } : {}),
      ...(signal ? { signal } : {}),
    });
    if (answer.status === 204) {
      answer.body.resume();
      out.errLine(`${located.app.slug} runs nowhere in ${located.stage.slug}.`);
      return;
    }
    let ended: string | undefined;
    for await (const event of streamEvents(answer)) {
      if (event.lastEventId !== null) lastEventId = event.lastEventId;
      let read: LogEvent;
      try {
        read = JSON.parse(event.data) as LogEvent;
      } catch {
        continue;
      }
      // JSON Lines: one event per line, so a reader takes each as it arrives.
      if (out.isJson) out.raw(`${writePlainJson(read)}\n`);
      switch (read.type) {
        case "line":
          if (!out.isJson) out.line(`${out.stdout.dim(read.instance)}  ${read.kind === "record" ? `${read.level ?? read.severity ?? ""} ${read.message ?? ""}`.trim() : (read.text ?? "")}`);
          break;
        case "instance":
          out.errLine(out.stderr.dim(`${read.instance} ${read.state} (run ${read.run})`));
          break;
        case "gap":
          out.errLine(`${out.stderr.warn("gap")}  ${read.dropped === null ? "lines" : `${read.dropped} lines`} missing${read.instance ? ` of ${read.instance}` : ""}: ${read.reason}`);
          break;
        case "live":
          out.errLine(out.stderr.dim("following"));
          break;
        case "end":
          ended = read.code;
          if (read.code !== "complete") out.errLine(`${out.stderr.warn(read.code)}  ${read.message}`);
          break;
      }
      if (ended !== undefined) break;
    }
    // A stream may be closed at any time; it is opened again after the last line it delivered.
    if (ended !== undefined && (!options.follow || !REOPENED.has(ended))) return;
    await pause(ended === undefined ? 1_000 : 5_000, signal);
  }
}
