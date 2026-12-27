import type { InvokeContext } from "@telorun/sdk";
import { ERR_DURABLE_SUSPENDED, ERR_INVOKE_CANCELLED, InvokeError } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { partsOf, provider, runAgents, taskIdIn, type CallPlan } from "./scripted-agents.js";

/**
 * How a run ends around tasks whose timing no manifest can state: a tool that
 * stops only turns after its cancellation, and one whose durable wait suspends.
 */

const loopTurns = async (turns: number) => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
};

const start = { name: "work", id: "c1", args: { run_in_background: true } };

describe("the background tasks of a run", () => {
  it("end the run with the reply it has when only cancelled ones were left", async () => {
    const plans: CallPlan[] = [
      { tools: [start] },
      { tools: [{ name: "cancel_task", id: "c2", args: (input) => ({ task_id: taskIdIn(input) }) }] },
      { answer: "stopped it" },
    ];
    const tool = provider(async (args, invokeCtx?: InvokeContext) => {
      await new Promise<void>((resolve) => invokeCtx!.cancellation.onCancelled(() => resolve()));
      // The model has replied long before the tool gives up.
      await loopTurns(20);
      throw new InvokeError(ERR_INVOKE_CANCELLED, "cancelled");
    });
    const { buffered, bufferedSeen, streamed, streamSeen } = await runAgents({
      plans,
      toolProviders: [{ provider: tool, background: {} }],
    });

    expect(buffered.error).toBeUndefined();
    expect(buffered.result!.text).toBe("stopped it");
    expect(buffered.result!.messages.map((m) => m.role)).toEqual([
      "assistant", "tool", "assistant", "tool", "assistant", "user",
    ]);
    expect(buffered.result!.toolResults.at(-1)).toMatchObject({ toolCallId: "c1", error: true });
    expect(bufferedSeen.inputs).toHaveLength(3);

    expect(streamed.error).toBeUndefined();
    expect(partsOf(streamed.parts, "task-finish").map((p) => p.task.state)).toEqual(["cancelled"]);
    expect(streamed.parts.slice(-3).map((p) => p.type)).toEqual(["task-finish", "message", "finish"]);
    expect(streamSeen.inputs).toHaveLength(3);
  });

  it("raise a suspension as the run's own, once the tasks beside it have ended", async () => {
    let finished = 0;
    const tool = provider(async (args) => {
      if (args.suspends) throw new InvokeError(ERR_DURABLE_SUSPENDED, "parked");
      await loopTurns(5);
      finished += 1;
      return "written";
    });
    const { buffered, streamed } = await runAgents({
      plans: [
        {
          tools: [
            { ...start, args: { suspends: true, run_in_background: true } },
            { ...start, id: "c2" },
          ],
        },
        { answer: "writing" },
      ],
      toolProviders: [{ provider: tool, background: {} }],
    });
    expect(buffered.error).toMatchObject({ code: ERR_DURABLE_SUSPENDED });
    expect(streamed.error).toMatchObject({ code: ERR_DURABLE_SUSPENDED });
    expect(finished).toBe(2);
  });
});
