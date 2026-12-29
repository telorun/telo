import { createHash } from "node:crypto";
import {
  durationNanos,
  isCelDuration,
  isCelTimestamp,
  isCompiledValue,
  timestampMillis,
  Stream,
  type CelTimestamp,
  type InvokeContext,
  type TextRecord,
} from "@telorun/sdk";

export type NoDataMode = "noData" | "alerting" | "ok" | "keepLast";
export type ErrorMode = "error" | "alerting" | "ok" | "keepLast";

/** One sample as a source answers it. */
export interface Sample {
  labels: Record<string, unknown>;
  value: unknown;
}

/** What an alerting rule's expressions say of each sample of one evaluation. */
export interface SampleJudgement {
  /** Whether the sample is active; true without a condition. */
  holds(sample: Sample): boolean;
  /** The rule's labels over the sample, as written values. */
  labels(sample: Sample): Record<string, unknown>;
  /** Spends units on work done for the evaluation, or fails naming `subject` once they are past its limit.
   *  It and `spent` are absent for a declared rule, which is not metered. */
  charge?(units: number, subject: () => string): void;
  /** The cost units spent so far. */
  readonly spent?: number;
}

/** What an alerting rule decides, declared or saved alike. */
export interface AlertingBehaviour {
  /** Judges the samples of one evaluation, `count` of them. */
  judging(count: number): SampleJudgement;
  annotations: Record<string, TextRecord>;
  forMs: number;
  keepFiringForMs: number;
  onNoData: NoDataMode;
  onError: ErrorMode;
}

/**
 * One rule as the evaluation reads it. A declared rule's controller and a saved
 * rule's prepared declaration each build one, so both run through one
 * evaluation.
 */
export interface RuleView {
  name: string;
  /** Calls the rule's source at `time`; answers what it answered. */
  query(time: CelTimestamp, ctx: InvokeContext): Promise<unknown>;
  alerting?: AlertingBehaviour;
  /** A recording rule's write. */
  record?(time: CelTimestamp, samples: unknown, ctx: InvokeContext): Promise<void>;
}

/** A group ready to evaluate: its settings and its rules in order. */
export interface GroupPlan {
  name: string;
  intervalMs: number;
  queryOffsetMs: number;
  limit: number;
  digest: string;
  rules: RuleView[];
}

/** The SHA-256 of a value's canonical JSON: keys sorted, an expression as its source. */
export function digestOf(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function canonical(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value === "number" || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (isCompiledValue(value)) return canonical({ expression: value.source ?? null });
  if (isCelDuration(value)) return canonical({ duration: durationNanos(value) });
  if (isCelTimestamp(value)) return canonical({ timestamp: timestampMillis(value) });
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return canonical(String(value));
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, member]) => member !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${canonical(member)}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

/** A label value as an alert carries it. */
export function labelText(value: unknown, describe: () => string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value);
  throw new Error(`${describe()} is not a string, number or boolean`);
}

/** The identity of a label set. */
export function fingerprintOf(labels: Record<string, string>): string {
  return digestOf(labels).slice(0, 32);
}

/** The `samples` of a source's answer, or nothing for a null answer. */
export function samplesOf(answer: unknown): unknown {
  if (answer === null || answer === undefined) return undefined;
  if (typeof answer !== "object" || !("samples" in answer)) throw new Error("the source's answer has no 'samples'");
  return (answer as { samples: unknown }).samples;
}

function checkedSample(item: unknown, index: number): Sample {
  if (!item || typeof item !== "object" || typeof (item as Sample).labels !== "object" || (item as Sample).labels === null) {
    throw new Error(`sample ${index} of the source's answer has no labels`);
  }
  return item as Sample;
}

/** Every sample of a source's answer: a list, a stream, or nothing for null. */
export async function readSamples(answer: unknown): Promise<Sample[]> {
  const samples = samplesOf(answer);
  if (samples === undefined || samples === null) return [];
  const items: unknown[] = [];
  if (Array.isArray(samples)) items.push(...samples);
  else if (typeof (samples as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function") {
    for await (const item of samples as AsyncIterable<unknown>) items.push(item);
  } else throw new Error("the source answered neither a list nor a stream of samples");
  return items.map(checkedSample);
}

/** The samples handed on to a record target: a list as it is, a stream passed through as the target reads it, without being held. */
export interface RecordedSamples {
  samples: unknown;
  /** How many samples the target has read. */
  count(): number;
}

/** Holds the samples to the group's `limit` (0 sets none) and to having labels, as they are read. */
export function recordedSamples(answer: unknown, limit: number): RecordedSamples {
  const samples = samplesOf(answer);
  let read = 0;
  const admit = (item: unknown): Sample => {
    const sample = checkedSample(item, read);
    read += 1;
    if (limit > 0 && read > limit) throw new Error(`the rule produced more series than the group's limit of ${limit}`);
    return sample;
  };
  if (samples === undefined || samples === null) return { samples: [], count: () => 0 };
  if (Array.isArray(samples)) {
    const admitted = samples.map(admit);
    return { samples: admitted, count: () => read };
  }
  if (typeof (samples as AsyncIterable<unknown>)[Symbol.asyncIterator] !== "function") {
    throw new Error("the source answered neither a list nor a stream of samples");
  }
  return {
    samples: new Stream(
      (async function* () {
        for await (const item of samples as AsyncIterable<unknown>) yield admit(item);
      })(),
    ),
    count: () => read,
  };
}
