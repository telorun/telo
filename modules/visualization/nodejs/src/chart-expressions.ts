/**
 * Evaluates a chart's channels over its rows with CEL's closure backend, which compiles no code,
 * so a chart draws under a content security policy without `unsafe-eval`.
 */

import {
  CelEnvironment,
  CelEvaluationError,
  celResultToPlainJson,
  isCelUint,
  parseExpression,
  registerFunctionCatalog,
  representBySchema,
  rootReferences,
  type CelCostBudget,
  type CelProgram,
} from "@telorun/cel";
import { ChartFailure } from "./chart-failure.js";
import { evaluationBudget, evaluationExceeded } from "./chart-limits.js";
import type { ChannelValue, ChartInput, MemberChain, RowsInput } from "./chart-input.js";
import { OriginReader, type ChannelOrigins, type Temporal, type ValueType } from "./channel-origins.js";

/** The row index of a mark that reads no row and is drawn once. */
export const NO_ROW = -1;

/** One channel of one mark: what it says of its values, and the value for each row. */
export interface Channel extends ChannelOrigins {
  readonly name: string;
  /** Two channels with one key are one expression, so one column. */
  readonly key: string;
  /** Reads neither `row` nor `previous`. */
  readonly fixed: boolean;
  /** Plain JSON, except that a number is a number or, past the exact range, a bigint. */
  at(row: number): unknown;
}

const text = new TextEncoder();
const utf8 = new TextDecoder();

let base: CelEnvironment | undefined;

/** `Visualization.Renderer`'s functions. */
function baseEnvironment(): CelEnvironment {
  if (base) return base;
  base = new CelEnvironment({ unlistedVariablesAreDyn: true });
  registerFunctionCatalog(base, {
    libraries: { base64: 1, json: 1 },
    handlers: {
      base64Encode: (value) => btoa(Array.from(text.encode(value), (byte) => String.fromCharCode(byte)).join("")),
      base64Decode: (value) => utf8.decode(Uint8Array.from(atob(value), (char) => char.charCodeAt(0))),
      json: (value) => JSON.stringify(celResultToPlainJson(value)) ?? "null",
    },
  });
  return base;
}

/** A result as a scale reads it: numbers stay numbers, whatever CEL holds them as. */
function plain(value: unknown): unknown {
  if (typeof value === "number") return Object.is(value, -0) ? 0 : value;
  const integer = typeof value === "bigint" ? value : isCelUint(value) ? value.value : undefined;
  if (integer !== undefined) return Number.isSafeInteger(Number(integer)) ? Number(integer) : integer;
  return celResultToPlainJson(value);
}

/** A value as JSON carries it, for a parameter or a drawing function. */
export const asJson = (value: unknown): unknown =>
  typeof value === "bigint" || (typeof value === "number" && !Number.isFinite(value)) ? String(value) : value;

const INSTANT = /^\d{4}-\d\d-\d\dT/;
const DAY = /^\d{4}-\d\d-\d\d$/;

function originsOfValue(value: unknown): ChannelOrigins {
  const temporal: Temporal | undefined =
    typeof value === "string" ? (DAY.test(value) ? "date" : INSTANT.test(value) ? "date-time" : undefined) : undefined;
  const type: ValueType | undefined = temporal !== undefined ? "time" :
    typeof value === "number" || typeof value === "bigint" ? "number" : value === null || value === undefined ? undefined : "category";
  return { claims: false, property: undefined, title: undefined, format: undefined, temporal, type };
}

/** What every expression of a chart may read whatever row it is over. */
export class ChartScope {
  private readonly activation: Record<string, unknown> = {};
  /** Shared by every expression of the chart. */
  private readonly costBudget: CelCostBudget;

  constructor(private readonly input: Pick<ChartInput, "roots" | "now" | "locale" | "timeZone" | "rows" | "overlays">) {
    this.costBudget = evaluationBudget(input);
    for (const [name, { value, schema }] of Object.entries(input.roots ?? {})) {
      this.activation[name] = schema === undefined ? value : representBySchema(value, schema);
    }
    const at = new Date(input.now).toISOString();
    this.activation.clock = { now: baseEnvironment().compile("timestamp(at)").evaluate({ at }) };
    this.activation.locale = { lang: input.locale, timeZone: input.timeZone };
  }

  /** The program of an expression, refused as the engine words it. */
  compile(expression: string, channel: string): { program: CelProgram; reads: readonly string[] } {
    const parsed = parseExpression(expression);
    const [refusal] = parsed.diagnostics;
    if (refusal) throw expressionFailure(channel, expression, new Error(refusal.message));
    try {
      return { program: baseEnvironment().compile(expression), reads: rootReferences(parsed.root) };
    } catch (error) {
      throw expressionFailure(channel, expression, error);
    }
  }

