import { describe, expect, it } from "vitest";
import type { Message } from "@telorun/ai";

import * as responses from "../src/openai-responses-controller.js";

// The turns of a tool loop carried between requests: every one of them, its items
// in their order and with their `phase`, so each request begins with the last.

const reasoning = (id: string) => ({ type: "reasoning", id, encrypted_content: "OPAQUE", summary: [] });
const said = (text: string, phase: string) => ({
  type: "message",
  role: "assistant",
  phase,
  content: [{ type: "output_text", text }],
});
const call = (id: string, args: string) => ({ type: "function_call", call_id: id, name: "lookup", arguments: args });

const REPLIES = [
  [reasoning("rs_1"), call("c1", '{"q":')],
  [reasoning("rs_2"), said("Looking.", "commentary"), reasoning("rs_3"), call("c2", '{"q":"a"}')],
  [said("Found it.", "final_answer")],
];

describe("a tool loop on the responses API", () => {
  it("begins each request with the input of the one before, a broken call included", async () => {
    const sent: Array<{ input: unknown[] }> = [];
    const model = await responses.create(
      {
        metadata: { name: "T" },
        model: "gpt-test",
        request: {
          invoke: async (inputs: { body: { input: unknown[] } }) => {
            sent.push(inputs.body);
            const output = REPLIES[sent.length - 1] ?? [said("Bye.", "final_answer")];
            return { status: 200, headers: {}, body: JSON.stringify({ status: "completed", output }) };
          },
        },
      } as never,
      {} as never,
    );

    const messages: Message[] = [{ role: "user", content: "look it up" }];
    let providerState: unknown;
    for (let step = 0; step <= REPLIES.length; step++) {
      const result = await model.invoke({ messages: [...messages], providerState });
      providerState = result.providerState ?? providerState;
      const toolCalls = result.toolCalls ?? [];
      messages.push({ role: "assistant", content: result.text, ...(toolCalls.length ? { toolCalls } : {}) });
      for (const { id } of toolCalls) messages.push({ role: "tool", toolCallId: id, content: "done" });
      if (toolCalls.length === 0) messages.push({ role: "user", content: "and then?" });
    }

    for (let n = 1; n < sent.length; n++) {
      expect(sent[n]!.input.slice(0, sent[n - 1]!.input.length)).toEqual(sent[n - 1]!.input);
    }
    const output = (id: string) => ({ type: "function_call_output", call_id: id, output: "done" });
    expect(sent.at(-1)!.input).toEqual([
      { role: "user", content: [{ type: "input_text", text: "look it up" }] },
      reasoning("rs_1"),
      call("c1", "{}"),
      output("c1"),
      ...REPLIES[1]!,
      output("c2"),
      ...REPLIES[2]!,
      { role: "user", content: [{ type: "input_text", text: "and then?" }] },
    ]);
  });
});
