import { InvokeError } from "@telorun/sdk";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * What clears a call is read the same way by the check a load runs and by a
 * retry deciding whether to repeat it, whatever reference its mark, its default
 * or its whole contract is reached through.
 */
const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__/attempt-record/marks");
const ANSWERS = Symbol.for("telo.test.attemptAnswers");

const dirs: string[] = [];
const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  delete (globalThis as Record<symbol, unknown>)[ANSWERS];
});

/** `Varied` as every configuration takes it, and as the application's flag decides. */
const ROOT = `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
variables: { flag: { env: FLAG, type: boolean, default: true } }
imports:
  Marks: ./marks
  Varied: %VARIED%`;
const SETTLED = "./marks/varied";
const UNDECIDED = '{ source: ./marks/varied, variables: { agreed: !cel "variables.flag" } }';

async function load(documents: string[], varied: string): Promise<Kernel> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-marks-")));
  dirs.push(dir);
  await fs.cp(FIXTURE, path.join(dir, "marks"), { recursive: true });
  const app = path.join(dir, "telo.yaml");
  await fs.writeFile(app, [ROOT.replace("%VARIED%", varied), ...documents].join("\n---\n"));
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  kernels.push(kernel);
  await kernel.load(app);
  return kernel;
}

/** A call of a kind of the fixture. */
interface Call {
  readonly kind: string;
  readonly inputs: string;
  /** What its resource writes. */
  readonly fields?: string;
}
const nameOf = (index: number): string => `call${index}`;
const senderOf = ({ kind, fields }: Call): string => `kind: ${kind}${fields ? `, ${fields}` : ""}`;

/** The calls a load refuses inside a slot that hands them out again. */
async function refused(calls: readonly Call[], varied: string): Promise<Set<number>> {
  const held = calls.map((call, i) => `{ kind: Marks.Hold, metadata: { name: ${nameOf(i)} }, to: { ${senderOf(call)} }, inputs: ${call.inputs} }`);
  const diagnostics = await load(held, varied).then(
    () => [],
    (err: { diagnostics?: readonly { code?: string; origin?: { resource?: { name?: string } }; message: string }[] }) => err.diagnostics ?? Promise.reject(err),
  );
  expect(diagnostics.filter(({ code }) => code !== "ZONE_ATTRIBUTE_VIOLATED")).toEqual([]);
  return new Set(diagnostics.map(({ origin }) => calls.findIndex((_, i) => origin?.resource?.name?.startsWith(`${nameOf(i)}`) && !/\d/.test(origin.resource.name[nameOf(i).length] ?? ""))));
}

/** The calls a retry repeats after a failure proving nothing. */
async function repeated(calls: readonly Call[], varied: string): Promise<Set<number>> {
  const kernel = await load(
    calls.flatMap((call, i) => [
      `{ ${senderOf(call)}, metadata: { name: ${nameOf(i)} } }`,
      `kind: Telo.Sequence\nmetadata: { name: job${i} }\nsteps: [{ name: a, invoke: !ref ${nameOf(i)}, inputs: ${call.inputs}, retry: { attempts: 1, initialDelay: 0s, jitter: none } }]`,
    ]),
    varied,
  );
  await kernel.boot();
  const attempts = new Map<string, number>();
  (globalThis as Record<symbol, unknown>)[ANSWERS] = async (name: string) => {
    attempts.set(name, (attempts.get(name) ?? 0) + 1);
    throw new InvokeError("ERR_UNKNOWN", "the answer was lost");
  };
  for (const i of calls.keys()) {
    await expect(kernel.invoke(`Telo.Sequence.job${i}`, {})).rejects.toMatchObject({ code: "ERR_UNKNOWN" });
  }
  return new Set([...calls.keys()].filter((i) => attempts.get(nameOf(i)) === 2));
}

/** For each call whether it is cleared, both halves answering alike. */
async function expectCleared(cases: readonly (readonly [Call, boolean])[], varied = SETTLED): Promise<void> {
  const calls = cases.map(([call]) => call);
  const verdicts = (cleared: (i: number) => boolean) => calls.map(({ kind, inputs }, i) => [kind, inputs, cleared(i)]);
  const expected = verdicts((i) => cases[i]![1]);
  const [held, runs] = [await refused(calls, varied), await repeated(calls, varied)];
  expect(verdicts((i) => !held.has(i))).toEqual(expected);
  expect(verdicts((i) => runs.has(i))).toEqual(expected);
}

const NONE = "{}";
const YES = "{ again: true }";
const NO = "{ again: false }";
const of = (kind: string, inputs: string, cleared: boolean, fields?: string): readonly [Call, boolean] => [{ kind, inputs, ...(fields ? { fields } : {}) }, cleared];

describe("a value that clears a call", () => {
  it("is read alike by the check and by a retry, whatever the mark is reached through", async () => {
    // A default standing beside the reference is in the call; one the referenced
    // shape writes is not (`invocation-contract.md` §4.2), so it clears nothing.
    const defaulted = ["BesideDefault", "Imported", "Local", "Folded", "Parts", "Pointer", "WholeNamed", "WholeExtended", "WholeRaw", "Taken"];
    const undefaulted = ["Own", "OwnDefault", "ImportedDefault", "LocalDefault", "FoldedDefault", "WholeImported"];
    await expectCleared([
      ...[...defaulted, ...undefaulted].flatMap((kind) => [
        of(`Marks.${kind}`, YES, true),
        of(`Marks.${kind}`, NO, false),
        of(`Marks.${kind}`, NONE, defaulted.includes(kind)),
      ]),
      // On the items of a list, and of what each item references.
      of("Marks.List", "{ entries: [{ id: a }] }", true),
      of("Marks.List", "{ entries: [{ id: a }, {}] }", false),
      of("Marks.ListOwn", "{ entries: [{}] }", true),
      of("Marks.ListOwn", "{ entries: [{ id: false }] }", false),
    ]);
  });

  it("is read alike off the configuration a call falls back to", async () => {
    await expectCleared([
      of("Marks.Kept", NONE, true, "copies: 0"),
      of("Marks.Kept", NONE, false),
      of("Marks.KeptDefault", NONE, true),
      of("Marks.KeptDefault", NONE, false, "copies: 1"),
      of("Marks.KeptBehind", NONE, false),
    ]);
  });

  it("is read off the contract in force, and off none the resource writes itself", async () => {
    await expectCleared([
      of("Marks.Replaced", YES, false),
      of("Marks.Replaced", NONE, false),
      of("Marks.Remarked", "{ sure: true }", true),
      of("Marks.Remarked", "{ sure: false, again: true }", false),
      of("Marks.Narrowed", YES, true),
      of("Marks.Narrowed", YES, false, "inputType: { type: object, properties: { again: { type: boolean } } }"),
    ]);
  });

  it("is read off a shape a choice writes where every configuration takes one of its options, and off none where they differ", async () => {
    await expectCleared([of("Varied.Whole", YES, true), of("Varied.Whole", NONE, true), of("Varied.Member", YES, true)]);
    await expectCleared([of("Varied.Member", YES, false), of("Varied.Member", NONE, false)], UNDECIDED);
  });
});
