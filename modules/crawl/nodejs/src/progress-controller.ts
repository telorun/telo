import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { OUTCOMES, type Outcome } from "./crawl-state.js";

export type OutcomeCounts = Readonly<Record<Outcome, number>>;

/** What `Crawl.Visit` calls to publish a run's counts. */
export interface ProgressReporter {
  report(run: string, counts: OutcomeCounts): Promise<void>;
}

export function isProgressReporter(value: unknown): value is ProgressReporter {
  return value !== null && typeof value === "object" && typeof (value as ProgressReporter).report === "function";
}

const sumOf = (counts: OutcomeCounts): number => OUTCOMES.reduce((sum, outcome) => sum + counts[outcome], 0);

/**
 * Holds the run's counts as the crawler's observed state. A resource reports only
 * once started, so the crawl sequence runs this first; running it does nothing else.
 */
class Progress implements ResourceInstance, ProgressReporter {
  private last: { run: string; sum: number } | undefined;

  constructor(private readonly ctx: ResourceContext) {}

  run(): void {}

  async report(run: string, counts: OutcomeCounts): Promise<void> {
    const sum = sumOf(counts);
    // Counts only grow within a run, so a lower sum is a report that arrived late.
    if (this.last?.run === run && sum < this.last.sum) return;
    this.last = { run, sum };
    const reported: Record<string, unknown> = { run };
    for (const outcome of OUTCOMES) reported[outcome] = counts[outcome];
    await this.ctx.setStatus(reported);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: unknown, ctx: ResourceContext): Promise<Progress> {
  return new Progress(ctx);
}
