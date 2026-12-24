import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

const FIXTURES = join(ROOT, "tests/__fixtures__/configurations");

/** Each finding of `code` the analysis of `name` reports: where, and what it says. */
async function findings(name: string, code: string): Promise<[unknown, string][]> {
  const loaded = await loadFile(join(FIXTURES, name));
  return new StaticAnalyzer()
    .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, applicationSources: loaded.applicationSources, positions: loaded.positions })
    .filter((d) => d.code === code)
    .map((d) => [(d.data as { path?: unknown }).path, d.message]);
}

const CO_REFERRER =
  "which makes it a co-referrer that every dispatch through a 'callsCoReferrers' slot naming Shared.Joined calls, but it is declared in the library imported as 'Inner' in the `with:` scope of";
const OUTLIVES =
  "which exists only while that scope runs, while Shared.Joined outlives it; declare the handler in a module that lives as long as Shared.Joined.";
const REACHED = "Imported library 'CoReferrerScopedListening', reached through import 'Inner': Co.Listener (CoKinds.Listener) 'onShared' names Shared.Joined at 'topic',";

describe("a co-referrer that exists only while a scope runs, over every configuration", () => {
  it("is refused at a scope member only where a choice declares its holder", async () => {
    expect(await findings("co-referrer-scoped-choice.yaml", "CO_REFERRER_SCOPED")).toEqual([
      [
        "then.with[0].topic",
        "Co.Listener (CoKinds.Listener) 'captureJoined' names Joined at 'topic', which makes it a co-referrer that every dispatch through a 'callsCoReferrers' slot naming Joined calls, but it is declared in the `with:` scope of 'announceTest', so it exists only while that scope runs and no such dispatch can reach it; declare it at module scope. (when variables.flag1 is true)",
      ],
    ]);
  });

  it("is refused in a scoped import's instance where that import is present, worded by its holder", async () => {
    expect(await findings("co-referrer-scoped-import-choice.yaml", "CO_REFERRER_SCOPED")).toEqual([
      ["then.with[0]", `${REACHED} ${CO_REFERRER} 'first', ${OUTLIVES} (when variables.flag1 is true)`],
      ["then.with[0]", `${REACHED} ${CO_REFERRER} 'second', ${OUTLIVES} (when variables.flag1 is false)`],
    ]);
  });

  it("is refused in the instance of a scoped import a choice writes as a member", async () => {
    expect(await findings("co-referrer-scoped-import-item-choice.yaml", "CO_REFERRER_SCOPED")).toEqual([
      ["with[0].then", `${REACHED} ${CO_REFERRER} 'first', ${OUTLIVES} (when variables.flag1 is true)`],
    ]);
  });
});

describe("a use selector written in CEL, over every configuration", () => {
  it("is refused where the branch writing it is taken", async () => {
    expect(await findings("dynamic-selector-choice.yaml", "X_TELO_REF_DYNAMIC_SELECTOR")).toEqual([
      [
        "shapeOnly.then",
        "The mode selector at 'shapeOnly' is a CEL expression, so which 'use' holds for the reference at 'next' cannot be resolved statically. The selector must be a literal or take its schema default — a call graph known only at runtime is not statically analyzable. Write the mode as a literal, or split the wiring into one resource per mode. (when variables.flag1 is true)",
      ],
    ]);
  });
});

const NEVER_RUN = "Telo.Sequence/reader: 'job' reports 'done' only while it is running, and nothing starts it";
const ADD = "Add '!ref job' to a targets: list, or invoke it from a step.";
const ANOTHER = "another resource named 'job' is started, but not the one this expression reads";

describe("a status read nothing starts, over every configuration", () => {
  it("is refused where the target starting it is not taken", async () => {
    expect(await findings("never-run-flag-target.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      ["steps[0].value", `${NEVER_RUN}. ${ADD} (when variables.flag1 is false)`],
    ]);
  });

  it("is matched by the declaration it reads, a started scope member of its name covering nothing", async () => {
    expect(await findings("never-run-member-collision.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      ["steps[0].value", `${NEVER_RUN}. ${ADD} (when variables.flag1 is false)`],
      ["steps[0].value", `${NEVER_RUN}; ${ANOTHER}. ${ADD} (when variables.flag1 is true)`],
    ]);
  });

  it("is covered by a library target the boot graph starts, where that target is booted", async () => {
    expect(await findings("never-run-boot-target.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      [
        "steps[0].value",
        "Telo.Sequence/reader: 'Jobs.job' reports 'done' only while it is running, and nothing starts it. Add '!ref Jobs.job' to a targets: list, or invoke it from a step. (when variables.flag1 is false)",
      ],
    ]);
  });

  it("is not covered by a library starting its own resource of the name", async () => {
    expect(await findings("never-run-library-collision.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      ["steps[0].value.then", `${NEVER_RUN}; ${ANOTHER}. ${ADD} (when variables.flag1 is true)`],
    ]);
  });

  it("is not covered by a library's runner nothing boots, naming the target the runner holds", async () => {
    expect(await findings("never-run-unbooted-runner.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      [
        "steps[0].value",
        "Telo.Sequence/reader: 'X.job' reports 'done' only while it is running, and nothing starts it: 'X.stack' starts it, but nothing starts 'X.stack'. Add '!ref X.stack' to a targets: list. (when variables.flag1 is false)",
      ],
    ]);
  });

  it("is not covered by the application's own runner nothing boots, naming the target the runner holds", async () => {
    expect(await findings("never-run-own-runner.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      [
        "steps[0].value",
        "Telo.Sequence/reader: 'job' reports 'done' only while it is running, and nothing starts it: 'stack' starts it, but nothing starts 'stack'. Add '!ref stack' to a targets: list. (when variables.flag1 is false)",
      ],
    ]);
  });

  it("is covered by a mounted router's handler, and not by a handler of a listener nothing boots", async () => {
    expect(await findings("never-run-mounted-handler.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      [
        "steps[1].value.then",
        "Telo.Sequence/reader: 'heard' reports 'done' only while it is running, and nothing starts it: 'listener' starts it, but nothing starts 'listener'. Add '!ref listener' to a targets: list. (when variables.flag1 is true)",
      ],
    ]);
  });

  it("is covered by a body entry a booted templated service's `targets:` starts", async () => {
    expect(await findings("never-run-template-stack.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      [
        "steps[0].value",
        "Telo.Sequence/reader: 'X.job' reports 'done' only while it is running, and nothing starts it. Add '!ref X.job' to a targets: list, or invoke it from a step. (when variables.flag1 is false)",
      ],
    ]);
  });

  it("is covered by an inline `targets:` item of a booted body, where the choice holding it is taken", async () => {
    expect(await findings("never-run-body-inline-target.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      ["steps[0].value", `${NEVER_RUN}. ${ADD} (when variables.flag1 is false)`],
    ]);
  });

  it("is covered by a root inline invoke step for the application's own job alone", async () => {
    expect(await findings("never-run-root-invoke.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      [
        "steps[1].value",
        "Telo.Sequence/reader: 'X.job' reports 'done' only while it is running, and nothing starts it; another resource named 'job' is started, but not the one this expression reads. Add '!ref X.job' to a targets: list, or invoke it from a step.",
      ],
    ]);
  });
});

