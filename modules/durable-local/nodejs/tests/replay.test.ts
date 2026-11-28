/**
 * The replay path itself — the one a RESUME takes.
 *
 * The manifest test beside this proves the idempotent-start half: submitting the
 * same run id twice attaches to the settled run instead of doing the work again.
 * That path never reaches the step engine, because a completed run answers from
 * its own record. What is exercised here is the other half and the harder one: a
 * run that was admitted, made progress, and never settled — the state a process
 * that died leaves behind — re-executed against the journal it left.
 *
 * Driving the controller directly rather than through a manifest is deliberate:
 * the interrupted state is produced by a process disappearing, and the honest
 * in-process equivalent is to stop calling `execute` half way rather than to
 * invent a manifest-level crash that would be a different thing wearing the same
 * name.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Stream, UNCANCELLABLE_CONTEXT, deriveContext, type ZoneEntry } from "@telorun/sdk";
import { assertNotSwallowed, parkRun } from "@telorun/sdk";
import { recordedRunInputs, recordedRunResult } from "../src/journal-codec.js";
import { LocalRunHandle } from "../src/run-handle.js";
import { create as createJournal } from "../../../durable-journal-file/nodejs/src/journal.js";
import { celTimestampFromMillis } from "@telorun/sdk";
import type { DurableJournal } from "../src/journal.js";

let dir: string;
let journal: DurableJournal;

/** The slice of `ResourceContext` a journal controller actually touches. */
const journalCtx = { now: () => celTimestampFromMillis(Date.now()) } as never;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "telo-durable-"));
  const controller = await createJournal({ directory: dir, metadata: { name: "j" } } as never, journalCtx);
  await controller.init();
  journal = controller as unknown as DurableJournal;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const TARGET = { kind: "Test.Effect", name: "charge" };

