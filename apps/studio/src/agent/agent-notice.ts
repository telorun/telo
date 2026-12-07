import type { AgentStatus, AgentStatusCode } from "@telorun/runner-protocol";

const KEEP_RUNNING = "Your apps keep running without it.";

const KNOWN: ReadonlySet<string> = new Set<AgentStatusCode>([
  "agent_port_conflict",
  "agent_runtime_unavailable",
  "agent_start_failed",
  "agent_exited",
  "agent_unanswered",
]);

/** The sentence a person is told when the session's agent is unavailable: what
 *  happened, the server's reason, what happens next, and that apps run on. */
export function agentNotice(code: string, reason: string): string {
  const known = KNOWN.has(code) ? code : null;
  switch (known) {
    case "agent_runtime_unavailable":
    case "agent_start_failed":
      return `The agent could not start: ${reason} It is tried again automatically. ${KEEP_RUNNING}`;
    case "agent_exited":
      return `The agent stopped: ${reason} It is started again automatically. ${KEEP_RUNNING}`;
    case "agent_unanswered":
      return `The agent started but does not answer: ${reason} ${KEEP_RUNNING}`;
    case "agent_port_conflict":
      return `The agent cannot run: ${reason} Change that app's port and the agent starts by itself. ${KEEP_RUNNING}`;
    default:
      return `The agent is not running: ${reason} ${KEEP_RUNNING}`;
  }
}

/** What Studio shows of a session's agent. */
export interface AgentView {
  state: "starting" | "available" | "unavailable";
  restarts: number;
  /** The notice, exactly when unavailable. */
  notice: string | null;
  /** Whether a Retry is offered: not for a port conflict, which Retry cannot cure. */
  retryable: boolean;
}

/** Reads the status a running session reports. A session that reports none (an
 *  older server) is read by whether it gave an agent address. */
export function agentView(status: AgentStatus | undefined, hasEndpoint: boolean): AgentView {
  if (!status) return { state: hasEndpoint ? "available" : "starting", restarts: 0, notice: null, retryable: false };
  if (status.state !== "unavailable") return { state: status.state, restarts: status.restarts, notice: null, retryable: false };
  return {
    state: "unavailable",
    restarts: status.restarts,
    notice: agentNotice(status.code, status.reason),
    retryable: status.code !== "agent_port_conflict",
  };
}
