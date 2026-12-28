import {
  CelCostBudget,
  formatDuration,
  InvokeError,
  isCelDuration,
  RuntimeError,
  toPlainJson,
  writePlainJson,
  type InvokeContext,
  type PreparedDeclaration,
  type ResourceContext,
  type TextRecord,
} from "@telorun/sdk";
import { durationMs } from "./instants.js";
import { digestOf, type ErrorMode, type GroupPlan, type NoDataMode, type RuleView, type Sample } from "./rule-view.js";
import type { GroupDefinition, RuleDefinition } from "./store-contract.js";

/** One finding about a group, its pointer into the input that named the group. */
export interface GroupIssue {
  pointer: string;
  code: string;
  message: string;
}

/** A group as an operation's input holds it: durations as values, and `source` / `record` possibly inline. */
export interface GroupInput {
  name: string;
  interval: unknown;
  queryOffset?: unknown;
  limit?: unknown;
  rules?: RuleInput[];
}

export interface RuleInput {
  type: "alerting" | "recording";
  name: string;
  source: unknown;
  inputs?: Record<string, unknown>;
  condition?: string;
  for?: unknown;
  keepFiringFor?: unknown;
  labels?: Record<string, string>;
  annotations?: Record<string, unknown>;
  onNoData?: NoDataMode;
  onError?: ErrorMode;
  record?: unknown;
}

/** The cost units one evaluation of a saved rule may spend, over all its samples, and what each sample adds. */
const EVALUATION_COST = 1_000_000;
export const SAMPLE_COST = 1_000;

/** How a saved rule reaches what its keys name: the ruler's own slots. */
export interface StoredRuleCalls {
  query(source: string, inputs: Record<string, unknown>, time: unknown, ctx: InvokeContext): Promise<unknown>;
  record(target: string, time: unknown, samples: unknown, ctx: InvokeContext): Promise<void>;
}

/** A prepared group: its findings, and with none the declaration, until released. */
export interface PreparedGroup {
  issues: GroupIssue[];
  declaration?: PreparedDeclaration;
}

function durationText(value: unknown): string {
  if (isCelDuration(value)) return formatDuration(value);
  if (typeof value === "number") return `${value}ms`;
  if (typeof value === "string") return value;
  throw new Error(`a duration is ${typeof value}, not a duration`);
}

/** The group as it is stored and digested: every default filled, every value in its plain encoding. */
export function groupDefinitionOf(input: GroupInput): GroupDefinition {
  return {
    name: input.name,
    interval: durationText(input.interval),
    queryOffset: durationText(input.queryOffset ?? "0s"),
    limit: Number(input.limit ?? 0),
    rules: (input.rules ?? []).map(ruleDefinitionOf),
  };
}

function ruleDefinitionOf(rule: RuleInput): RuleDefinition {
  const common = { name: rule.name, source: rule.source as string, inputs: toPlainJson(rule.inputs ?? {}) as Record<string, unknown> };
  if (rule.type === "recording") return { type: "recording", ...common, record: rule.record as string };
  return {
    type: "alerting",
    ...common,
    ...(rule.condition !== undefined ? { condition: rule.condition } : {}),
    for: durationText(rule.for ?? "0s"),
    keepFiringFor: durationText(rule.keepFiringFor ?? "0s"),
    labels: rule.labels ?? {},
    annotations: rule.annotations ?? {},
    onNoData: rule.onNoData ?? "noData",
    onError: rule.onError ?? "error",
  };
}

/** The digest of one rule's definition, which a rule event carries. */
export function ruleDigestOf(rule: RuleDefinition): string {
  return digestOf(rule);
}

const json = (value: unknown) => writePlainJson(value);

