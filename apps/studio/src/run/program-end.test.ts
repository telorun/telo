import { describe, expect, it } from "vitest";
import { endedOutsideProgram, programEnd, runDisplayOf } from "./program-end";

const base = { status: { kind: "running" } as const, app: "hello", outcomeAt: { hello: 5000 } };

describe("programEnd", () => {
  it("is finished for exit 0 under a live run", () => {
    expect(
      programEnd({ ...base, runs: { hello: { type: "run", app: "hello", generation: 1, phase: "completed", code: 0 } } }),
    ).toEqual({
      outcome: "finished",
      endedAt: 5000,
      detail: "Exited with code 0 — watching for changes; edits run it again",
    });
  });

  it("is failed for a non-zero exit", () => {
    const end = programEnd({
      ...base,
      runs: { hello: { type: "run", app: "hello", generation: 1, phase: "completed", code: 2 } },
    });
    expect(end?.outcome).toBe("failed");
  });

  it("is null while a generation runs, and again once an edit restarts it", () => {
    const started = { type: "run", app: "hello", generation: 2, phase: "started", trigger: "watch" } as const;
    expect(programEnd({ ...base, runs: { hello: started } })).toBeNull();
  });

  it("is null for a run that is over", () => {
    expect(
      programEnd({
        ...base,
        status: { kind: "exited", code: 0 },
        runs: { hello: { type: "run", app: "hello", generation: 1, phase: "completed", code: 0 } },
      }),
    ).toBeNull();
  });
});

describe("one reading of a run", () => {
  const failed = { type: "run", app: "hello", generation: 1, phase: "failed", reason: "ERR_PORT_IN_USE" } as const;

  it("says a live run whose program failed under watch failed, as the sidebar and the chip both read it", () => {
    expect(runDisplayOf({ ...base, runs: { hello: failed } })).toMatchObject({ label: "Failed", tone: "bad" });
  });

  it("says a run the user stopped stopped, though the runner closed its generation as failed", () => {
    const stopped = { ...base, status: { kind: "stopped" } as const, runs: { hello: failed } };
    expect(runDisplayOf(stopped).label).toBe("Stopped");
    expect(endedOutsideProgram(stopped)).toBe("stopped");
  });

  it("leaves a failure of the program its own", () => {
    const exited = { ...base, status: { kind: "exited", code: 0 } as const, runs: { hello: failed } };
    expect(runDisplayOf(exited).label).toBe("Failed");
    expect(endedOutsideProgram(exited)).toBeNull();
  });
});
