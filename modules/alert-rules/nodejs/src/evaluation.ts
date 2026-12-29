import { isCancellationError, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { annotationFormatter } from "./annotations.js";
import { timestampOf } from "./instants.js";
import { fingerprintOf, labelText, readSamples, recordedSamples, type GroupPlan, type RuleView, type Sample } from "./rule-view.js";
import type { SeriesKey, SeriesState } from "./store-contract.js";

/** One alert a rule holds active at an evaluation. */
export interface ActiveAlert {
  labels: Record<string, string>;
  annotations: Record<string, string>;
  value: number | string;
}

/** How one rule's evaluation went. */
export interface RuleOutcome {
  name: string;
  health: "ok" | "error";
  error: string | null;
  durationMs: number;
  /** An alerting rule's active alerts by fingerprint, or `keepLast` to leave its alerts as they are. */
  active?: Map<string, ActiveAlert> | "keepLast";
}

/** What the evaluator is given to read an evaluation's samples with. */
export interface EvaluationScope {
  /** The evaluator's context: annotations are formatted in its application's language. */
  ctx: ResourceContext;
  invokeCtx: InvokeContext;
  /** The evaluation instant and the instant the sources are read at, in ms. */
  at: number;
  queryAt: number;
  now(): number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function valueOf(value: unknown): number | string {
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (value === Number.POSITIVE_INFINITY) return "+Inf";
    if (value === Number.NEGATIVE_INFINITY) return "-Inf";
    return value;
  }
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") return value;
  throw new Error("a sample's value is not a number");
}

/** The single alert an empty or failed answer stands for. */
function stateAlert(rule: RuleView, state: "noData" | "error" | null): Map<string, ActiveAlert> {
  const labels: Record<string, string> = { alertname: rule.name };
  if (state) labels.rule_state = state;
  return new Map([[fingerprintOf(labels), { labels, annotations: {}, value: 0 }]]);
}

/** The alerts an alerting rule holds active over `samples`, by fingerprint; more than a non-zero `limit` fails. */
export function alertsOf(rule: RuleView, samples: Sample[], limit: number, scope: Pick<EvaluationScope, "ctx">): Map<string, ActiveAlert> {
  const behaviour = rule.alerting!;
  const judgement = behaviour.judging(samples.length);
  const annotationsOf = annotationFormatter(scope.ctx, behaviour.annotations, judgement);
  const active = new Map<string, ActiveAlert>();
  for (const sample of samples) {
    if (!judgement.holds(sample)) continue;
    const labels: Record<string, string> = {};
    for (const [name, value] of Object.entries(sample.labels)) {
      if (value !== null && value !== undefined) labels[name] = labelText(value, () => `the source's label '${name}'`);
    }
    for (const [name, value] of Object.entries(judgement.labels(sample))) labels[name] = labelText(value, () => `the rule's label '${name}'`);
    // An empty label value means the label is absent, as it does to an alert manager.
    for (const [name, value] of Object.entries(labels)) if (value === "") delete labels[name];
    labels.alertname = rule.name;
    active.set(fingerprintOf(labels), { labels, annotations: annotationsOf(sample), value: valueOf(sample.value) });
  }
  if (limit > 0 && active.size > limit) throw new Error(`the rule produced ${active.size} alerts, more than the group's limit of ${limit}`);
  return active;
}

/** Evaluates one rule once; a failure is the rule's outcome, never thrown, but a cancellation is. */
export async function evaluateRule(rule: RuleView, plan: GroupPlan, scope: EvaluationScope): Promise<RuleOutcome> {
  const started = scope.now();
  const time = timestampOf(scope.queryAt);
  const finish = (outcome: Omit<RuleOutcome, "name" | "durationMs">): RuleOutcome => ({ name: rule.name, durationMs: scope.now() - started, ...outcome });
  try {
    const answer = await rule.query(time, scope.invokeCtx);
    if (rule.record) {
      await rule.record(time, recordedSamples(answer, plan.limit).samples, scope.invokeCtx);
      return finish({ health: "ok", error: null });
    }
    const samples = await readSamples(answer);
    const behaviour = rule.alerting!;
    if (samples.length === 0) {
      const active =
        behaviour.onNoData === "keepLast"
          ? ("keepLast" as const)
          : behaviour.onNoData === "ok"
            ? new Map<string, ActiveAlert>()
            : stateAlert(rule, behaviour.onNoData === "noData" ? "noData" : null);
      return finish({ health: "ok", error: null, active });
    }
    return finish({ health: "ok", error: null, active: alertsOf(rule, samples, plan.limit, scope) });
  } catch (error) {
    if (isCancellationError(error)) throw error;
    const message = messageOf(error);
    scope.ctx.log.warn(`rule "${rule.name}" of group "${plan.name}" failed to evaluate`, {}, { error });
    const mode = rule.alerting?.onError;
    const active =
      mode === undefined
        ? undefined
        : mode === "keepLast"
          ? ("keepLast" as const)
          : mode === "ok"
            ? new Map<string, ActiveAlert>()
            : stateAlert(rule, mode === "error" ? "error" : null);
    return finish({ health: "error", error: message, active });
  }
}

/** Evaluates the rules in order, so a recorded series is visible to the rules after it. */
export async function evaluateRules(plan: GroupPlan, rules: readonly RuleView[], scope: EvaluationScope): Promise<RuleOutcome[]> {
  const outcomes: RuleOutcome[] = [];
  for (const rule of rules) outcomes.push(await evaluateRule(rule, plan, scope));
  return outcomes;
}

/** An alert to post, and the series it stands for (absent once it has resolved); a
 *  posted series is written with the evaluation as its `lastSentAt`. */
export interface Posting {
  alert: { labels: Record<string, string>; annotations: Record<string, string>; startsAt: unknown; endsAt: unknown };
  series?: SeriesState;
}

export interface Transition {
  put: SeriesState[];
  remove: SeriesKey[];
  post: Posting[];
}

export interface TransitionSettings {
  group: string;
  version: number | null;
  digest: string;
  at: number;
  intervalMs: number;
  resendDelayMs: number;
  /** Each evaluated rule's `for` and `keepFiringFor`. */
  timing: ReadonlyMap<string, { forMs: number; keepFiringForMs: number }>;
}

/**
 * The next state of every series of a group after one evaluation, and the alerts
 * to post: newly firing and due-again ones with `endsAt` ahead, resolved ones
 * with `endsAt` at the evaluation. A rule not among `outcomes` — removed,
 * disabled, or a recording rule — keeps no state, its firing alerts resolved.
 */
export function transition(prior: readonly SeriesState[], outcomes: readonly RuleOutcome[], settings: TransitionSettings): Transition {
  const { at } = settings;
  const endsAhead = at + 4 * Math.max(settings.resendDelayMs, settings.intervalMs);
  const result: Transition = { put: [], remove: [], post: [] };
  const byRule = new Map<string, RuleOutcome>();
  for (const outcome of outcomes) if (outcome.active !== undefined) byRule.set(outcome.name, outcome);

  const send = (series: SeriesState, newlyFiring: boolean) => {
    if (series.state !== "firing") return;
    if (!newlyFiring && series.lastSentAt !== null && at - series.lastSentAt < settings.resendDelayMs) return;
    result.post.push({
      alert: { labels: series.labels, annotations: series.annotations, startsAt: timestampOf(series.firedAt!), endsAt: timestampOf(endsAhead) },
      series,
    });
  };
  const resolve = (series: SeriesState) => {
    result.remove.push({ group: series.group, rule: series.rule, fingerprint: series.fingerprint });
    if (series.state === "firing") {
      result.post.push({
        alert: { labels: series.labels, annotations: series.annotations, startsAt: timestampOf(series.firedAt!), endsAt: timestampOf(at) },
      });
    }
  };

  const seen = new Set<string>();
  for (const series of prior) {
    const outcome = byRule.get(series.rule);
    if (!outcome) {
      resolve(series);
      continue;
    }
    if (outcome.active === "keepLast") {
      send(series, false);
      continue;
    }
    const active = outcome.active!.get(series.fingerprint);
    const timing = settings.timing.get(series.rule)!;
    if (active) {
      seen.add(`${series.rule}\n${series.fingerprint}`);
      const firing = series.state === "firing" || at - series.activeAt >= timing.forMs;
      const next: SeriesState = {
        ...series,
        ...active,
        state: firing ? "firing" : "pending",
        firedAt: series.firedAt ?? (firing ? at : null),
        lastActiveAt: at,
        version: settings.version,
        digest: settings.digest,
      };
      result.put.push(next);
      send(next, series.state !== "firing" && firing);
      continue;
    }
    if (series.state === "firing" && at - series.lastActiveAt < timing.keepFiringForMs) {
      result.put.push(series);
      send(series, false);
      continue;
    }
    resolve(series);
  }

  for (const outcome of outcomes) {
    if (!(outcome.active instanceof Map)) continue;
    const timing = settings.timing.get(outcome.name)!;
    for (const [fingerprint, active] of outcome.active) {
      if (seen.has(`${outcome.name}\n${fingerprint}`)) continue;
      const firing = timing.forMs === 0;
      const series: SeriesState = {
        group: settings.group,
        rule: outcome.name,
        fingerprint,
        ...active,
        state: firing ? "firing" : "pending",
        activeAt: at,
        firedAt: firing ? at : null,
        lastActiveAt: at,
        lastSentAt: null,
        version: settings.version,
        digest: settings.digest,
      };
      result.put.push(series);
      send(series, firing);
    }
  }
  return result;
}