  /** A value the whole chart has one of, such as an end of a domain; undefined where it is null, or a plain path to a member that is not there. */
  once(value: ChannelValue, name: string): unknown {
    if (typeof value === "string" || "value" in value) return (typeof value === "string" ? value : value.value) ?? undefined;
    if (value.chain && this.namesNothing(value.chain)) return undefined;
    const { program } = this.compile(value.expression, name);
    try {
      return this.evaluate(program, {}) ?? undefined;
    } catch (error) {
      throw this.failure(name, value.expression, error);
    }
  }

  /** Whether a path ends at, or passes through, a member its root lacks or holds null in. A root that is not bound here, `row` among them, is left to the evaluator. */
  namesNothing({ root, path }: MemberChain): boolean {
    const roots = this.input.roots ?? {};
    if (!Object.hasOwn(roots, root)) return false;
    let at = roots[root]!.value;
    for (const step of path) {
      if (at === null || at === undefined) return true;
      if (typeof at !== "object" || Array.isArray(at)) return false;
      at = Object.hasOwn(at, step) ? (at as Record<string, unknown>)[step] : undefined;
    }
    return at === null || at === undefined;
  }

  evaluate(program: CelProgram, bound: Record<string, unknown>): unknown {
    return plain(program.evaluate({ ...this.activation, ...bound }, { costBudget: this.costBudget }));
  }

  /** Why an expression has no value here: its own failure, or that the chart's cost too much together. */
  failure(channel: string, expression: string, error: unknown): ChartFailure {
    if (error instanceof CelEvaluationError && error.code === "cost_budget_exhausted") return evaluationExceeded(this.costBudget.limit, error);
    return expressionFailure(channel, expression, error);
  }
}

function expressionFailure(channel: string, expression: string, error: unknown): ChartFailure {
  const reason = error instanceof Error ? error.message : String(error);
  return new ChartFailure(
    `\`${channel}\` does not evaluate: ${reason}`,
    error instanceof CelEvaluationError ? error.code : undefined,
    { channel, expression },
    { cause: error },
  );
}

/** The rows of the chart, or of one overlay, and every channel read over them. */
export class RowReader {
  private origins: OriginReader | undefined;
  private readonly held = new Map<string, Omit<Channel, "name">>();
  private readonly represented: { row: unknown; previous: unknown }[] = [];

  constructor(
    readonly input: RowsInput,
    private readonly scope: ChartScope,
  ) {
    if (input.previous !== undefined && input.previous.length !== input.rows.length) {
      throw new RangeError(`a chart has ${input.rows.length} rows and ${input.previous.length} previous ones; each row has one, or null`);
    }
  }

  read(name: string, value: ChannelValue): Channel {
    const written = typeof value === "string" ? { value } : value;
    const key = "expression" in written ? written.expression : JSON.stringify(written.value) ?? "null";
    const id = "expression" in written ? `!${key}` : key;
    let channel = this.held.get(id);
    if (channel === undefined) {
      if ("expression" in written) channel = this.evaluated(name, written);
      else {
        const fixed = typeof written.value === "bigint" ? plain(written.value) : (written.value ?? null);
        channel = { ...originsOfValue(fixed), key, fixed: true, at: () => fixed };
      }
      this.held.set(id, channel);
    }
    return { ...channel, name };
  }

  private evaluated(name: string, { expression, chain }: Extract<ChannelValue, { expression: string }>): Omit<Channel, "name"> {
    const { program, reads } = this.scope.compile(expression, name);
    const evaluate = (bound: Record<string, unknown>): unknown => {
      try {
        return this.scope.evaluate(program, bound);
      } catch (error) {
        throw this.scope.failure(name, expression, error);
      }
    };
    if (!reads.includes("row") && !reads.includes("previous")) {
      const value = chain && this.scope.namesNothing(chain) ? null : evaluate({});
      return { ...originsOfValue(value), key: expression, fixed: true, at: () => value };
    }
    this.origins ??= new OriginReader(baseEnvironment(), this.input);
    const path = chain?.root === "row" ? chain.path : undefined;
    const values = this.input.rows.map((row, index) => {
      let at: unknown = path === undefined ? undefined : row;
      for (const step of path ?? []) at = typeof at === "object" && at !== null && Object.hasOwn(at, step) ? (at as Record<string, unknown>)[step] : undefined;
      // A member the row lacks is refused by the evaluator, in its own words.
      return at === undefined ? evaluate(this.boundAt(index)) : at;
    });
    return { ...this.origins.read(expression), key: expression, fixed: false, at: (row) => values[row] };
  }

  private boundAt(index: number): { row: unknown; previous: unknown } {
    const { row: schema, rows, previous } = this.input;
    return (this.represented[index] ??= {
      row: representBySchema(rows[index], schema),
      previous: representBySchema(previous?.[index] ?? null, schema),
    });
  }
}
