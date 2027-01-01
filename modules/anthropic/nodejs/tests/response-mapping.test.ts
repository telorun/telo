import { describe, expect, it } from "vitest";
import type { Message } from "@telorun/ai";

import { ANSWER, over, stubbed } from "./messages-stub.js";

// What a Messages API answer is returned as, and how a turn that must survive
// verbatim — its thinking — is carried to the next request.

const ASK: Message[] = [{ role: "user", content: "hi" }];

const THINKING = [
  { type: "thinking", thinking: "Let me look it up.", signature: "sig-1" },
  { type: "redacted_thinking", data: "opaque" },
  { type: "text", text: "Looking.", citations: null },
  { type: "tool_use", id: "toolu_1", name: "lookup", input: { q: "a" } },
];

/** A turn as it is carried: its blocks, without the calls' inputs. */
const carried = (content: Array<Record<string, unknown>>, ordinal = 0) => ({
  ordinal,
  content: content.map(({ input, ...block }) => block),
});
const state = (...turns: unknown[]) => ({ api: "messages", model: "claude-test", resource: "App.T", turns });

const STATE = state(carried(THINKING));

describe("the answer", () => {
  it.each([
    ["end_turn", "stop"],
    ["stop_sequence", "stop"],
    ["max_tokens", "length"],
    ["model_context_window_exceeded", "length"],
    ["tool_use", "tool-calls"],
    ["refusal", "content-filter"],
    ["pause_turn", "other"],
    ["something_new", "other"],
  ])("reports the stop reason %s as %s", async (stopReason, finishReason) => {
    const { model } = await stubbed({ ...ANSWER, stop_reason: stopReason });
    expect((await model.invoke({ messages: ASK })).finishReason).toBe(finishReason);
  });

  it("sums the three input figures into the prompt and carries the two cache shares", async () => {
    const { model } = await stubbed({
      ...ANSWER,
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 50,
        output_tokens: 7,
      },
    });
    expect((await model.invoke({ messages: ASK })).usage).toEqual({
      promptTokens: 360,
      completionTokens: 7,
      totalTokens: 367,
      cachedPromptTokens: 300,
      cacheWritePromptTokens: 50,
    });
  });

  it("leaves a cache share absent when the endpoint reports none", async () => {
    const { model } = await stubbed({ ...ANSWER, usage: { input_tokens: 10, output_tokens: 7 } });
    expect((await model.invoke({ messages: ASK })).usage).toEqual({
      promptTokens: 10,
      completionTokens: 7,
      totalTokens: 17,
    });
  });

  it("returns thinking as a reasoning part, the calls under the vendor's ids, and the turn as tagged state", async () => {
    const { model } = await stubbed({ ...ANSWER, content: THINKING, stop_reason: "tool_use" });
    expect(await model.invoke({ messages: ASK })).toMatchObject({
      content: [
        { type: "reasoning", text: "Let me look it up." },
        { type: "text", text: "Looking." },
      ],
      text: "Looking.",
      finishReason: "tool-calls",
      toolCalls: [{ id: "toolu_1", name: "lookup", arguments: { q: "a" } }],
      providerState: STATE,
    });
  });

  it("carries no state for an answer of text and tool calls alone", async () => {
    const { model } = await stubbed();
    expect(await model.invoke({ messages: ASK })).not.toHaveProperty("providerState");
  });

  it("reports a call whose input is not an object beside its sibling and the usage, saying why", async () => {
    const { model } = await stubbed({
      ...ANSWER,
      content: [
        { type: "tool_use", id: "toolu_1", name: "lookup", input: "[1" },
        { type: "tool_use", id: "toolu_2", name: "lookup", input: { q: "a" } },
      ],
      stop_reason: "max_tokens",
    });
    const result = await model.invoke({ messages: ASK });
    expect(result.toolCalls).toStrictEqual([
      { id: "toolu_1", name: "lookup", argumentsError: "not a JSON object" },
      { id: "toolu_2", name: "lookup", arguments: { q: "a" } },
    ]);
    expect(result.finishReason).toBe("length");
    expect(result.usage.totalTokens).toBe(2);
  });
});