function escape(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** A group as the `RuleGroup` declaration it stands for, its rules inline: a condition `!cel`, each label value `!interpolate`. */
export function groupDocument(group: GroupDefinition | GroupInput): string {
  const lines = [
    "kind: Self.RuleGroup",
    `name: ${json(group.name)}`,
    `interval: ${json(durationText(group.interval))}`,
    `queryOffset: ${json(durationText(group.queryOffset ?? "0s"))}`,
    `limit: ${json(Number(group.limit ?? 0))}`,
    "rules:",
  ];
  const rules = (group.rules ?? []) as RuleInput[];
  if (rules.length === 0) lines[lines.length - 1] = "rules: []";
  for (const rule of rules) {
    lines.push(`  - kind: ${rule.type === "recording" ? "Self.RecordingRule" : "Self.AlertingRule"}`);
    lines.push(`    name: ${json(rule.name)}`);
    if (typeof rule.source === "object" && rule.source !== null) lines.push(`    source: ${json(rule.source)}`);
    lines.push(`    inputs: ${json(rule.inputs ?? {})}`);
    if (rule.type === "recording") {
      if (typeof rule.record === "object" && rule.record !== null) lines.push(`    record: ${json(rule.record)}`);
      continue;
    }
    if (rule.condition !== undefined) lines.push(`    condition: !cel ${json(rule.condition)}`);
    lines.push(`    for: ${json(durationText(rule.for ?? "0s"))}`);
    lines.push(`    keepFiringFor: ${json(durationText(rule.keepFiringFor ?? "0s"))}`);
    const labels = Object.entries(rule.labels ?? {}).map(([name, value]) => `${json(name)}: !interpolate ${json(value)}`);
    lines.push(`    labels: { ${labels.join(", ")} }`);
    lines.push(`    annotations: ${json(rule.annotations ?? {})}`);
    lines.push(`    onNoData: ${json(rule.onNoData ?? "noData")}`);
    lines.push(`    onError: ${json(rule.onError ?? "error")}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Where the document's reference sites are filled from, below `ruler` — the ruler's own `store`, `sources/<key>` and `recordTargets/<key>`. */
function referencesOf(group: GroupDefinition | GroupInput, ruler: string): Record<string, string> {
  const references: Record<string, string> = { "/store": `${ruler}/store` };
  for (const [index, rule] of ((group.rules ?? []) as RuleInput[]).entries()) {
    if (typeof rule.source === "string") references[`/rules/${index}/source`] = `${ruler}/sources/${escape(rule.source)}`;
    if (rule.type === "recording" && typeof rule.record === "string") {
      references[`/rules/${index}/record`] = `${ruler}/recordTargets/${escape(rule.record)}`;
    }
  }
  return references;
}

/** A document pointer as a pointer into the group as written: a rule's `kind` is its `type`. */
function inputPointer(pointer: string | undefined, base: string): string {
  if (!pointer) return base;
  return `${base}${pointer.replace(/^(\/rules\/\d+)\/kind$/, "$1/type")}`;
}

/**
 * Prepares a group through `ctx`, whose declaration holds the ruler at the
 * self-relative pointer `ruler`. Every
 * error finding is an issue whose pointer is rebased under `base`; with none,
 * the declaration, which the caller releases.
 */
export async function prepareGroup(
  ctx: ResourceContext,
  group: GroupDefinition | GroupInput,
  ruler: string,
  base: string,
): Promise<PreparedGroup> {
  if (typeof ctx.prepareDeclaration !== "function") {
    throw new RuntimeError(
      "ERR_CONTROLLER_HOST_INCOMPATIBLE",
      "AlertRules: this runtime cannot validate a rule group saved at run time; run it on a telo that offers ctx.prepareDeclaration.",
    );
  }
  const result = await ctx.prepareDeclaration(groupDocument(group), { references: referencesOf(group, ruler) });
  const issues = result.diagnostics
    .filter((finding) => finding.severity === "error")
    .map((finding) => ({ pointer: inputPointer(finding.pointer, base), code: finding.code, message: finding.message }));
  return result.declaration ? { issues, declaration: result.declaration } : { issues };
}

/** The issues of a group that no longer prepares, as one rule error. */
export function issuesText(issues: readonly GroupIssue[]): string {
  return issues.map((issue) => `${issue.pointer || "/"}: [${issue.code}] ${issue.message}`).join("; ");
}

interface PreparedGroupManifest {
  interval?: unknown;
  queryOffset?: unknown;
  rules?: PreparedRuleManifest[];
}

interface PreparedRuleManifest {
  inputs?: Record<string, unknown>;
  condition?: unknown;
  for?: unknown;
  keepFiringFor?: unknown;
  labels?: Record<string, unknown>;
  annotations?: Record<string, TextRecord>;
  onNoData?: NoDataMode;
  onError?: ErrorMode;
}

/** The plan a prepared group is evaluated by, each rule calling what its keys name through `calls`. */
export function planOf(definition: GroupDefinition, digest: string, declaration: PreparedDeclaration, calls: StoredRuleCalls): GroupPlan {
  const manifest = declaration.manifest as unknown as PreparedGroupManifest;
  return {
    name: definition.name,
    intervalMs: preparedIntervalMs(declaration),
    queryOffsetMs: durationMs(manifest.queryOffset ?? 0, `saved group "${definition.name}": 'queryOffset'`),
    limit: definition.limit,
    digest,
    rules: definition.rules.map((rule, index) => ruleViewOf(rule, manifest.rules?.[index] ?? {}, declaration, calls)),
  };
}

/** The interval of a prepared group, as its declaration holds it. */
export function preparedIntervalMs(declaration: PreparedDeclaration): number {
  const manifest = declaration.manifest as unknown as PreparedGroupManifest;
  return durationMs(manifest.interval, `saved group "${String(declaration.manifest.name)}": 'interval'`);
}

function ruleViewOf(rule: RuleDefinition, manifest: PreparedRuleManifest, declaration: PreparedDeclaration, calls: StoredRuleCalls): RuleView {
  const inputs = manifest.inputs ?? {};
  const query: RuleView["query"] = (time, ctx) => calls.query(rule.source, inputs, time, ctx);
  if (rule.type === "recording") {
    return { name: rule.name, query, record: (time, samples, ctx) => calls.record(rule.record, time, samples, ctx) };
  }
  const describe = `rule "${rule.name}"`;
  return {
    name: rule.name,
    query,
    alerting: {
      judging: (count) => {
        const budget = new CelCostBudget(EVALUATION_COST + SAMPLE_COST * count);
        return {
          holds: (sample: Sample) => {
            if (manifest.condition === undefined) return true;
            const held = declaration.expandValue(manifest.condition, { sample }, budget);
            if (typeof held !== "boolean") throw new Error(`${describe}: 'condition' is not a boolean`);
            return held;
          },
          labels: (sample: Sample) => (declaration.expandValue(manifest.labels ?? {}, { sample }, budget) as Record<string, unknown>) ?? {},
          charge(units, subject) {
            if (units > budget.remaining) {
              budget.charge(budget.remaining);
              // As an expression past its budget reads.
              throw new InvokeError(
                "ERR_EVALUATION_LIMIT_EXCEEDED",
                `${subject()} failed: the evaluation costs more than its budget of ${budget.limit} units and was stopped`,
                { limit: "evaluation", maximum: budget.limit },
              );
            }
            budget.charge(units);
          },
          get spent() {
            return budget.spent;
          },
        };
      },
      annotations: manifest.annotations ?? {},
      forMs: durationMs(manifest.for ?? 0, `${describe}: 'for'`),
      keepFiringForMs: durationMs(manifest.keepFiringFor ?? 0, `${describe}: 'keepFiringFor'`),
      onNoData: manifest.onNoData ?? "noData",
      onError: manifest.onError ?? "error",
    },
  };
}