const DUPLICATE = "an instance starts once, so this entry starts nothing. Remove one of the two.";

describe("a second start of one instance, over every configuration", () => {
  it("is refused where the root `targets:` item starting it again is taken", async () => {
    expect(await findings("target-duplicate-choice.yaml", "TARGET_DUPLICATE")).toEqual([
      [
        "targets[1].then",
        `Telo.Application/TargetDuplicateChoice 'targets[1].then' starts 'job', which Telo.Application/TargetDuplicateChoice 'targets[0]' already started; ${DUPLICATE} (when variables.flag1 is true)`,
      ],
    ]);
  });

  it("names the first earlier start taken where it holds", async () => {
    expect(await findings("target-duplicate-first-present.yaml", "TARGET_DUPLICATE")).toEqual([
      [
        "targets[2]",
        `Telo.Application/TargetDuplicateFirstPresent 'targets[2]' starts 'job', which Telo.Target/first 'targets[0]' already started; ${DUPLICATE} (when variables.flag1 is true)`,
      ],
      [
        "targets[2]",
        `Telo.Application/TargetDuplicateFirstPresent 'targets[2]' starts 'job', which Telo.Target/second 'targets[0]' already started; ${DUPLICATE} (when variables.flag1 is false)`,
      ],
      [
        "targets[0]",
        `Telo.Target/second 'targets[0]' starts 'job', which Telo.Target/first 'targets[0]' already started; ${DUPLICATE} (when variables.flag1 is true)`,
      ],
    ]);
  });
});

describe("a `Telo.Target` named alike under both branches of a choice", () => {
  it("starts each branch's own instances, for a duplicate start and a status read alike", async () => {
    expect(await findings("target-branch-starts.yaml", "TARGET_DUPLICATE")).toEqual([
      [
        "targets[1]",
        `Telo.Application/TargetBranchStarts 'targets[1]' starts 'Jobs.first', which Telo.Target/stack 'targets[0]' already started through Telo.Target/stackA, Telo.Target/innerA; ${DUPLICATE} (when variables.flag1 is true)`,
      ],
    ]);
    expect(await findings("target-branch-starts.yaml", "OBSERVED_STATE_NEVER_RUN")).toEqual([
      [
        "steps[0].value",
        "Telo.Sequence/reader: 'Jobs.second' reports 'done' only while it is running, and nothing starts it. Add '!ref Jobs.second' to a targets: list, or invoke it from a step. (when variables.flag1 is true)",
      ],
    ]);
  });
});

const UNREACHED = "Co.Listener (CoKinds.Listener) 'onJoined' names";

describe("a co-referrer no dispatch reaches, over every configuration", () => {
  it("is reported where its only dispatch is not declared", async () => {
    expect(await findings("co-referrer-unreached-choice.yaml", "CO_REFERRER_UNREACHED")).toEqual([
      [
        "topic",
        `${UNREACHED} Joined at 'topic', but no dispatch through a 'callsCoReferrers' slot names that Joined in this application, so it is never called. (when variables.flag1 is false)`,
      ],
    ]);
  });

  it("is worded by the dispatch naming another instance of its target where that dispatch is declared", async () => {
    expect(await findings("co-referrer-twin-choice.yaml", "CO_REFERRER_UNREACHED")).toEqual([
      [
        "topic",
        `${UNREACHED} Topic.Joined at 'topic', but no dispatch through a 'callsCoReferrers' slot names that Topic.Joined in this application, so it is never called. (when variables.flag1 is false)`,
      ],
      [
        "topic",
        `${UNREACHED} Topic.Joined at 'topic', but no dispatch through a 'callsCoReferrers' slot names that Topic.Joined: the dispatch names another instance of it, because module 'TwinChoiceTopic' is imported more than once as isolated. Declare that library 'lifecycle: shared' so every import reaches one instance. (when variables.flag1 is true)`,
      ],
    ]);
  });
});
