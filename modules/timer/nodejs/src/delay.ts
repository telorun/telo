import type { Clock, ControllerContext, InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { ERR_INVOKE_CANCELLED, InvokeError, durationMs } from "@telorun/sdk";

interface DelayResource {
  metadata: { name: string; module?: string };
}

interface DelayInputs {
  duration: unknown;
  value?: unknown;
}

interface DelayOutputs {
  value: unknown;
}

function parseDuration(raw: unknown, name: string): number {
  const ms = durationMs(raw);
  if (ms === undefined) {
    throw new InvokeError(
      "ERR_INVALID_INPUT",
      `Timer.Delay "${name}": 'duration' must be a duration, got ${JSON.stringify(raw)}.`,
    );
  }
  return ms;
}

/**
 * Wait a duration on the kernel's clock, then complete. The wait is pending work
 * until it fires, and honors the invocation's cancellation token: if the call is
 * cancelled (client disconnect, deadline) the timer is disarmed and the call
 * rejects with ERR_INVOKE_CANCELLED. `value` is echoed through unchanged so the
 * delay composes mid-pipeline.
 */
class TimerDelay implements ResourceInstance<DelayInputs, DelayOutputs> {
  constructor(
    private readonly resource: DelayResource,
    private readonly clock: Clock,
  ) {}

  async invoke(inputs: DelayInputs, ctx?: InvokeContext): Promise<DelayOutputs> {
    const name = this.resource.metadata.name;
    const ms = parseDuration(inputs?.duration, name);
    const token = ctx?.cancellation;

    await new Promise<void>((resolve, reject) => {
      const disarm = this.clock.schedule(ms, () => {
        unsubscribe?.();
        resolve();
      });
      // `onCancelled` fires synchronously if the token is already cancelled, so
      // an already-cancelled call clears the timer and rejects immediately.
      const unsubscribe = token?.onCancelled((reason) => {
        disarm();
        reject(
          new InvokeError(
            ERR_INVOKE_CANCELLED,
            `Timer.Delay "${name}": cancelled while waiting${reason ? ` (${reason})` : ""}.`,
          ),
        );
      });
    });

    return { value: inputs?.value ?? null };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(_ctx: ControllerContext): void {}

export async function create(resource: DelayResource, ctx: ResourceContext): Promise<TimerDelay> {
  return new TimerDelay(resource, ctx.clock);
}
