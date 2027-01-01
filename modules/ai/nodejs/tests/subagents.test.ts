import type { InvokeContext } from "@telorun/sdk";
import { ERR_DURABLE_SUSPENDED, ERR_INVOKE_CANCELLED, InvokeError, ManualClock, createCancellationSource } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { create as createAgent } from "../src/ai-agent-controller.js";
import { create as createAgentStream } from "../src/ai-agent-stream-controller.js";
import { create as createSubagent } from "../src/ai-subagent-controller.js";
import { contentToText } from "../src/content.js";
import type { AgentStreamPart, ModelInvokeInput, StreamPart } from "../src/types.js";
import { tracingContext, type RecordedSpan } from "./recorded-spans.js";
import {
  bufferedModel,
  ctx,
  drain,
  provider,
  streamingModel,
  taskIdIn,
  USAGE,
  type CallPlan,
  type Seen,
} from "./scripted-agents.js";

/**
 * What a manifest cannot state of a tree of subagents: the spans it opens, a run
 * stopped while a subagent works, a task or a suspension timed inside one, and a
 * tool server that comes back between two starts.
 */

/** One model answering each conversation by its first user message. */
function byPrompt<R>(models: Record<string, { invoke(input: ModelInvokeInput, c?: InvokeContext): Promise<R> }>) {
  return {
    snapshot: () => ({ model: "echo-1" }),
    invoke: (input: ModelInvokeInput, invokeCtx?: InvokeContext) =>
      models[contentToText(input.messages.find((m) => m.role === "user")!.content)]!.invoke(input, invokeCtx),
  };
}

const delegate = (prompt: string, id: string, type?: string): CallPlan => ({
  tools: [{ name: "run_subagent", id, args: { prompt, ...(type ? { subagent_type: type } : {}) } }],
});

const turn = () => new Promise((resolve) => setImmediate(resolve));

const nothing = (): Seen => ({ inputs: [] });

/** Read the stream beside the test, as a subagent at work needs: it goes no faster
 *  than its reader. A read is left pending wherever the run waits. */
function readBeside(output: AsyncIterable<AgentStreamPart>) {
  const iterator = output[Symbol.asyncIterator]();
  const parts: AgentStreamPart[] = [];
  const ended = (async () => {
    for (let step = await iterator.next(); !step.done; step = await iterator.next()) parts.push(step.value);
  })();
  return { iterator, parts, ended };
}

