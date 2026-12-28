import type { InvokeContext } from "@telorun/sdk";
import { ERR_DURABLE_SUSPENDED, ERR_INVOKE_CANCELLED, InvokeError } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { create as createAgent } from "../src/ai-agent-controller.js";
import { create as createAgentStream } from "../src/ai-agent-stream-controller.js";
import { create as createSubagent } from "../src/ai-subagent-controller.js";
import type { AgentStreamPart, ModelInvokeInput } from "../src/types.js";
import { tracingContext, type RecordedSpan } from "./recorded-spans.js";
import { bufferedModel, ctx, provider, streamingModel, USAGE, type CallPlan, type Seen } from "./scripted-agents.js";

/**
 * What a manifest cannot state of a tree of subagents: the spans it opens, a run
 * stopped while a subagent works, and a task or a suspension timed inside one.
 */

/** One model answering each conversation by its first user message. */
function byPrompt<R>(models: Record<string, { invoke(input: ModelInvokeInput, c?: InvokeContext): Promise<R> }>) {
  return {
    snapshot: () => ({ model: "echo-1" }),
    invoke: (input: ModelInvokeInput, invokeCtx?: InvokeContext) =>
      models[String(input.messages.find((m) => m.role === "user")!.content)]!.invoke(input, invokeCtx),
  };
}

const delegate = (prompt: string, id: string, type?: string): CallPlan => ({
  tools: [{ name: "run_subagent", id, args: { prompt, ...(type ? { subagent_type: type } : {}) } }],
});

const turn = () => new Promise((resolve) => setImmediate(resolve));

const nothing = (): Seen => ({ inputs: [] });

/** Read the stream until its first `message`, then leave the next read pending. */
async function readIntoTheCalls(output: AsyncIterable<AgentStreamPart>) {
  const iterator = output[Symbol.asyncIterator]();
  for (let step = await iterator.next(); step.value?.type !== "message"; step = await iterator.next()) {
    if (step.done) throw new Error("the stream ended before a 'message' part");
  }
  const pending = iterator.next();
  pending.catch(() => undefined);
  return { iterator, pending };
}

/** A span as `<label> under <its parent's label>`, with what names a subagent. */
function placed(spans: RecordedSpan[]) {
  return spans
    .filter((span) => !span.label.startsWith("chat"))
    .map((span) => ({
      span: span.label,
      under: spans.find((other) => other.id === span.parent)?.label,
      agent: span.opened["gen_ai.agent.name"],
      depth: span.opened["ai.agent.depth"],
    }));
}

const inputTokens = (span: RecordedSpan) => (span.settled!["gen_ai.usage.input_tokens"] as number) ?? 0;