describe("the carried turn", () => {
  const loop = (ids: string[]): Message[] => [
    { role: "user", content: "look it up" },
    {
      role: "assistant",
      content: "Looking.",
      toolCalls: ids.map((id) => ({ id, name: "lookup", arguments: { q: "a" } })),
    },
    ...ids.map((id): Message => ({ role: "tool", toolCallId: id, content: "found" })),
  ];
  const rebuilt = (ids: string[]) => [
    { type: "text", text: "Looking." },
    ...ids.map((id) => ({ type: "tool_use", id, name: "lookup", input: { q: "a" } })),
  ];

  it("is replayed verbatim in place of the newest assistant message it is the turn of", async () => {
    const { model, body } = await stubbed();
    await model.invoke({ messages: loop(["toolu_1"]), providerState: STATE });
    expect(body().messages[1]).toEqual({ role: "assistant", content: THINKING });
  });

  it("is still that turn when a user message follows the tool results", async () => {
    const { model, body } = await stubbed();
    await model.invoke({
      messages: [...loop(["toolu_1"]), { role: "user", content: "and then?" }],
      providerState: STATE,
    });
    expect(body().messages[1]).toEqual({ role: "assistant", content: THINKING });
  });

  it("is ignored once the conversation is cut back to an earlier turn, or holds no assistant turn", async () => {
    const truncated = await stubbed();
    await truncated.model.invoke({
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "Earlier." },
        { role: "user", content: "look it up" },
      ],
      providerState: STATE,
    });
    expect(truncated.body().messages[1]).toEqual({
      role: "assistant",
      content: [{ type: "text", text: "Earlier." }],
    });

    const fresh = await stubbed();
    await fresh.model.invoke({ messages: [{ role: "user", content: "hello" }], providerState: STATE });
    expect(fresh.body().messages).toEqual([{ role: "user", content: [{ type: "text", text: "hello" }] }]);
  });

  it.each<[string, unknown, Message[]]>([
    ["another model's", { ...STATE, model: "claude-other" }, loop(["toolu_1"])],
    ["another resource's", { ...STATE, resource: "App.other" }, loop(["toolu_1"])],
    ["another API's", { ...STATE, api: "responses" }, loop(["toolu_1"])],
    ["a turn with other call ids", STATE, loop(["toolu_9"])],
    ["a turn with more calls", STATE, loop(["toolu_1", "toolu_2"])],
  ])("is ignored when it is %s", async (what, state, messages) => {
    const { model, body } = await stubbed();
    await model.invoke({ messages, providerState: state });
    const ids = messages.filter((m) => m.role === "tool").map((m) => m.toolCallId!);
    expect(body().messages[1]).toEqual({ role: "assistant", content: rebuilt(ids) });
  });

  it("stays in place once later assistant messages follow it", async () => {
    const { model, body } = await stubbed();
    await model.invoke({
      messages: [...loop(["toolu_1"]), { role: "assistant", content: "Found it." }, { role: "user", content: "more" }],
      providerState: STATE,
    });
    expect(body().messages[1]).toEqual({ role: "assistant", content: THINKING });
    expect(body().messages[3]).toEqual({ role: "assistant", content: [{ type: "text", text: "Found it." }] });
  });

  it("gives two turns that read alike each its own thinking, in order", async () => {
    const answer = (signature: string) => [
      { type: "thinking", thinking: "Simple.", signature },
      { type: "text", text: "Four." },
    ];
    const { model, body } = await stubbed();
    await model.invoke({
      messages: [
        { role: "user", content: "2 + 2?" },
        { role: "assistant", content: "Four." },
        { role: "user", content: "again?" },
        { role: "assistant", content: "Four." },
        { role: "user", content: "sure?" },
      ],
      providerState: state(carried(answer("sig-1"), 0), carried(answer("sig-2"), 1)),
    });
    expect([body().messages[1].content, body().messages[3].content]).toEqual([
      answer("sig-1"),
      answer("sig-2"),
    ]);
  });

  it("never stands for an empty turn: thinking alone identifies nothing", async () => {
    const cutOff = state(carried([{ type: "thinking", thinking: "Cut off.", signature: "sig-3" }]));
    const { model, body } = await stubbed();
    await model.invoke({
      messages: [
        { role: "user", content: "2 + 2?" },
        { role: "assistant", content: "" },
        { role: "user", content: "well?" },
      ],
      providerState: cutOff,
    });
    expect(body().messages.map((turn: { role: string }) => turn.role)).toEqual(["user", "user"]);
  });

  // An agent keeps handing over the last state it was given, so a state outlives
  // a later answer that returned none.
  it("replaces a turn that made no call only when it holds the same text", async () => {
    const answer = [
      { type: "thinking", thinking: "Simple.", signature: "sig-2" },
      { type: "text", text: "Four." },
    ];
    const simple = state(carried(answer));
    const after = (said: string): Message[] => [
      { role: "user", content: "2 + 2?" },
      { role: "assistant", content: said },
      { role: "user", content: "sure?" },
    ];

    const same = await stubbed();
    await same.model.invoke({ messages: after("Four."), providerState: simple });
    expect(same.body().messages[1].content).toEqual(answer);

    const other = await stubbed();
    await other.model.invoke({ messages: after("Five."), providerState: simple });
    expect(other.body().messages[1].content).toEqual([{ type: "text", text: "Five." }]);
  });
});

