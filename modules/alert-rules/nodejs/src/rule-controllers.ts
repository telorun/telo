import { integerInput, type CelTimestamp, type InvokeContext, type ResourceContext, type ResourceInstance, type TextRecord } from "@telorun/sdk";
import { alertsOf } from "./evaluation.js";
import { durationMs } from "./instants.js";
import { isAlertRulesStore, type AlertRulesStore } from "./store-contract.js";
import { digestOf, readSamples, recordedSamples, type ErrorMode, type GroupPlan, type NoDataMode, type RuleView, type Sample, type SampleJudgement } from "./rule-view.js";

interface RuleManifest {
  kind: string;
  metadata: { name: string };
  name: string;
  source: unknown;
  inputs?: Record<string, unknown>;
  condition?: unknown;
  for?: unknown;
  keepFiringFor?: unknown;
  labels?: Record<string, unknown>;
  annotations?: Record<string, TextRecord>;
  onNoData?: NoDataMode;
  onError?: ErrorMode;
  record?: unknown;
}

/** A declared rule: its controller builds the view the evaluation reads, and a call evaluates it once. */
class DeclaredRule implements ResourceInstance {
  constructor(
    readonly alertRule: RuleView,
    readonly definition: unknown,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: { time: CelTimestamp }, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const ctx = invokeCtx ?? this.ctx.rootContext();
    const answer = await this.alertRule.query(inputs.time, ctx);
    if (this.alertRule.record) {
      const recorded = recordedSamples(answer, 0);
      await this.alertRule.record(inputs.time, recorded.samples, ctx);
      return { series: recorded.count() };
    }
    const samples = await readSamples(answer);
    return { alerts: [...alertsOf(this.alertRule, samples, 0, { ctx: this.ctx }).values()] };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function isDeclaredRule(value: unknown): value is DeclaredRule {
  return value instanceof DeclaredRule;
}

function querySource(resource: RuleManifest, ctx: ResourceContext): RuleView["query"] {
  const source = ctx.ensureKindRef(resource.source);
  return (time, invokeCtx) => ctx.invoke(source.kind, source.name, resource.inputs ?? {}, { holderInputs: { time }, ctx: invokeCtx });
}

function described(resource: RuleManifest): string {
  return `${resource.kind} "${resource.name}"`;
}

/** Strips what reading a declaration adds, so the digest is what the author wrote. */
function definitionOf(resource: RuleManifest): unknown {
  const { metadata, kind, ...written } = resource;
  void metadata;
  return { kind, ...written };
}

export const AlertingRule = {
  async create(resource: RuleManifest, ctx: ResourceContext): Promise<DeclaredRule> {
    const describe = described(resource);
    const judgement: SampleJudgement = {
      holds: (sample: Sample) => {
        if (resource.condition === undefined) return true;
        const held = ctx.expandValue(resource.condition, { sample });
        if (typeof held !== "boolean") throw new Error(`${describe}: 'condition' is not a boolean`);
        return held;
      },
      labels: (sample: Sample) => (ctx.expandValue(resource.labels ?? {}, { sample }) as Record<string, unknown>) ?? {},
    };
    const view: RuleView = {
      name: resource.name,
      query: querySource(resource, ctx),
      alerting: {
        judging: () => judgement,
        annotations: resource.annotations ?? {},
        forMs: durationMs(resource.for ?? 0, `${describe}: 'for'`),
        keepFiringForMs: durationMs(resource.keepFiringFor ?? 0, `${describe}: 'keepFiringFor'`),
        onNoData: resource.onNoData ?? "noData",
        onError: resource.onError ?? "error",
      },
    };
    return new DeclaredRule(view, definitionOf(resource), ctx);
  },
};

export const RecordingRule = {
  async create(resource: RuleManifest, ctx: ResourceContext): Promise<DeclaredRule> {
    const record = ctx.ensureKindRef(resource.record);
    const view: RuleView = {
      name: resource.name,
      query: querySource(resource, ctx),
      record: async (time, samples, invokeCtx: InvokeContext) => {
        await ctx.invoke(record.kind, record.name, {}, { holderInputs: { time, samples }, ctx: invokeCtx });
      },
    };
    return new DeclaredRule(view, definitionOf(resource), ctx);
  },
};

interface GroupManifest {
  kind: string;
  metadata: { name: string };
  store: unknown;
  name: string;
  interval: unknown;
  queryOffset?: unknown;
  limit?: unknown;
  rules?: unknown[];
}

/** A declared group: found by the ruler as a co-referrer of its store. */
export class DeclaredGroup implements ResourceInstance {
  constructor(
    readonly store: AlertRulesStore,
    readonly plan: GroupPlan,
    /** Each rule as written, for `AlertRules.GetRuleVersion`. */
    readonly definitions: ReadonlyMap<string, unknown>,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function isDeclaredGroup(value: unknown): value is DeclaredGroup {
  return value instanceof DeclaredGroup;
}

export const RuleGroup = {
  async create(resource: GroupManifest, ctx: ResourceContext): Promise<DeclaredGroup> {
    const describe = `${resource.kind} "${resource.metadata.name}"`;
    const store = ctx.resolveRef(resource.store, isAlertRulesStore, () => `${describe}: 'store'`, "AlertRules.Store");
    const rules = (resource.rules ?? []).map((rule, index) =>
      ctx.resolveRef(rule, isDeclaredRule, () => `${describe}: 'rules[${index}]'`, "AlertRules.Rule"),
    );
    const plan: GroupPlan = {
      name: resource.name,
      intervalMs: durationMs(resource.interval, `${describe}: 'interval'`),
      queryOffsetMs: durationMs(resource.queryOffset ?? 0, `${describe}: 'queryOffset'`),
      limit: integerInput(resource.limit) ?? 0,
      digest: digestOf({
        name: resource.name,
        interval: resource.interval,
        queryOffset: resource.queryOffset ?? 0,
        limit: resource.limit ?? 0,
        rules: rules.map((rule) => rule.definition),
      }),
      rules: rules.map((rule) => rule.alertRule),
    };
    return new DeclaredGroup(store, plan, new Map(rules.map((rule) => [rule.alertRule.name, rule.definition])));
  },
};
