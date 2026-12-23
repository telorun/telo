import {
  type Clock,
  type InvokeContext,
  NOOP_LOGGER,
  type ResourceContext,
  createCancellationSource,
} from "@telorun/sdk";

export interface Effect {
  result: unknown;
  inverse(): Promise<void>;
}

/** What the runtime gives a controller of this module, and what the controller did with it. */
export class ControllerBench {
  readonly statuses: unknown[] = [];
  readonly warnings: string[] = [];
  readonly ctx: ResourceContext;
  private readonly detached: Array<Promise<unknown>> = [];

  constructor(readonly clock: Clock) {
    this.ctx = {
      clock,
      log: { ...NOOP_LOGGER, warn: (message: string) => void this.warnings.push(message) },
      resolveRef: (value: unknown) => value,
      createCancellationSource: () => createCancellationSource(clock),
      effect: (_reason: string, body: () => Promise<Effect>) => body(),
      setStatus: (status: unknown) => void this.statuses.push(status),
      runDetached: (work: () => Promise<unknown>) => void this.detached.push(work()),
    } as unknown as ResourceContext;
  }

  /** Work a controller left behind has ended. */
  async settled(): Promise<void> {
    await Promise.all(this.detached);
  }

  invocation(): { context: InvokeContext; cancel(): void } {
    const source = createCancellationSource(this.clock);
    return { context: source.context, cancel: () => source.cancel("the caller gave up") };
  }
}