describe("a tool call the endpoint gave no id", () => {
  const MINTED = /^call_[0-9a-f]{8}-[0-9a-f-]{27}$/;
  const unnamed = (id?: string) => ({
    type: "tool_use",
    name: "lookup",
    input: { q: "a" },
    ...(id === undefined ? {} : { id }),
  });
  const answer = (...content: unknown[]) => ({ ...ANSWER, content, stop_reason: "tool_use" });

  it.each([["absent", unnamed()], ["empty", unnamed("")]])("is named here when the id is %s", async (what, block) => {
    const { model } = await stubbed(answer(block));
    const result = await model.invoke({ messages: ASK });
    expect(result.toolCalls![0]!.id).toMatch(MINTED);
  });

  it("gets a different id from the next one in the same answer", async () => {
    const { model } = await stubbed(answer(unnamed(), unnamed()));
    const [first, second] = (await model.invoke({ messages: ASK })).toolCalls!;
    expect(first!.id).toMatch(MINTED);
    expect(second!.id).toMatch(MINTED);
    expect(second!.id).not.toBe(first!.id);
  });

  it("carries that id in its state, and sends it back on the call and on its result", async () => {
    const thinking = { type: "thinking", thinking: "Look it up.", signature: "sig-1" };
    const { model, body } = await stubbed(answer(thinking, unnamed()));
    const result = await model.invoke({ messages: ASK });
    const id = result.toolCalls![0]!.id;
    const kept = result.providerState as { turns: Array<{ content: Record<string, unknown>[] }> };
    expect(kept.turns[0]!.content[1]).toEqual({ type: "tool_use", name: "lookup", id });

    await model.invoke({
      messages: [
        ...ASK,
        { role: "assistant", content: result.text, toolCalls: result.toolCalls },
        { role: "tool", toolCallId: id, content: "found" },
      ],
      providerState: result.providerState,
    });
    expect(body().messages.slice(1)).toEqual([
      { role: "assistant", content: [thinking, { ...unnamed(), id }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "found" }] },
    ]);
  });
});

describe("a tool loop that thinks in every reply", () => {
  it("begins each request with the messages of the one before, a broken call included", async () => {
    const thinking = (n: number) => ({ type: "thinking", thinking: `Step ${n}.`, signature: `sig-${n}` });
    const call = (id: string, input: unknown) => ({ type: "tool_use", id, name: "lookup", input });
    const replies = [
      [thinking(1), call("toolu_1", "[1")],
      [thinking(2), { type: "text", text: "Again." }, call("toolu_2", { q: "a" })],
      [thinking(3), { type: "text", text: "Found it." }],
      [{ type: "text", text: "Bye." }],
    ];
    const sent: Array<{ messages: unknown[] }> = [];
    const { model } = await over(async (inputs) => {
      sent.push(inputs.body as { messages: unknown[] });
      const content = replies[sent.length - 1];
      return { status: 200, headers: {}, body: JSON.stringify({ ...ANSWER, content }) };
    });

    const messages: Message[] = [{ role: "user", content: "look it up" }];
    let providerState: unknown;
    for (let step = 0; step < replies.length; step++) {
      const result = await model.invoke({ messages: [...messages], providerState });
      providerState = result.providerState ?? providerState;
      const toolCalls = result.toolCalls ?? [];
      messages.push({ role: "assistant", content: result.text, ...(toolCalls.length ? { toolCalls } : {}) });
      for (const { id } of toolCalls) messages.push({ role: "tool", toolCallId: id, content: "done" });
      if (toolCalls.length === 0) messages.push({ role: "user", content: "and then?" });
    }

    for (let n = 1; n < sent.length; n++) {
      expect(sent[n]!.messages.slice(0, sent[n - 1]!.messages.length)).toEqual(sent[n - 1]!.messages);
    }
    expect(sent.at(-1)!.messages.filter((turn: any) => turn.role === "assistant")).toEqual([
      { role: "assistant", content: [thinking(1), call("toolu_1", {})] },
      { role: "assistant", content: replies[1] },
      { role: "assistant", content: replies[2] },
    ]);
  });
});
