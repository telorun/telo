import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

const FIXTURES = join(ROOT, "tests/__fixtures__/configurations");

/** Each `CALLABLE_REFERENCE_NOT_DATA` the analysis of `name` reports: where,
 *  and what it says. */
async function findings(name: string): Promise<[unknown, string][]> {
  const loaded = await loadFile(join(FIXTURES, name));
  return new StaticAnalyzer()
    .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, applicationSources: loaded.applicationSources, positions: loaded.positions })
    .filter((d) => d.code === "CALLABLE_REFERENCE_NOT_DATA")
    .map((d) => [(d.data as { path?: unknown }).path, d.message]);
}

const LATE =
  "holds `!cel` at 'greeting', evaluated after it is created, so its configuration is not data yet. A native function receives each dependency's configuration once, at creation: write a literal there, or an expression in a field its kind evaluates at creation.";

describe("a native function's data site, over every configuration", () => {
  it("is refused where its referent holds a per-call expression, and only there", async () => {
    expect(await findings("callable-data-runtime-choice.yaml")).toEqual([
      [
        "target",
        `Kinds.Peek (CallableDataKinds.Peek)/peekLate: holds 'late' at 'target' as data, but it ${LATE} (when variables.flag1 is true)`,
      ],
    ]);
  });

  it("is worded by what is first refused on the way, in each configuration", async () => {
    expect(await findings("callable-data-chain-choice.yaml")).toEqual([
      [
        "source",
        `Self.Read (CallableDataChainChoice.Read)/read: holds 'first' at 'source' as data, but 'second', which it reaches through 'first', ${LATE} (when variables.flag1 is true)`,
      ],
      [
        "source",
        "Self.Read (CallableDataChainChoice.Read)/read: holds 'first' at 'source' as data, but the references 'first' → 'second' → 'first' form a cycle, so its configuration would contain itself. (when variables.flag1 is false)",
      ],
    ]);
  });

  it("is refused for a reference cycle only where a choice closes it", async () => {
    expect(await findings("callable-data-cycle-choice.yaml")).toEqual([
      [
        "source",
        "Self.Read (CallableDataCycleChoice.Read)/read: holds 'first' at 'source' as data, but the references 'first' → 'second' → 'first' form a cycle, so its configuration would contain itself. (when variables.flag1 is true)",
      ],
    ]);
  });

  it("is refused inside a branch no configuration takes, in no configuration", async () => {
    expect(await findings("callable-data-dead-branch.yaml")).toEqual([
      [
        "else.target",
        `Kinds.Peek (CallableDataKinds.Peek)/peek: holds 'late' at 'target' as data, but it ${LATE} (in a branch no configuration takes)`,
      ],
    ]);
  });

  it("is refused at the import supplying a library's input with a declaration that varies", async () => {
    expect(await findings("callable-data-input-declaration-choice.yaml")).toEqual([
      [
        "imports.Input",
        `Imported library 'CallableDataInput', reached through import 'Input': Kinds.Peek (CallableDataKinds.Peek)/peekInput: holds 'source' at 'target' as data, but it ${LATE} (when variables.flag1 is true)`,
      ],
    ]);
  });
});
