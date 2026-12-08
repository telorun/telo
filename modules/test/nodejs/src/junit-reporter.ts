import type { ResourceContext } from "@telorun/sdk";
import * as fs from "fs";
import * as path from "path";
import { renderJUnit } from "./junit-document.js";
import { readSuiteResult, type ReportedRun } from "./suite-result.js";

interface JUnitReporterManifest {
  file: string | null;
}

/** Per kernel, per file: the report of each suite of this run, keyed by suite identity, and the writes in flight. */
interface RunFiles {
  runs: Map<string, Map<string, ReportedRun>>;
  writes: Map<string, Promise<void>>;
}
const registry = new Map<string, RunFiles>();

function filesOf(kernelInstanceId: string): RunFiles {
  let files = registry.get(kernelInstanceId);
  if (!files) {
    files = { runs: new Map(), writes: new Map() };
    registry.set(kernelInstanceId, files);
  }
  return files;
}

/** The suite's module directory and name: its tests are named relative to that directory, so the first one gives it. Two suites of one name in different modules differ by it. */
function suiteIdentity(run: ReportedRun): string {
  const first = run.tests[0];
  let dir = "";
  if (first) {
    dir = first.file;
    for (let i = first.name.split("/").length; i > 0; i--) dir = path.dirname(dir);
  }
  return `${dir}\0${run.suite}`;
}

let tempCounter = 0;

/** Writes beside `file` and renames over it, so a reader never sees half a document. */
async function replaceFile(file: string, content: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${tempCounter++}.tmp`;
  try {
    await fs.promises.writeFile(temp, content, "utf8");
    await fs.promises.rename(temp, file);
  } catch (err) {
    await fs.promises.rm(temp, { force: true });
    throw err;
  }
}

export async function create(manifest: JUnitReporterManifest, ctx: ResourceContext) {
  const file = manifest.file === null || manifest.file === undefined ? null : String(manifest.file);
  return {
    // A reload's generation starts a report afresh: nothing of this file outlives it.
    init: () =>
      ctx.effect("junit report registry", async () => ({
        result: undefined,
        inverse: async () => {
          const files = registry.get(ctx.kernelInstanceId);
          if (!files || file === null) return;
          await files.writes.get(file)?.catch(() => undefined);
          files.runs.delete(file);
          files.writes.delete(file);
          if (files.runs.size === 0 && files.writes.size === 0) registry.delete(ctx.kernelInstanceId);
        },
      })),
    invoke: async (input: unknown): Promise<void> => {
      if (file === null) return;
      const run = readSuiteResult(input);
      const files = filesOf(ctx.kernelInstanceId);
      const suites = files.runs.get(file) ?? new Map<string, ReportedRun>();
      suites.set(suiteIdentity(run), run);
      files.runs.set(file, suites);
      // Each write holds the document as of its own call; chaining keeps the last call's the last on disk.
      const content = renderJUnit([...suites.values()]);
      const write = (files.writes.get(file) ?? Promise.resolve()).catch(() => undefined).then(() => replaceFile(file, content));
      files.writes.set(file, write);
      await write;
    },
  };
}