describe("LocalRunHandle — replaying an interrupted run", () => {
  it("returns a recorded result instead of executing, and executes what has none", async () => {
    await journal.admitRun("run-1");

    // First execution: two steps complete, then the process "dies" — the third
    // never runs, so nothing records it.
    const first = await LocalRunHandle.open("run-1", journal);
    let calls = 0;
    const effect = async () => ({ call: ++calls });
    expect(await first.step("steps/a", TARGET, {}, effect)).toEqual({ call: 1 });
    expect(await first.step("steps/b", TARGET, {}, effect)).toEqual({ call: 2 });

    // Second execution against the same journal — which is what a resume IS.
    const second = await LocalRunHandle.open("run-1", journal);
    expect(await second.step("steps/a", TARGET, {}, effect)).toEqual({ call: 1 });
    expect(await second.step("steps/b", TARGET, {}, effect)).toEqual({ call: 2 });
    // The counter is the assertion: the two recorded steps did NOT re-execute.
    expect(calls).toBe(2);

    // The step that never completed has no entry, so it runs now. Journal on
    // COMPLETION is what makes this right — recording on dispatch would have
    // marked it done and skipped work that never happened.
    expect(await second.step("steps/c", TARGET, {}, effect)).toEqual({ call: 3 });
    expect(calls).toBe(3);
    expect(second.observations.replayedSteps).toBe(2);
  });

  it("returns a recorded DECISION rather than recomputing it", async () => {
    await journal.admitRun("run-2");

    // A predicate over something that MOVES — the whole reason decisions are
    // journaled rather than re-derived. Re-evaluating it in a fresh process
    // would send the replay down a branch the run never took, and the journal
    // would then answer for steps under keys it reached for a different reason.
    let live = true;
    const first = await LocalRunHandle.open("run-2", journal);
    expect(await first.decide("steps/gate/if", "predicate", () => live)).toBe(true);

    live = false;
    const second = await LocalRunHandle.open("run-2", journal);
    expect(await second.decide("steps/gate/if", "predicate", () => live)).toBe(true);
  });

  it("refuses to answer for a step whose target changed under the run", async () => {
    await journal.admitRun("run-3");
    const first = await LocalRunHandle.open("run-3", journal);
    await first.step("steps/a", TARGET, {}, async () => ({ ok: true }));

    // The body moved while a run was live. Handing this step the recorded result
    // would give it a value produced by a different resource — divergence with
    // no error, which is precisely what durability exists to prevent.
    const second = await LocalRunHandle.open("run-3", journal);
    await expect(
      second.step("steps/a", { kind: "Test.Effect", name: "refund" }, {}, async () => ({})),
    ).rejects.toMatchObject({ code: "ERR_JOURNAL_ENTRY_MISMATCH" });
  });

  it("refuses a value that cannot be recorded, naming the step that produced it", async () => {
    await journal.admitRun("run-4");
    const handle = await LocalRunHandle.open("run-4", journal);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    await expect(
      handle.step("steps/leak", TARGET, {}, async () => cyclic),
    ).rejects.toMatchObject({ code: "ERR_DURABLE_UNJOURNALABLE_VALUE" });
  });

  it("refuses a class instance offering a JSON conversion, which would replay as a different value", async () => {
    // `JSON.stringify` succeeds here and returns `{"amount":"41"}`, so a gate
    // built on it let this through — and the step replayed as a plain object
    // where the first pass had a Money, with nothing reported. The frame refuses
    // it and says WHERE inside the value the offending node is.
    class Money {
      constructor(readonly amount: bigint) {}
      toJSON() {
        return { amount: String(this.amount) };
      }
    }
    expect(JSON.stringify({ total: new Money(41n) })).toBe('{"total":{"amount":"41"}}');

    await journal.admitRun("run-tojson");
    const handle = await LocalRunHandle.open("run-tojson", journal);
    await expect(
      handle.step("steps/price", TARGET, {}, async () => ({ total: new Money(41n) })),
    ).rejects.toMatchObject({
      code: "ERR_DURABLE_UNJOURNALABLE_VALUE",
      data: { path: "steps/price", valuePath: "/total" },
    });
  });

  it("journals a step that produced NOTHING, and replays it as nothing", async () => {
    // The entry is what says the step COMPLETED, so a step returning nothing is
    // journaled like any other — and absence belongs to the entry rather than to
    // a value, since `undefined` is not a CEL value and a codec that gave it a
    // form would stop being one-to-one.
    await journal.admitRun("run-void");
    const first = await LocalRunHandle.open("run-void", journal);
    let calls = 0;
    const effect = async () => {
      calls++;
      return undefined;
    };
    expect(await first.step("steps/notify", TARGET, {}, effect)).toBeUndefined();

    const second = await LocalRunHandle.open("run-void", journal);
    const replayed = await second.step("steps/notify", TARGET, {}, effect);
    // Not `null`, which is a CEL value and is recorded as one.
    expect(replayed).toBeUndefined();
    expect(calls).toBe(1);
    expect(second.observations.replayedSteps).toBe(1);
  });

  it("records an object member holding no value as absent, on the first pass and the replay alike", async () => {
    // `{a: undefined, b: 1}` is an ordinary result; `undefined` is not a CEL
    // value, so the member is left out rather than failing the run.
    await journal.admitRun("run-absent");
    const first = await LocalRunHandle.open("run-absent", journal);
    const effect = async () => ({ a: undefined, b: 1, nested: { c: undefined, d: [1] } });
    expect(await first.step("steps/produce", TARGET, {}, effect)).toStrictEqual({
      b: 1,
      nested: { d: [1] },
    });

    const second = await LocalRunHandle.open("run-absent", journal);
    expect(await second.step("steps/produce", TARGET, {}, effect)).toStrictEqual({
      b: 1,
      nested: { d: [1] },
    });
    expect(second.observations.replayedSteps).toBe(1);
  });

  it("reads an entry written before the codec existed", async () => {
    // The file a run parked before this change left behind: plain JSON values
    // and no codec version anywhere. Refusing one would strand exactly the runs
    // a journal exists to protect, so a versionless entry is read the way this
    // store read it then.
    await writeFile(
      join(dir, "run-pre-codec.ndjson"),
      [
        JSON.stringify({ type: "run", run: "run-pre-codec", status: "running" }),
        JSON.stringify({
          type: "entry",
          entry: { path: "steps/a", kind: "step", value: { ok: 1 } },
        }),
        "",
      ].join("\n"),
    );

    const handle = await LocalRunHandle.open("run-pre-codec", journal);
    expect(await handle.step("steps/a", TARGET, {}, async () => ({ ok: 2 }))).toEqual({ ok: 1 });
  });

  it("refuses an entry written by a codec version it does not know, naming the version", async () => {
    // The step-target rule applied to the record: a later codec may mean
    // something else by the same bytes, so reading the parts that look familiar
    // would replay the run against a value nobody wrote.
    await journal.admitRun("run-future");
    await journal.append("run-future", {
      path: "steps/a",
      kind: "step",
      v: 99,
      value: '{"$telo":"something-new","value":"?"}',
    });

    await expect(LocalRunHandle.open("run-future", journal)).rejects.toMatchObject({
      code: "ERR_DURABLE_ENTRY_UNDECODABLE",
      data: { version: 99, reads: [1, 2] },
    });
  });

  it("reads a run record's inputs and result under the same version rules as an entry", async () => {
    // A record from before the codec is plain JSON and read as it is; one in a
    // version this runtime does not know is refused rather than half-read.
    await writeFile(
      join(dir, "run-pre-codec-record.ndjson"),
      `${JSON.stringify({
        type: "run",
        run: "run-pre-codec-record",
        status: "completed",
        inputs: { at: "2026-01-15T09:30:00Z" },
        result: { steps: { a: { result: 1 } } },
      })}\n`,
    );
    const legacy = (await journal.readRun("run-pre-codec-record"))!;
    expect(recordedRunInputs(legacy)).toEqual({ value: { at: "2026-01-15T09:30:00Z" } });
    expect(recordedRunResult(legacy)).toEqual({ value: { steps: { a: { result: 1 } } } });

    await journal.admitRun("run-record-future", {
      status: "scheduled",
      inputs: '{"$telo":"something-new","value":"?"}',
      inputsCodecVersion: 99,
    });
    const future = (await journal.readRun("run-record-future"))!;
    expect(() => recordedRunInputs(future)).toThrow(
      expect.objectContaining({
        code: "ERR_DURABLE_ENTRY_UNDECODABLE",
        data: expect.objectContaining({ path: "inputs", version: 99, reads: [1, 2] }),
      }),
    );
  });

  it("refuses a LIVE value, which serializing cannot detect", async () => {
    // The case the spec names first, and the one a `JSON.stringify` gate cannot
    // see: a stream has no enumerable state, so stringifying it SUCCEEDS and
    // yields `{}`. Recorded, that would replay as an empty object — silent
    // corruption rather than the loud failure the contract requires.
    expect(JSON.stringify(new Stream((async function* () {})()))).toBe("{}");

    await journal.admitRun("run-live");
    const handle = await LocalRunHandle.open("run-live", journal);
    await expect(
      handle.step("steps/tail", TARGET, {}, async () => new Stream((async function* () {})())),
    ).rejects.toMatchObject({ code: "ERR_DURABLE_UNJOURNALABLE_VALUE" });
  });

  it("finds a live value nested inside an ordinary result", async () => {
    await journal.admitRun("run-nested");
    const handle = await LocalRunHandle.open("run-nested", journal);
    await expect(
      handle.step("steps/wrap", TARGET, {}, async () => ({
        ok: true,
        body: { chunks: [new Stream((async function* () {})())] },
      })),
    ).rejects.toMatchObject({ code: "ERR_DURABLE_UNJOURNALABLE_VALUE" });
  });

  it("records the module disambiguator and compares on it", async () => {
    await journal.admitRun("run-mod");
    const first = await LocalRunHandle.open("run-mod", journal);
    await first.step("steps/a", { ...TARGET, module: "Alpha" }, {}, async () => ({ ok: 1 }));

    // Same kind and name, DIFFERENT declaring module — two libraries may each
    // declare a `charge`, and answering for one with the other's result is the
    // divergence the mismatch check exists to catch.
    const second = await LocalRunHandle.open("run-mod", journal);
    await expect(
      second.step("steps/a", { ...TARGET, module: "Beta" }, {}, async () => ({ ok: 2 })),
    ).rejects.toMatchObject({ code: "ERR_JOURNAL_ENTRY_MISMATCH" });
  });

  it("still replays an entry recorded before the module was captured", async () => {
    // Gradual: an older entry carries no `module`, and inventing a mismatch from
    // a missing field would strand exactly the runs this protects.
    await journal.admitRun("run-legacy");
    await journal.append("run-legacy", {
      path: "steps/a",
      kind: "step",
      target: { kind: TARGET.kind, name: TARGET.name },
      value: { ok: 1 },
    });
    const handle = await LocalRunHandle.open("run-legacy", journal);
    expect(
      await handle.step("steps/a", { ...TARGET, module: "Alpha" }, {}, async () => ({ ok: 2 })),
    ).toEqual({ ok: 1 });
  });

  it("keeps the FIRST writer's value when two executions race one step", async () => {
    await journal.admitRun("run-5");
    const a = await LocalRunHandle.open("run-5", journal);
    const b = await LocalRunHandle.open("run-5", journal);

    // Neither handle has seen an entry, so both execute — which is the
    // at-least-once window a claim exists to narrow, not something the journal
    // can prevent. What it CAN guarantee is that both continue with the same
    // value, rather than each carrying its own into the rest of the run.
    const first = await a.step("steps/a", TARGET, {}, async () => ({ from: "a" }));
    const second = await b.step("steps/a", TARGET, {}, async () => ({ from: "b" }));
    expect(second).toEqual(first);
  });

  it("answers `writesInside` from the journal, not from the run", async () => {
    await journal.admitRun("run-6");
    const handle = await LocalRunHandle.open("run-6", journal);
    // A directory of files shares nothing with a database transaction, so this
    // store says no and its atomic regions collapse — which is correct, and is
    // what the conditional collapse rule reads.
    expect(handle.writesInside({ kind: "Sql.Transaction" } as unknown as ZoneEntry)).toBe(false);
  });

  it("records where a run parked before it unwinds", async () => {
    await journal.admitRun("run-7");
    const handle = await LocalRunHandle.open("run-7", journal);
    // RECORDED FIRST, then thrown. The signal only unwinds this process's
    // stack, so a park that threw before writing would leave a run marked
    // running with nothing executing it — and with its wake token lost.
    await expect(
      handle.park({ path: "steps/approval", resource: "approval" }, { token: "tok-1" }),
    ).rejects.toMatchObject({ code: "ERR_DURABLE_SUSPENDED" });

    const record = await journal.readRun("run-7");
    expect(record?.status).toBe("parked");
    expect(record?.parked).toMatchObject({ path: "steps/approval", token: "tok-1" });
    // Addressable by the token, which is the whole of how a delivery finds it.
    expect((await journal.runParkedOn("tok-1"))?.run).toBe("run-7");
  });

  it("offers a parked run whose answer is already recorded, even with no deadline", async () => {
    await journal.admitRun("run-10");
    const handle = await LocalRunHandle.open("run-10", journal);
    await expect(
      handle.park({ path: "steps/approval", resource: "approval" }, { token: "tok-3" }),
    ).rejects.toMatchObject({ code: "ERR_DURABLE_SUSPENDED" });

    // A delivery writes the payload and THEN clears the park. Simulating the
    // crash in between is simply not doing the second half — and without this
    // rule the run holds its answer, has no deadline, and waits forever.
    await journal.append("run-10", { path: "steps/approval", kind: "step", value: { ok: true } });

    expect(await journal.dueRuns(Date.now(), 10)).toContain("run-10");
  });

  it("catches a swallowed suspension at the boundary that owns the run", async () => {
    await journal.admitRun("run-9");
    const handle = await LocalRunHandle.open("run-9", journal);

    // The swallower stands in for an unbounded set — an HTTP handler, an agent
    // tool loop, any third-party controller with a `catch (e)` in it. Nothing
    // enumerable, which is why the defence is a latch rather than a list.
    try {
      await parkRun(handle, { path: "steps/wait", resource: "wait" }, { token: "tok-2" });
    } catch {
      // swallowed, exactly as the failure mode does
    }

    // The run "returned normally" while a suspension was latched. Raised before
    // the run is settled, so the false `completed` record is never written.
    expect(() => assertNotSwallowed(handle)).toThrowError(
      /parked the run at step 'steps\/wait'/,
    );
  });

  it("offers a parked run to a poller once its deadline has passed, and not before", async () => {
    await journal.admitRun("run-8");
    const handle = await LocalRunHandle.open("run-8", journal);
    const at = Date.now() + 60_000;
    await expect(
      handle.park({ path: "steps/wait", resource: "wait" }, { at }),
    ).rejects.toMatchObject({ code: "ERR_DURABLE_SUSPENDED" });

    expect(await journal.dueRuns(Date.now(), 10)).not.toContain("run-8");
    expect(await journal.dueRuns(at + 1, 10)).toContain("run-8");
  });
});

