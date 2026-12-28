import { celDurationFromNanos, InvokeError, timestampMillis, type CelTimestamp, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { evaluateRule, transition, type ActiveAlert } from "./evaluation.js";
import { isRuler, type Ruler } from "./ruler-controller.js";
import { durationMs, timestampOf } from "./instants.js";
import { mintedId } from "./rule-identity.js";
import type { GroupPlan, RuleView, SampleJudgement } from "./rule-view.js";
import type { SeriesState } from "./store-contract.js";
import { groupDefinitionOf, planOf, prepareGroup, SAMPLE_COST, type GroupIssue, type GroupInput, type RuleInput } from "./stored-groups.js";

/** The most alerts an answer lists, and the most evaluations a range may hold. */
const MAX_ALERTS = 500;
const MAX_EVALUATIONS = 11_000;
/** The cost units a rule no manifest declares may spend over one preview, beside `SAMPLE_COST` for each sample read. */
const PREVIEW_COST = 10_000_000;
const DEFAULT_INTERVAL = celDurationFromNanos(60_000_000_000n);

interface PreviewManifest {
  kind: string;
  metadata: { name: string };
  ruler: unknown;
}

interface PreviewInputs {
  rule: { group: string; name: string } | RuleInput;
  start: CelTimestamp;
  end: CelTimestamp;
  interval?: unknown;
}

interface Episode {
  labels: Record<string, string>;
  annotations: Record<string, string>;
  value: ActiveAlert["value"];
  activeAt: number;
  firedAt: number | null;
  resolvedAt: number | null;
}

const previewInvalid = (reason: string) => new InvokeError("PREVIEW_INVALID", `the preview cannot run: ${reason}`, { reason });
const ruleInvalid = (issues: GroupIssue[]) =>
  new InvokeError("RULE_INVALID", `the rule does not validate: ${issues.length} issue(s)`, { issues });

/** A rule and the group settings it is evaluated under, and what to release once done. */
interface Previewed {
  plan: GroupPlan;
  rule: RuleView;
  release(): Promise<void>;
}

const nothing = async () => {};

async function definitionPreviewed(ctx: ResourceContext, ruler: Ruler, rule: RuleInput): Promise<Previewed> {
  const group: GroupInput = { name: mintedId("preview"), interval: DEFAULT_INTERVAL, rules: [rule] };
  const { issues, declaration } = await prepareGroup(ctx, group, "/ruler", "");
  if (!declaration) {
    throw ruleInvalid(issues.map((issue) => ({ ...issue, pointer: issue.pointer.startsWith("/rules/0") ? `/rule${issue.pointer.slice(8)}` : "/rule" })));
  }
  const definition = groupDefinitionOf(group);
  const plan = planOf(definition, "", declaration, ruler);
  return { plan, rule: plan.rules[0]!, release: () => declaration.release() };
}

async function namedPreviewed(ctx: ResourceContext, ruler: Ruler, group: string, name: string, invokeCtx: InvokeContext): Promise<Previewed> {
  const notFound = () => new InvokeError("RULE_NOT_FOUND", `rule group "${group}" holds no rule "${name}"`, { group, rule: name });
  const groupNotFound = () => new InvokeError("GROUP_NOT_FOUND", `no rule group "${group}" is on the store`, { group });
  // The effective group: a saved group under a declared name is the one the evaluator evaluates.
  const row = ruler.effectiveGroup(group, (await ruler.store.transaction(undefined, (tx) => tx.groups({ names: [group] }), invokeCtx))[0]);
  if (row && row.declaration !== null) {
    // A group only another ruler declares has no declaration here to evaluate.
    const declared = ruler.declaredGroups().get(group);
    if (!declared) throw groupNotFound();
    const rule = declared.plan.rules.find((entry) => entry.name === name);
    if (!rule) throw notFound();
    return { plan: declared.plan, rule, release: nothing };
  }
  if (!row || !row.definition) throw groupNotFound();
  if (!row.definition.rules.some((entry) => entry.name === name)) throw notFound();
  const { issues, declaration } = await prepareGroup(ctx, row.definition, "/ruler", "/group");
  if (!declaration) throw ruleInvalid(issues);
  const plan = planOf(row.definition, row.digest, declaration, ruler);
  return { plan, rule: plan.rules.find((entry) => entry.name === name)!, release: () => declaration.release() };
}

/** AlertRules.Preview: evaluates one rule at each interval of a past range with state held in memory. */
export const Preview = {
  async create(resource: PreviewManifest, ctx: ResourceContext): Promise<ResourceInstance> {
    const describe = `${resource.kind} "${resource.metadata.name}"`;
    const ruler = ctx.resolveRef(resource.ruler, isRuler, () => `${describe}: 'ruler'`, "AlertRules.Ruler");
    return {
      async invoke(inputs: PreviewInputs, invokeCtx: InvokeContext) {
        const start = timestampMillis(inputs.start);
        const end = timestampMillis(inputs.end);
        if (end < start) throw previewInvalid("the range ends before it starts");
        const previewed =
          "type" in inputs.rule
            ? await definitionPreviewed(ctx, ruler, inputs.rule)
            : await namedPreviewed(ctx, ruler, inputs.rule.group, inputs.rule.name, invokeCtx);
        try {
          const { plan, rule } = previewed;
          if (!rule.alerting) throw previewInvalid(`rule "${rule.name}" records its samples instead of alerting`);
          const intervalMs =
            inputs.interval !== undefined
              ? durationMs(inputs.interval, `${describe}: 'interval'`)
              : "type" in inputs.rule
                ? durationMs(DEFAULT_INTERVAL, "interval")
                : plan.intervalMs;
          const first = Math.ceil(start / intervalMs) * intervalMs;
          const evaluations = first > end ? 0 : Math.floor((end - first) / intervalMs) + 1;
          if (evaluations > MAX_EVALUATIONS) {
            throw previewInvalid(`the range holds ${evaluations} evaluations at that interval, more than ${MAX_EVALUATIONS}`);
          }
          return await simulate(ctx, plan, rule, first, evaluations, intervalMs, invokeCtx);
        } finally {
          await previewed.release();
        }
      },
      snapshot: () => ({}),
    };
  },
};

/** The rule, and whether its evaluations so far spent more than one preview may; asked after each. */
function metered(rule: RuleView): { rule: RuleView; overspent(): boolean } {
  const alerting = rule.alerting!;
  let judgement: SampleJudgement | undefined;
  let spent = 0;
  let limit = PREVIEW_COST;
  return {
    rule: {
      ...rule,
      alerting: {
        ...alerting,
        judging(count) {
          limit += SAMPLE_COST * count;
          return (judgement = alerting.judging(count));
        },
      },
    },
    overspent() {
      spent += judgement?.spent ?? 0;
      judgement = undefined;
      return spent > limit;
    },
  };
}

/** Lets other work of the process in: a source answering from memory never does. */
const loopTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

async function simulate(ctx: ResourceContext, plan: GroupPlan, previewed: RuleView, first: number, evaluations: number, intervalMs: number, invokeCtx: InvokeContext) {
  const { rule, overspent } = metered(previewed);
  const timing = new Map([[rule.name, rule.alerting!]]);
  const listed: Episode[] = [];
  const open = new Map<string, Episode | null>();
  let truncated = 0;
  let failed = 0;
  let lastError: string | null = null;
  let series: SeriesState[] = [];
  for (let step = 0; step < evaluations; step++) {
    const at = first + step * intervalMs;
    const outcome = await evaluateRule(rule, plan, { ctx, invokeCtx, at, queryAt: at - plan.queryOffsetMs, now: () => timestampMillis(ctx.now()) });
    if (outcome.health === "error") {
      failed++;
      lastError = outcome.error;
    }
    if (overspent()) {
      throw previewInvalid(
        `the rule's expressions cost more than one preview may spend; it stopped after ${step + 1} of ${evaluations} evaluations. ` +
          `Preview a shorter range, or simplify the rule.${lastError === null ? "" : ` The last failure: ${lastError}`}`,
      );
    }
    const next = transition(series, [outcome], {
      group: plan.name,
      version: null,
      digest: plan.digest,
      at,
      intervalMs,
      // Longer than the range, so nothing is ever due to be sent again.
      resendDelayMs: evaluations * intervalMs + 1,
      timing,
    });
    for (const key of next.remove) {
      const episode = open.get(key.fingerprint);
      if (episode) episode.resolvedAt = at;
      open.delete(key.fingerprint);
    }
    for (const state of next.put) {
      let episode = open.get(state.fingerprint);
      if (episode === undefined) {
        if (listed.length < MAX_ALERTS) {
          episode = { labels: state.labels, annotations: state.annotations, value: state.value, activeAt: state.activeAt, firedAt: null, resolvedAt: null };
          listed.push(episode);
        } else {
          episode = null;
          truncated++;
        }
        open.set(state.fingerprint, episode);
      }
      if (episode) {
        episode.annotations = state.annotations;
        episode.value = state.value;
        episode.firedAt = state.firedAt;
      }
    }
    const removed = new Set(next.remove.map((key) => key.fingerprint));
    const put = new Set(next.put.map((state) => state.fingerprint));
    series = [...series.filter((state) => !removed.has(state.fingerprint) && !put.has(state.fingerprint)), ...next.put];
    await loopTurn();
    invokeCtx.cancellation.throwIfCancelled();
  }
  return {
    evaluations,
    failed,
    lastError,
    alerts: listed.map((episode) => ({
      ...episode,
      activeAt: timestampOf(episode.activeAt),
      firedAt: episode.firedAt === null ? null : timestampOf(episode.firedAt),
      resolvedAt: episode.resolvedAt === null ? null : timestampOf(episode.resolvedAt),
    })),
    truncated,
  };
}
