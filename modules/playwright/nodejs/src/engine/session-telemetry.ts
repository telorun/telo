import type { Clock, Counter, Histogram, ResourceContext, UpDownCounter } from "@telorun/sdk";

export type ReplayOutcome = "completed" | "diverged" | "failed" | "cancelled";

/** What the engine takes of its host's resource context. */
export type EngineContext = Pick<
  ResourceContext,
  "clock" | "now" | "log" | "controllerMeter" | "openSpan" | "rootContext" | "runDetached"
>;

export interface ReplaySpan {
  settle(outcome: ReplayOutcome, steps: number): Promise<void>;
}

/** The engine's span and metrics. A session is named by its digest, never its id. */
export class SessionTelemetry {
  private readonly active: UpDownCounter;
  private readonly duration: Histogram;
  private readonly steps: Counter;

  constructor(
    private readonly ctx: EngineContext,
    private readonly host: { kind: string; name: string },
    private readonly clock: Clock,
  ) {
    const meter = ctx.controllerMeter;
    this.active = meter.createUpDownCounter("playwright.session.active", {
      unit: "{session}",
      description: "Browser sessions with a live browser.",
    });
    this.duration = meter.createHistogram("playwright.replay.duration", {
      unit: "s",
      description: "How long replaying a browser session took.",
      advice: { explicitBucketBoundaries: [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300] },
    });
    this.steps = meter.createCounter("playwright.replay.steps", {
      unit: "{step}",
      description: "Steps performed again by replays.",
    });
  }

  sessionLive(change: 1 | -1): void {
    this.active.add(change);
  }

  /** Under the host's own lifetime, so a trace of its own rather than its caller's. */
  async openReplay(digest: string): Promise<ReplaySpan> {
    const span = await this.ctx.openSpan(this.ctx.rootContext(), {
      ref: this.host,
      label: "playwright.replay",
      attributes: { "playwright.session.digest": digest },
    });
    const startedAt = this.clock.monotonicNow();
    return {
      settle: async (outcome, steps) => {
        const attributes = { "playwright.replay.outcome": outcome };
        this.duration.record((this.clock.monotonicNow() - startedAt) / 1000, attributes);
        this.steps.add(steps);
        await span.settle(outcome === "completed" ? "ok" : outcome === "cancelled" ? "cancelled" : "failed", {
          attributes: { ...attributes, "playwright.replay.steps": steps },
        });
      },
    };
  }
}