describe("an interrupted run stays resumable", () => {
  it("leaves a run admitted-but-unsettled when its process disappears", async () => {
    // The state a kill leaves behind, and the one the resumer looks for. It is
    // reached by NOT settling rather than by settling to a third status: a run
    // whose process vanished never reported anything, so there is nothing to
    // record about it that would not be a guess.
    await journal.admitRun("run-killed");
    const handle = await LocalRunHandle.open("run-killed", journal);
    await handle.step("steps/a", TARGET, {}, async () => ({ ok: true }));
    // …process dies here; nothing calls completeRun.

    expect(await journal.dueRuns(Date.now(), 10)).toContain("run-killed");
    const resumed = await LocalRunHandle.open("run-killed", journal);
    // What finished is replayed; what did not, runs.
    let ran = false;
    expect(await resumed.step("steps/a", TARGET, {}, async () => ({ ok: false }))).toEqual({
      ok: true,
    });
    await resumed.step("steps/b", TARGET, {}, async () => {
      ran = true;
      return { ok: true };
    });
    expect(ran).toBe(true);
  });

  it("does not offer a settled run to the resumer", async () => {
    await journal.admitRun("run-done");
    await journal.completeRun("run-done", { status: "completed", result: {} });
    expect(await journal.dueRuns(Date.now(), 10)).not.toContain("run-done");
  });
});

