import { Loader2 } from "lucide-react";

import type { RunRecord } from "../context";
import { runDisplayOf, type RunTone } from "../program-end";

interface Props {
  run: Pick<RunRecord, "status" | "app" | "runs" | "outcomeAt">;
}

const TONES: Record<RunTone, string> = {
  neutral: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  live: "bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-200",
  good: "bg-green-100 text-green-700 dark:bg-green-900/60 dark:text-green-200",
  bad: "bg-red-100 text-red-700 dark:bg-red-900/60 dark:text-red-200",
  stopped: "bg-amber-100 text-amber-700 dark:bg-amber-900/60 dark:text-amber-200",
};

/** One run's state: waiting, starting, running, or how it ended — read from
 *  the record, its program's end under watch included. */
export function RunStatusChip({ run }: Props) {
  const { label, tone, title, pending } = runDisplayOf(run);
  return (
    <span
      data-tooltip={title}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${TONES[tone]}`}
    >
      {pending && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
      {label}
    </span>
  );
}
