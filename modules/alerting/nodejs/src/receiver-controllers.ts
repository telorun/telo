import { resolveInvocableDispatcher, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { durationMs } from "./instants.js";
import { bindReceiver, integrationNotFound, type EscalationPolicyInstance, type TimeWindow } from "./receiver.js";
import { intervalContains, type TimeIntervalSpec } from "./time-interval.js";

interface ReceiverManifest {
  kind: string;
  metadata: { name: string };
  integrations: Record<string, { invoke: unknown; inputs?: Record<string, unknown> }>;
}

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/** Alerting.Receiver — hands one notification to one named integration, its `inputs` evaluated over `notification`. */
class Receiver implements ResourceInstance {
  constructor(
    private readonly name: string,
    private readonly integrations: ReadonlyMap<string, { dispatch: Dispatch; inputs: Record<string, unknown> }>,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: { notification: Record<string, unknown>; integration: string }, invokeCtx?: InvokeContext): Promise<null> {
    const binding = this.integrations.get(inputs.integration);
    if (!binding) throw integrationNotFound(this.name, inputs.integration);
    const evaluated = this.ctx.expandValue(binding.inputs, { notification: inputs.notification }) ?? {};
    await binding.dispatch(evaluated as Record<string, unknown>, invokeCtx);
    return null;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export const ReceiverController = {
  async create(resource: ReceiverManifest, ctx: ResourceContext): Promise<Receiver> {
    const describe = `${resource.kind} "${resource.metadata.name}"`;
    const integrations = new Map(
      Object.entries(resource.integrations).map(([name, integration]) => [
        name,
        {
          dispatch: resolveInvocableDispatcher(integration.invoke, ctx, () => `${describe}: 'integrations.${name}.invoke'`),
          inputs: integration.inputs ?? {},
        },
      ]),
    );
    return new Receiver(resource.metadata.name, integrations, ctx);
  },
};

interface EscalationPolicyManifest {
  kind: string;
  metadata: { name: string };
  steps: { after: unknown; receivers: unknown[] }[];
  repeat?: number;
}

class EscalationPolicy implements EscalationPolicyInstance, ResourceInstance {
  readonly escalationPolicy = true as const;

  constructor(
    readonly name: string,
    readonly steps: EscalationPolicyInstance["steps"],
    readonly repeat: number,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export const EscalationPolicyController = {
  async create(resource: EscalationPolicyManifest, ctx: ResourceContext): Promise<EscalationPolicy> {
    const describe = `${resource.kind} "${resource.metadata.name}"`;
    const steps = resource.steps
      .map((step, index) => ({
        afterMs: durationMs(step.after, `${describe}: 'steps[${index}].after'`),
        receivers: step.receivers.map((receiver, r) => bindReceiver(receiver, ctx, `${describe}: 'steps[${index}].receivers[${r}]'`)),
      }))
      .sort((a, b) => a.afterMs - b.afterMs);
    return new EscalationPolicy(resource.metadata.name, steps, resource.repeat ?? 0);
  },
};

class TimeInterval implements TimeWindow, ResourceInstance {
  readonly timeWindow = true as const;

  constructor(private readonly spec: TimeIntervalSpec) {}

  contains(ms: number): boolean {
    return intervalContains(this.spec, ms);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export const TimeIntervalController = {
  async create(resource: TimeIntervalSpec): Promise<TimeInterval> {
    return new TimeInterval({
      times: resource.times,
      weekdays: resource.weekdays,
      daysOfMonth: resource.daysOfMonth,
      months: resource.months,
      years: resource.years,
      location: resource.location,
    });
  },
};