describe("an in-flight run is not started twice", () => {
  it("refuses a second admission and reports the run as still running", async () => {
    // `admitRun` is an exclusive create, so the second caller learns the run
    // exists rather than racing it. This is the half that makes a caller-chosen
    // run id an idempotent START — without it two callers submitting the same
    // operation would both execute, and both would write to one journal.
    expect((await journal.admitRun("run-race")).admitted).toBe(true);
    const second = await journal.admitRun("run-race");
    expect(second.admitted).toBe(false);
    expect(second.existing?.status).toBe("running");
  });

  it("hands the claim to one caller only", async () => {
    // The claim is what decides whether a caller attaching to a RUNNING run may
    // continue it: taking it means the previous holder is gone, failing it means
    // someone is actively working the run and continuing would duplicate every
    // unrecorded effect in it.
    await journal.admitRun("run-claim");
    expect(await journal.claimRun("run-claim", "holder-a", 60_000)).toBe(true);
    expect(await journal.claimRun("run-claim", "holder-b", 60_000)).toBe(false);
    // The holder that owns it renews rather than colliding with itself.
    expect(await journal.claimRun("run-claim", "holder-a", 60_000)).toBe(true);
  });

  it("stops offering a claimed run to a poller", async () => {
    await journal.admitRun("run-swept");
    expect(await journal.dueRuns(Date.now(), 10)).toContain("run-swept");
    await journal.claimRun("run-swept", "holder-a", 60_000);
    expect(await journal.dueRuns(Date.now(), 10)).not.toContain("run-swept");
  });
});

