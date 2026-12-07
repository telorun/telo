import { describe, expect, it } from "vitest";

import { agentNotice, agentView } from "../agent-notice";

describe("the notice for an unavailable agent", () => {
  it.each([
    ["agent_runtime_unavailable", "The agent could not start: no docker. It is tried again automatically. Your apps keep running without it."],
    ["agent_start_failed", "The agent could not start: no docker. It is tried again automatically. Your apps keep running without it."],
    ["agent_exited", "The agent stopped: no docker. It is started again automatically. Your apps keep running without it."],
    ["agent_unanswered", "The agent started but does not answer: no docker. Your apps keep running without it."],
    ["agent_port_conflict", "The agent cannot run: no docker. Change that app's port and the agent starts by itself. Your apps keep running without it."],
    ["something_new", "The agent is not running: no docker. Your apps keep running without it."],
  ])("opens by %s, then gives the server's reason", (code, sentence) => {
    expect(agentNotice(code, "no docker.")).toBe(sentence);
    expect(sentence).not.toMatch(/runner|control plane/i);
  });
});

describe("what is read of a session's agent", () => {
  it("offers Retry for every code except a port conflict", () => {
    const view = (code: "agent_port_conflict" | "agent_exited") =>
      agentView({ state: "unavailable", restarts: 2, code, reason: "r." }, false);
    expect([view("agent_exited").retryable, view("agent_port_conflict").retryable]).toEqual([true, false]);
    expect(view("agent_exited").restarts).toBe(2);
  });

  it("reads an older server's status by whether it gave an address", () => {
    expect([agentView(undefined, true).state, agentView(undefined, false).state]).toEqual(["available", "starting"]);
  });
});
