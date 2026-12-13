import type { AppRunStatus, RunRecord } from "./context";

/** How the run's program ended while the runner keeps the run alive (watching
 *  for changes). */
export interface ProgramEnd {
  outcome: "finished" | "failed";
  endedAt: number;
  /** What the chip's tooltip says. */
  detail: string;
}

const WATCHING = "watching for changes; edits run it again";

/**
 * The end of the run's program, read from the app's latest `run` outcome: a
 * live run whose current generation has completed or failed is a program that
 * ended under watch. Null while the program runs, and for a run that is over.
 */
export function programEnd(
  run: Pick<RunRecord, "status" | "app" | "runs" | "outcomeAt">,
): ProgramEnd | null {
  if (run.status.kind !== "running") return null;
  const outcome = run.runs[run.app];
  const endedAt = run.outcomeAt[run.app];
  if (!outcome || endedAt === undefined) return null;
  if (outcome.phase === "completed") {
    return {
      outcome: outcome.code === 0 ? "finished" : "failed",
      endedAt,
      detail: `Exited with code ${outcome.code} — ${WATCHING}`,
    };
  }
  if (outcome.phase === "failed") {
    return { outcome: "failed", endedAt, detail: `${outcome.reason} — ${WATCHING}` };
  }
  return null;
}

/** Whether the record says the run ended for a reason outside its program —
 *  the session went away, or the user stopped it — so a generation the runner
 *  closed as failed is not the program's failure and reads as the record does. */
export function endedOutsideProgram(
  run: Pick<RunRecord, "status" | "app" | "runs">,
): "ended" | "stopped" | null {
  const { kind } = runStatusOf(run);
  return kind === "ended" || kind === "stopped" ? kind : null;
}

export type RunTone = "neutral" | "live" | "good" | "bad" | "stopped";

/** What every surface says of a run: the chip, the sidebar's indicator. */
export interface RunDisplay {
  label: string;
  tone: RunTone;
  /** Tooltip detail: why it ended, when the record says. */
  title?: string;
  /** Still coming up, so drawn in motion. */
  pending: boolean;
}

/** The one reading of a run record — its status, its program's end under watch
 *  included — which each surface draws in its own way. */
export function runDisplayOf(run: Pick<RunRecord, "status" | "app" | "runs" | "outcomeAt">): RunDisplay {
  const status = runStatusOf(run);
  const ended = programEnd(run);
  if (ended) {
    return {
      label: ended.outcome === "finished" ? "Finished" : "Failed",
      tone: ended.outcome === "finished" ? "good" : "bad",
      title: ended.detail,
      pending: false,
    };
  }
  const pending = status.kind === "starting" || status.kind === "queued";
  switch (status.kind) {
    case "queued":
      return { label: "Waiting", tone: "neutral", pending };
    case "starting":
      return { label: "Starting", tone: "neutral", pending };
    case "running":
      return { label: "Running", tone: "live", pending };
    case "exited":
      return { label: `Exited ${status.code}`, tone: status.code === 0 ? "good" : "bad", pending };
    case "signalled":
      return { label: status.signal, tone: "bad", pending };
    case "failed":
      return { label: "Failed", tone: "bad", title: status.message, pending };
    case "stopped":
      return { label: "Stopped", tone: "stopped", pending };
    case "ended":
      return { label: "Ended", tone: "neutral", title: `Ended — ${status.reason}`, pending };
  }
}

/**
 * The run's one status, as every surface shows it: the process's, unless it
 * exited 0 after its application's latest generation failed or exited
 * otherwise — a watching runtime waits on a failed load or start and exits 0
 * once stopped.
 */
export function runStatusOf(run: Pick<RunRecord, "status" | "app" | "runs">): AppRunStatus {
  if (run.status.kind !== "exited" || run.status.code !== 0) return run.status;
  const outcome = run.runs[run.app];
  if (outcome?.phase === "failed") return { kind: "failed", message: outcome.reason };
  if (outcome?.phase === "completed" && outcome.code !== 0) return { kind: "exited", code: outcome.code };
  return run.status;
}