describe("a run is claimed by its admission", () => {
  it("is never offered to a poller, and refuses another holder", async () => {
    await journal.admitRun("run-owned", { claim: { holder: "starter", ttlMs: 60_000 } });
    expect(await journal.dueRuns(Date.now(), 10)).not.toContain("run-owned");
    expect(await journal.claimRun("run-owned", "poller", 60_000)).toBe(false);
    expect(await journal.claimRun("run-owned", "starter", 60_000)).toBe(true);
  });

  it("stays unseen by a poller sweeping while it is being admitted", async () => {
    // The window a claim taken after admission leaves open: the record is on
    // disk and `running` before the admitter holds it.
    // Few admissions on purpose: each one is an fsync, and one already holds
    // that window open long enough for the sweep to land in it.
    let admitting = true;
    const sightings: string[] = [];
    const sweeping = (async () => {
      while (admitting) sightings.push(...(await journal.dueRuns(Date.now(), 10)));
    })();
    for (let i = 0; i < 8; i++) {
      await journal.admitRun(`run-mid-${i}`, { claim: { holder: "starter", ttlMs: 60_000 } });
    }
    admitting = false;
    await sweeping;
    expect(sightings).toEqual([]);
  });

  it("leaves a run it did not admit with the claim it had", async () => {
    await journal.admitRun("run-taken");
    await journal.claimRun("run-taken", "holder-a", 60_000);
    const second = await journal.admitRun("run-taken", {
      claim: { holder: "holder-b", ttlMs: 60_000 },
    });
    expect(second.admitted).toBe(false);
    expect(await journal.claimRun("run-taken", "holder-b", 60_000)).toBe(false);
  });
});

describe("the durable handle rides the invocation context", () => {
  it("is carried by deriveContext like every other member", async () => {
    await journal.admitRun("run-8");
    const handle = await LocalRunHandle.open("run-8", journal);
    const durable = deriveContext(UNCANCELLABLE_CONTEXT, { durable: handle });
    // The property the whole seam rests on: a nested dispatch picks the handle
    // up with no per-module effort, so a sequence two levels down journals under
    // the outer step's path. A rebuild site that dropped it would leave those
    // steps silently unjournaled.
    const nested = deriveContext(durable, { invocationId: 7 });
    expect(nested.durable).toBe(handle);
  });
});
