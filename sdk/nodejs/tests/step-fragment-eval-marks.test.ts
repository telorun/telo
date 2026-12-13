import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ManualClock, StepEngine, type Step, type StepEngineContext } from "../src/index.js";

/**
 * The step fragments say which of a step's fields hold an expression; the step
 * engine is what evaluates them. Every field the engine evaluates carries a
 * field-level region in the fragments, and every field it reads as written is
 * either a compile-time field (`x-telo-eval: compile`, evaluated once before the
 * engine sees it) or a literal.
 */

const FRAGMENTS = new URL("../../builtins/fragments/", import.meta.url);
const fragment = (name: string): Record<string, any> => JSON.parse(readFileSync(new URL(`${name}.json`, FRAGMENTS), "utf8"));

type Mark = "region" | "compile" | "literal";

const markOf = (field: Record<string, any>): Mark =>
  field["x-telo-context"] !== undefined ? "region" : field["x-telo-eval"] === "compile" ? "compile" : "literal";

/** A field holding steps is the grammar's nesting, not a value. */
const holdsSteps = (field: Record<string, any>): boolean =>
  [field.items, field.additionalProperties?.items].some((items) => items?.$ref === "telo://manifest#/$defs/Step");

/** Every value field of the step grammar, `<statement>.<field>`, with its mark. */
function fragmentMarks(): Map<string, Mark> {
  const marks = new Map<string, Mark>();
  const add = (prefix: string, properties: Record<string, any>) => {
    for (const [key, field] of Object.entries(properties)) {
      if (holdsSteps(field)) continue;
      if (field.$ref === "telo://manifest#/$defs/RetryPolicy") add(`${prefix}${key}.`, fragment("RetryPolicy").properties);
      else if (field.type === "array" && field.items?.properties) add(`${prefix}${key}[].`, field.items.properties);
      else marks.set(`${prefix}${key}`, markOf(field));
    }
  };
  const step = fragment("Step");
  add("step.", step.properties);
  add("invoke.", fragment("InvokeStep").properties);
  for (const branch of step.oneOf) if (branch.properties) add(`${branch.required[0]}.`, branch.properties);
  return marks;
}

const MARKS = fragmentMarks();

/** What the engine gets back for each field it evaluates. */
const ANSWERS: Record<string, unknown> = {
  "if.if": false,
  "if.elseif[].if": true,
  "while.while": false,
  "switch.switch": "a",
  "try.when": true,
  "throw.throw": { code: "STOP" },
  "value.value": 1,
  "invoke.when": true,
  "invoke.inputs": {},
  "invoke.retry.retryAfter": null,
};

function run() {
  const written = new Set<string>();
  const expanded = new Set<string>();
  const unmarked: unknown[] = [];
  /** A field's value: a marker the host recognises for a field marked with a
   *  region, the value an author writes for any other. */
  const field = (label: string, raw: unknown): unknown => {
    written.add(label);
    return MARKS.get(label) === "region" ? { label } : raw;
  };
  const context = {
    clock: new ManualClock(0),
    expandValue: (value: unknown) => {
      const label = (value as { label?: unknown } | null)?.label;
      if (typeof label !== "string" || !(label in ANSWERS)) {
        unmarked.push(value);
        return value;
      }
      expanded.add(label);
      return ANSWERS[label];
    },
    invoke: async () => {
      throw new Error("unused: every target is a live instance");
    },
    invokeResolved: async () => {
      throw new Error("unused: every target is a live instance");
    },
    ensureKindRef: () => {
      throw new Error("unused: every target is a live instance");
    },
  } as unknown as StepEngineContext;

  let calls = 0;
  const target = {
    invoke: async () => {
      calls += 1;
      if (calls === 1) throw new Error("first attempt");
      return { ok: true };
    },
  };
  const statements: unknown[] = [
    {
      name: field("step.name", "branching"),
      if: field("if.if", false),
      then: [],
      elseif: [{ if: field("if.elseif[].if", true), then: [] }],
      else: [],
    },
    { name: "looping", while: field("while.while", false), do: [] },
    { name: "choosing", switch: field("switch.switch", "a"), cases: { a: [] }, default: [] },
    { name: "guarded", when: field("try.when", true), try: [], catch: [], finally: [] },
    { name: "computing", value: field("value.value", 1) },
    { __emitted: field("step.__emitted", { repeat: "repeated", key: "k" }), value: field("value.value", 1) },
    {
      name: field("invoke.name", "calling"),
      invoke: field("invoke.invoke", target),
      inputs: field("invoke.inputs", {}),
      when: field("invoke.when", true),
      timeout: field("invoke.timeout", 1000),
      retry: {
        attempts: field("invoke.retry.attempts", 1),
        initialDelay: field("invoke.retry.initialDelay", 1),
        factor: field("invoke.retry.factor", 2),
        maxDelay: field("invoke.retry.maxDelay", 1000),
        jitter: field("invoke.retry.jitter", "none"),
        nonRetryable: field("invoke.retry.nonRetryable", []),
        retryAfter: field("invoke.retry.retryAfter", null),
        delay: field("invoke.retry.delay", "1ms"),
      },
    },
    { __emitted: field("invoke.__emitted", { repeat: "calls", key: "k" }), invoke: target, inputs: field("invoke.inputs", {}) },
  ];
  const failing = [
    { name: "failing", throw: field("throw.throw", { code: "STOP" }) },
    { name: "again", rethrow: field("rethrow.rethrow", {}) },
  ];
  return { statements, failing, context, written, expanded, unmarked };
}

/** Runs `steps`, moving the clock on until it settles, so every retry wait passes. */
async function settle(engine: StepEngine, clock: ManualClock, steps: unknown[]): Promise<void> {
  let settled = false;
  const running = engine.executeSteps(steps as Step[], {}, undefined, {}).finally(() => (settled = true));
  running.catch(() => {});
  while (!settled) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    clock.advance(1);
  }
  await running;
}

describe("the step fragments' marks", () => {
  it("are a region exactly where the engine evaluates, and compile or literal where it reads as written", async () => {
    const { statements, failing, context, written, expanded, unmarked } = run();
    const engine = new StepEngine(context, { kind: "Sequence", resourceName: "body" });
    await settle(engine, context.clock as ManualClock, statements);
    for (const statement of failing) {
      await expect(settle(engine, context.clock as ManualClock, [statement])).rejects.toBeDefined();
    }

    const labelled = (mark: Mark) => [...MARKS].filter(([, m]) => m === mark).map(([label]) => label).sort();
    expect([...written].sort()).toEqual([...MARKS.keys()].sort());
    expect(unmarked).toEqual([]);
    expect([...expanded].sort()).toEqual(labelled("region"));
    expect([...written].filter((label) => !expanded.has(label)).sort()).toEqual(
      [...labelled("compile"), ...labelled("literal")].sort(),
    );
    expect(labelled("compile")).toEqual([
      "invoke.retry.attempts",
      "invoke.retry.delay",
      "invoke.retry.factor",
      "invoke.retry.initialDelay",
      "invoke.retry.jitter",
      "invoke.retry.maxDelay",
      "invoke.retry.nonRetryable",
      "invoke.timeout",
    ]);
  });
});