/** A part as one line: a subagent's opens with its run's name. */
const lineOf = (part: AgentStreamPart) =>
  part.type === "subagent-part"
    ? `${part.subagentRun.name} ${part.subagentPart.type}`
    : "subagentRun" in part
      ? `${part.subagentRun.name} ${part.type} ${part.subagentRun.state}`
      : part.type;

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
    const researcher = await createSubagent({ metadata: { name: "webResearcher" }, description: "Looks things up." }, ctx);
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
    const { iterator, ended } = readBeside((await agent.invoke({ prompt: "go" })).output);
    while (deepest.inputs.length === 0) await turn();

    await iterator.return!();

    await ended;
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
    const { iterator, ended } = readBeside((await agent.invoke({ prompt: "go" })).output);
    while (!started) await turn();

    await iterator.return!();
    await ended;

    expect(returned).toBe(true);
  });

  it("holds a subagent where its reader pauses, and releases it when the reader stops", async () => {
    const seen = nothing();
    let ran = 0;
    const agent = await createAgentStream(
      {
        metadata: { name: "assistant" },
        model: byPrompt({
          go: streamingModel([delegate("task", "c1"), { answer: "done" }], nothing()),
          task: streamingModel([{ tools: [{ name: "work", id: "t1" }] }], seen),
        }),
        subagents: {},
        toolProviders: [{ provider: provider(async () => void ran++) }],
      },
      ctx,
    );
    const iterator = (await agent.invoke({ prompt: "go" })).output[Symbol.asyncIterator]();
    const readTo = async (line: string) => {
      for (let step = await iterator.next(); !step.done; step = await iterator.next()) {
        if (lineOf(step.value) === line) return;
      }
      throw new Error(`the stream ended before '${line}'`);
    };

    await readTo("assistant message");
    // Everything here runs on promises alone, so one turn of the loop is all of it.
    await turn();
    expect([seen.inputs.length, ran]).toEqual([1, 0]);

    await readTo("assistant tool-result");
    await turn();
    expect([seen.inputs.length, ran]).toEqual([1, 1]);

    await expect(iterator.return!()).resolves.toMatchObject({ done: true });
    expect([seen.inputs.length, ran]).toEqual([1, 1]);
  });

  it.each([
    { by: "a cancellation of the turn", code: ERR_INVOKE_CANCELLED },
    { by: "a sibling's failure under `onToolError: throw`", code: "ERR_BROKEN" },
    { by: "a sibling's result the resolver cannot read", code: "ERR_UNREADABLE" },
  ])("ended by $by, first hands on the calls its subagent completes", async ({ code }) => {
    const turnOf = createCancellationSource(new ManualClock(0));
    let sibling!: { answer(result: unknown): void; fail(error: unknown): void };
    const endings: Record<string, () => void> = {
      [ERR_INVOKE_CANCELLED]: () => turnOf.cancel("stopped"),
      ERR_BROKEN: () => sibling.fail(new InvokeError("ERR_BROKEN", "broken")),
      ERR_UNREADABLE: () => sibling.answer({ type: "file", mediaType: "text/plain", uri: "upload:a" }),
    };
    const tools = provider((args) =>
      args.waits
        ? new Promise((answer, fail) => (sibling = { answer, fail }))
        : Promise.resolve("worked"),
    );
    // The waiting sibling returns once the turn is cancelled, as a tool does.
    turnOf.token.onCancelled(() => sibling.fail(new InvokeError(ERR_INVOKE_CANCELLED, "cancelled")));
    let calls = 0;
    const task = {
      async invoke(_input: ModelInvokeInput, invokeCtx?: InvokeContext) {
        const call = ++calls;
        async function* parts(): AsyncIterable<StreamPart> {
          yield { type: "tool-call", toolCall: { id: `t${call}`, name: "work", arguments: {} } };
          if (call === 2) {
            // The run ends while this call is under way, and the call completes all the same.
            const cancelled = new Promise<void>((resolve) => invokeCtx!.cancellation.onCancelled(() => resolve()));
            endings[code]!();
            await cancelled;
          }
          yield { type: "finish", usage: USAGE, finishReason: "tool-calls" };
        }
        return { output: parts() };
      },
    };
    const sideBySide: CallPlan = {
      tools: [
        { name: "work", id: "c1", args: { waits: true } },
        { name: "run_subagent", id: "c2", args: { prompt: "task" } },
      ],
    };
    const agent = await createAgentStream(
      {
        metadata: { name: "assistant" },
        model: byPrompt<{ output: AsyncIterable<StreamPart> }>({ go: streamingModel([sideBySide], nothing()), task }),
        onToolError: "throw",
        resolver: {
          schemes: ["upload"],
          invoke: {
            invoke: async () => {
              throw new InvokeError("ERR_UNREADABLE", "gone");
            },
          },
          inputs: {},
          result: {},
        },
        subagents: {},
        toolProviders: [{ provider: tools }],
      },
      ctx,
    );

    const { parts, error } = await drain((await agent.invoke({ prompt: "go" }, turnOf.context)).output);

    expect(error).toMatchObject({ code });
    expect(parts.map(lineOf).filter((line) => /step-finish|subagent-finish/.test(line))).toEqual([
      "step-finish",
      "assistant step-finish",
      "assistant step-finish",
      "assistant subagent-finish cancelled",
    ]);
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

  it("tells a correction beside text tools of a task whose cancellation ended after the reply", async () => {
    const seen = nothing();
    let release!: () => void;
    const reporting = bufferedModel(
      [
        { tools: [{ name: "work", id: "t1", args: { run_in_background: true } }] },
        { tools: [{ name: "cancel_task", id: "t2", args: (input) => ({ task_id: taskIdIn(input) }) }] },
        { answer: "all done" },
        { answer: "{}" },
      ],
      seen,
    );
    const reporter = await createSubagent(
      {
        metadata: { name: "reporter" },
        description: "Reports.",
        model: {
          invoke: (input: ModelInvokeInput) => {
            // The reply to correct is on its way when the cancelled tool returns.
            if (seen.inputs.length === 2) setImmediate(release);
            return reporting.invoke(input);
          },
        },
        structuredOutput: { schema: { schema: { type: "object" } } },
      },
      { ...ctx, readPlainEncoded: (value: unknown) => value } as typeof ctx,
    );
    const agent = await createAgent(
      {
        metadata: { name: "assistant" },
        model: bufferedModel([delegate("task", "c1", "reporter"), { answer: "done" }], nothing()),
        subagents: { types: { reporter: { subagent: reporter } } },
        toolProviders: [
          {
            provider: provider(
              () =>
                new Promise((_, reject) => {
                  release = () => reject(new InvokeError(ERR_INVOKE_CANCELLED, "stopped"));
                }),
            ),
            background: {},
          },
        ],
        textTools: [{ tags: ["note"], tool: "work", arguments: {} }],
      },
      ctx,
    );

    const { toolResults } = await agent.invoke({ prompt: "go" });

    expect(toolResults).toEqual([{ toolCallId: "c1", name: "run_subagent", content: "{}" }]);
    const sent = seen.inputs[3]!.messages.slice(-3);
    expect(sent.map((m) => m.role)).toEqual(["assistant", "user", "user"]);
    expect(contentToText(sent[1]!.content)).toContain('state="cancelled"');
    expect(contentToText(sent[2]!.content)).toContain("That answer is not valid");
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

  it("fails the call alone when a tool server a subagent brings cannot be reached, and asks it again at the next start", async () => {
    let reachable = false;
    const worker = provider(async () => "worked");
    const own = {
      ...worker,
      listTools: () => {
        if (!reachable) throw new InvokeError("ERR_TOOL_SERVER_DOWN", "the tool server is down");
        return worker.listTools();
      },
    };
    const builder = await createSubagent(
      { metadata: { name: "builder" }, description: "Builds.", toolProviders: [{ provider: own }] },
      ctx,
    );
    const secondStart: CallPlan = {
      tools: [
        {
          name: "run_subagent",
          id: "c2",
          args: () => {
            reachable = true;
            return { prompt: "task", subagent_type: "builder" };
          },
        },
      ],
    };
    const agent = await createAgent(
      {
        metadata: { name: "assistant" },
        model: byPrompt({
          go: bufferedModel([delegate("task", "c1", "builder"), secondStart, { answer: "done" }], nothing()),
          task: bufferedModel([{ answer: "built" }], nothing()),
        }),
        subagents: { types: { builder: { subagent: builder } } },
      },
      ctx,
    );

    const { toolResults } = await agent.invoke({ prompt: "go" });

    expect(toolResults).toEqual([
      { toolCallId: "c1", name: "run_subagent", content: "Error: the tool server is down", error: true, code: "ERR_TOOL_SERVER_DOWN" },
      { toolCallId: "c2", name: "run_subagent", content: "built" },
    ]);
  });
});
