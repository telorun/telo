import { isCancellationError, isSuspension } from "@telorun/sdk";
import { failureCode } from "./agent-tools.js";
import type { Report } from "./background-tasks.js";
import { mintId } from "./minted-id.js";
import type { AgentStreamPart, SubagentPart, SubagentRun } from "./types.js";

/**
 * One subagent's run in the stream of the agent that started the tree. Every
 * method resolves once its part was read, so the run goes no faster than the
 * stream's reader and never has more than one part waiting.
 */
export class SubagentReport {
  readonly id = mintId("run_");

  constructor(
    private readonly report: Report,
    /** `parentId` is the subagent run that made the call; absent on the caller's own. */
    private readonly started: Pick<SubagentRun, "name" | "toolCallId" | "parentId">,
  ) {}

  start(): Promise<void> {
    return this.report({ type: "subagent-start", subagentRun: this.run({ state: "running" }) });
  }

  /** A part of the run. One a deeper run reported passes as it is, so runs of
   *  every depth arrive side by side. */
  part(part: AgentStreamPart): Promise<void> {
    if (isSubagentPart(part)) return this.report(part);
    return this.report({
      type: "subagent-part",
      subagentRun: this.run({ state: "running" }),
      subagentPart: part,
    });
  }

  completed(): Promise<void> {
    return this.finish({ state: "completed" });
  }

  /** The run ended with `failure`. A suspended run has not ended. */
  async failed(failure: unknown): Promise<void> {
    if (isSuspension(failure)) return;
    if (isCancellationError(failure)) return this.finish({ state: "cancelled" });
    const message = failure instanceof Error ? failure.message : String(failure);
    return this.finish({ state: "failed", error: { ...failureCode(failure), message } });
  }

  private finish(ending: Pick<SubagentRun, "state" | "error">): Promise<void> {
    return this.report({ type: "subagent-finish", subagentRun: this.run(ending) });
  }

  private run(at: Pick<SubagentRun, "state" | "error">): SubagentRun {
    const { name, toolCallId, parentId } = this.started;
    return { id: this.id, name, toolCallId, ...(parentId === undefined ? {} : { parentId }), ...at };
  }
}

function isSubagentPart(part: AgentStreamPart): part is SubagentPart {
  return part.type === "subagent-start" || part.type === "subagent-part" || part.type === "subagent-finish";
}
