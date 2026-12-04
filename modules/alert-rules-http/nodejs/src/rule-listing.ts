import { durationNanos, isCelDuration } from "@telorun/sdk";
import type { Ruler } from "@telorun/alert-rules";

/** The shapes of the store contract this listing reads; typed structurally so the module needs only the contract's data. */
type Store = Ruler.Ruler["store"];
type Transaction = Parameters<Parameters<Store["transaction"]>[1]>[0];
type Group = Awaited<ReturnType<Transaction["groups"]>>[number];
type Series = Awaited<ReturnType<Transaction["series"]>>[number];
type Declared = ReturnType<Ruler.Ruler["declaredGroups"]> extends Map<string, infer D> ? D : never;
type DeclaredRule = Declared["plan"]["rules"][number];
type SavedRule = NonNullable<Group["definition"]>["rules"][number];

export interface Listing {
  groups: Group[];
  series: Map<string, Series[]>;
  declared: Map<string, Declared>;
}

/**
 * Every group on the ruler with the state of its alerts, read in one transaction
 * through the ruler's view of its groups (a declared group listed whether or not
 * an evaluator has written it); each saved definition read back into values
 * through `read`.
 */
export async function readListing(
  ruler: Ruler.Ruler,
  ctx: Parameters<Store["transaction"]>[2],
  read: (definition: NonNullable<Group["definition"]>) => NonNullable<Group["definition"]>,
): Promise<Listing> {
  const declared = ruler.declaredGroups();
  const series = new Map<string, Series[]>();
  const groups = await ruler.store.transaction(
    undefined,
    async (tx) => {
      const rows = ruler.effectiveGroups(await tx.groups({}));
      for (const row of rows) series.set(row.id, await tx.series({ group: row.id }));
      return rows;
    },
    ctx,
  );
  return { groups: groups.map((group) => (group.definition ? { ...group, definition: read(group.definition) } : group)), series, declared };
}

const NEVER = "0001-01-01T00:00:00Z";
const iso = (ms: number | null) => (ms === null ? NEVER : new Date(ms).toISOString());
const seconds = (ms: number) => ms / 1000;

/** A value as the API writes it: text, a non-finite one as Prometheus spells it. */
function valueText(value: number | string): string {
  if (typeof value === "string") return value;
  if (Number.isNaN(value)) return "NaN";
  return value === Infinity ? "+Inf" : value === -Infinity ? "-Inf" : String(value);
}

/** A duration of a definition read back into values. */
function secondsOf(duration: unknown): number {
  return isCelDuration(duration) ? Number(durationNanos(duration)) / 1e9 : 0;
}

/** An annotation as its author wrote it: the text of a `Text`, or the pattern's JSON when it has none. */
function annotationText(value: unknown): string {
  if (typeof value === "string") return value;
  const text = (value as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text : JSON.stringify(value);
}

function annotationsOf(annotations: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(annotations).map(([name, value]) => [name, annotationText(value)]));
}

function alertOf(series: Series) {
  return {
    labels: series.labels,
    annotations: series.annotations,
    state: series.state,
    activeAt: iso(series.activeAt),
    value: valueText(series.value),
  };
}

function stateOf(alerts: Series[]): "firing" | "pending" | "inactive" {
  if (alerts.some((s) => s.state === "firing")) return "firing";
  return alerts.length > 0 ? "pending" : "inactive";
}

interface RuleFacts {
  type: "alerting" | "recording";
  query: string;
  duration: number;
  keepFiringFor: number;
  labels: Record<string, string>;
  annotations: Record<string, string>;
}

function declaredFacts(rule: DeclaredRule | undefined): RuleFacts {
  if (rule?.alerting) {
    return {
      type: "alerting",
      query: "",
      duration: seconds(rule.alerting.forMs),
      keepFiringFor: seconds(rule.alerting.keepFiringForMs),
      labels: {},
      annotations: annotationsOf(rule.alerting.annotations),
    };
  }
  return { type: rule?.record ? "recording" : "alerting", query: "", duration: 0, keepFiringFor: 0, labels: {}, annotations: {} };
}

function savedFacts(rule: SavedRule | undefined): RuleFacts {
  if (rule?.type === "alerting") {
    return {
      type: "alerting",
      query: rule.source,
      duration: secondsOf(rule.for),
      keepFiringFor: secondsOf(rule.keepFiringFor),
      labels: rule.labels ?? {},
      annotations: annotationsOf(rule.annotations ?? {}),
    };
  }
  return { type: "recording", query: rule?.source ?? "", duration: 0, keepFiringFor: 0, labels: {}, annotations: {} };
}

export interface RuleFilter {
  type?: "alert" | "record";
  ruleNames: string[];
  groupNames: string[];
  files: string[];
  excludeAlerts: boolean;
}

/** `/api/v1/rules`: each group with its rules in Prometheus' fields, plus the id, whether it is declared and its version. */
export function rulesData(listing: Listing, filter: RuleFilter) {
  const groups = listing.groups
    .map((group) => {
      const declared = group.declaration !== null;
      const file = declared ? "declared" : "saved";
      const plan = listing.declared.get(group.name)?.plan;
      const alerts = listing.series.get(group.id) ?? [];
      const rules = group.rules
        .map((record) => {
          const facts = declared
            ? declaredFacts(plan?.rules.find((rule) => rule.name === record.name))
            : savedFacts(group.definition?.rules.find((rule) => rule.name === record.name));
          const held = alerts.filter((s) => s.rule === record.name);
          const common = {
            id: record.id,
            name: record.name,
            query: facts.query,
            enabled: record.enabled,
            health: record.health === "error" ? "err" : record.health,
            ...(record.lastError === null ? {} : { lastError: record.lastError }),
            evaluationTime: seconds(record.durationMs ?? 0),
            lastEvaluation: iso(record.lastEvaluatedAt),
            labels: facts.labels,
          };
          if (facts.type === "recording") return { ...common, type: "recording" as const };
          return {
            ...common,
            state: stateOf(held),
            duration: facts.duration,
            keepFiringFor: facts.keepFiringFor,
            annotations: facts.annotations,
            alerts: filter.excludeAlerts ? [] : held.map(alertOf),
            type: "alerting" as const,
          };
        })
        .filter((rule) => filter.type === undefined || (filter.type === "alert") === (rule.type === "alerting"))
        .filter((rule) => filter.ruleNames.length === 0 || filter.ruleNames.includes(rule.name));
      return {
        id: group.id,
        name: group.name,
        file,
        declared,
        version: group.version,
        rules,
        interval: seconds(group.intervalMs),
        limit: (declared ? plan?.limit : group.definition?.limit) ?? 0,
        evaluationTime: seconds(group.lastEvaluation?.durationMs ?? 0),
        lastEvaluation: iso(group.lastEvaluation?.at ?? null),
      };
    })
    .filter((group) => filter.groupNames.length === 0 || filter.groupNames.includes(group.name))
    .filter((group) => filter.files.length === 0 || filter.files.includes(group.file))
    .filter((group) => group.rules.length > 0 || (filter.ruleNames.length === 0 && filter.type === undefined));
  return { groups };
}

/** `/api/v1/alerts`: every alert pending or firing, in group then rule order. */
export function alertsData(listing: Listing) {
  const alerts = listing.groups.flatMap((group) => {
    const held = listing.series.get(group.id) ?? [];
    return group.rules.flatMap((record) => held.filter((s) => s.rule === record.name).map(alertOf));
  });
  return { alerts };
}