describe("a run with subagents", () => {
  it("nests a span per subagent, named as it was started, whose own usages add up to the run's", async () => {
    const { ctx: traced, spans } = tracingContext();
    const seen = nothing();
    const researcher = await createSubagent({ metadata: { name: "webResearcher" }, description: "Looks things up." });
    const agent = await createAgent(
      {
        metadata: { name: "assistant" },
        model: byPrompt({
          go: bufferedModel([delegate("general", "c1"), delegate("fails", "c2"), { answer: "done" }], seen),
          general: bufferedModel([delegate("named", "g1", "researcher"), { answer: "done" }], seen),
          named: bufferedModel([{ tools: [{ name: "work", id: "n1" }] }, { answer: "found" }], seen),
          fails: {
            invoke: async () => {
              throw new InvokeError("ERR_MODEL_UNAVAILABLE", "down");
            },
          },
        }),
        subagents: { types: { researcher: { subagent: researcher } } },
        toolProviders: [{ provider: provider(async () => "worked") }],
      },
      traced,
    );
    const { usage } = await agent.invoke({ prompt: "go" });

    expect(placed(spans)).toEqual([
      { span: "invoke_agent assistant", agent: "assistant" },
      { span: "execute_tool run_subagent", under: "invoke_agent assistant" },
      { span: "invoke_agent assistant", under: "execute_tool run_subagent", agent: "assistant", depth: 1 },
      { span: "execute_tool run_subagent", under: "invoke_agent assistant" },
      { span: "invoke_agent researcher", under: "execute_tool run_subagent", agent: "researcher", depth: 2 },
      { span: "execute_tool work", under: "invoke_agent researcher" },
      { span: "execute_tool run_subagent", under: "invoke_agent assistant" },
      { span: "invoke_agent assistant", under: "execute_tool run_subagent", agent: "assistant", depth: 1 },
    ]);
    const runs = spans.filter((span) => span.label.startsWith("invoke_agent"));
    expect(runs.map((span) => [span.outcome, inputTokens(span)])).toEqual([
      ["ok", 3 * USAGE.promptTokens],
      ["ok", 2 * USAGE.promptTokens],
      ["ok", 2 * USAGE.promptTokens],
      ["rejected", 0],
    ]);
    expect(runs.reduce((sum, span) => sum + inputTokens(span), 0)).toBe(usage.promptTokens);
  });

  it("stopped by its consumer, cancels the model call of a subagent at depth 2 and keeps what was billed on the spans", async () => {
    const { ctx: traced, spans } = tracingContext();
    const deepest = nothing();
    const agent = await createAgentStream(
      {
        metadata: { name: "assistant" },
        model: byPrompt({
          go: streamingModel([delegate("one", "c1")], nothing()),
          one: streamingModel([delegate("two", "o1")], nothing()),
          two: streamingModel([{ answer: "partial" }], deepest, 0),
        }),
        subagents: {},
      },
      traced,
    );
    const { iterator, pending } = await readIntoTheCalls((await agent.invoke({ prompt: "go" })).output);
    while (deepest.inputs.length === 0) await turn();

    await iterator.return!();

    await expect(pending).rejects.toMatchObject({ code: ERR_INVOKE_CANCELLED });
    expect(
      spans
        .filter((span) => span.label.startsWith("invoke_agent"))
        .map((span) => [span.opened["ai.agent.depth"], span.outcome, inputTokens(span)]),
    ).toEqual([
      [undefined, "cancelled", USAGE.promptTokens],
      [1, "cancelled", USAGE.promptTokens],
      [2, "cancelled", 0],
    ]);
  });

  it("stopped by its consumer, cancels a subagent's background task and ends once its tool has returned", async () => {
    let started = false;
    let returned = false;
    const tool = provider(async (_args, invokeCtx) => {
      started = true;
      await new Promise<void>((resolve) => invokeCtx!.cancellation.onCancelled(() => resolve()));
      await turn();
      returned = true;
    });
    const agent = await createAgentStream(
      {
        metadata: { name: "assistant" },
        model: byPrompt({
          go: streamingModel([delegate("task", "c1")], nothing()),
          task: streamingModel([{ tools: [{ name: "work", id: "t1", args: { run_in_background: true } }] }, { answer: "waiting" }], nothing()),
        }),
        subagents: {},
        toolProviders: [{ provider: tool, background: {} }],
      },
      ctx,
    );
    const { iterator } = await readIntoTheCalls((await agent.invoke({ prompt: "go" })).output);
    while (!started) await turn();

    await iterator.return!();

    expect(returned).toBe(true);
  });

  it("is answered by a subagent only once its background task has ended and was told", async () => {
    const seen = nothing();
    let finish!: (value: unknown) => void;
    const task = streamingModel(
      [
        { tools: [{ name: "work", id: "t1", args: { run_in_background: true } }] },
        { answer: "it is being written" },
        { answer: "it is written" },
      ],
      seen,
    );
    const agent = await createAgent(
      {
        metadata: { name: "assistant" },
        model: bufferedModel([delegate("task", "c1"), { answer: "done" }], nothing()),
        subagents: {
          model: {
            invoke: async (input: ModelInvokeInput, invokeCtx?: InvokeContext) => {
              // The first final reply is on its way when the tool returns.
              if (seen.inputs.length === 1) setImmediate(() => finish("the report"));
              return task.invoke(input, invokeCtx);
            },
          },
        },
        toolProviders: [{ provider: provider(() => new Promise((resolve) => (finish = resolve))), background: {} }],
      },
      ctx,
    );

    const { toolResults } = await agent.invoke({ prompt: "go" });

    expect(toolResults).toEqual([{ toolCallId: "c1", name: "run_subagent", content: "it is written" }]);
    expect(seen.inputs[2]!.messages.slice(-2).map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(JSON.stringify(seen.inputs[2]!.messages.at(-1))).toContain("the report");
  });

  it("raises a suspension of a subagent's tool as its own, whatever `onToolError` says", async () => {
    const agent = await createAgent(
      {
        metadata: { name: "assistant" },
        model: byPrompt({
          go: bufferedModel([delegate("one", "c1")], nothing()),
          one: bufferedModel([delegate("two", "o1")], nothing()),
          two: bufferedModel([{ tools: [{ name: "work", id: "t1" }] }], nothing()),
        }),
        subagents: {},
        toolProviders: [
          {
            provider: provider(async () => {
              throw new InvokeError(ERR_DURABLE_SUSPENDED, "parked");
            }),
          },
        ],
      },
      ctx,
    );
    await expect(agent.invoke({ prompt: "go" })).rejects.toMatchObject({ code: ERR_DURABLE_SUSPENDED });
  });
});
