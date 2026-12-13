import type {
  InvokeContext,
  KindRef,
  ResourceContext,
  RuntimeFailure,
  RuntimeIsolation,
  RuntimeRun,
  Runnable,
  Stream,
} from "@telorun/sdk";
import {
  ERR_INVOKE_CANCELLED,
  RuntimeError,
  celDurationFromNanos,
  formatRuntimeFailure,
  integerInput,
  isCancellationError,
  isSuspension,
  runtimeFailureCause,
  timestampMillis,
} from "@telorun/sdk";
import { Static, Type } from "@sinclair/typebox";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { OutputTail, droppedMarker, type RetainedOutput } from "./output-tail.js";
import { parseShard, shardTests } from "./shard.js";
import { discoverTests } from "./test-discovery.js";

/** Available cores minus one, at least 1. */
const defaultConcurrency = (): number => {
  const cores = os.availableParallelism();
  // Bun derives it from `navigator`, which code in the process may replace.
  if (!Number.isInteger(cores)) {
    throw new Error(`Test.Suite: the host reports ${String(cores)} available cores; set 'concurrency'.`);
  }
  return Math.max(1, cores - 1);
};
/** How long the reporters of a cancelled run have, all of them together. */
export const CANCELLED_REPORTERS_BUDGET_MS = 5000;

const schema = Type.Object({
  metadata: Type.Object({
    name: Type.String(),
  }),
  include: Type.Optional(
    Type.Array(Type.String()),
  ),
  exclude: Type.Optional(
    Type.Array(Type.String()),
  ),
  filter: Type.Optional(Type.String()),
  concurrency: Type.Optional(Type.Integer({ minimum: 1 })),
  isolation: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("process")])),
  allowEmpty: Type.Optional(Type.Boolean()),
  shard: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  env: Type.Optional(Type.Record(Type.String(), Type.String())),
  reporters: Type.Optional(Type.Array(Type.Unknown())),
});

type SuiteManifest = Static<typeof schema>;

/** One finished test: what the console prints and the reporters receive. */
interface TestRecord {
  name: string;
  file: string;
  durationMs: number;
  failure?: RuntimeFailure;
  /** The failure came from the child's own stderr rather than from the suite. */
  failureFromChild: boolean;
  output?: RetainedOutput;
}

/** A test in flight, until it settles or the run is cancelled. */
interface RunningTest {
  name: string;
  file: string;
  startMs: number;
  tail: OutputTail;
  run?: RuntimeRun;
  finalized: boolean;
}

interface Outcome {
  failure?: RuntimeFailure;
  failureFromChild: boolean;
}

interface ReporterFailure {
  index: number;
  kind: string;
  code?: string;
  message: string;
}

function createColors(stream: NodeJS.WritableStream) {
  const useColor = (stream as any).isTTY ?? false;
  const c = (code: string, text: string) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
  return {
    bold: (t: string) => c("1", t),
    red: (t: string) => c("31", t),
    green: (t: string) => c("32", t),
    yellow: (t: string) => c("33", t),
    dim: (t: string) => c("2", t),
  };
}

/** POSIX separators, matching how discovery already normalizes the paths it
 *  globs against — a label that reads `modules\shell\tests\x.yaml` on one host
 *  and `modules/shell/tests/x.yaml` on another makes the same failure look like
 *  two, and is what a user copies back into the filter. */
function labelFor(testPath: string, baseDir: string): string {
  return path.relative(baseDir, testPath).split(path.sep).join("/");
}

function tryReadFile(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function parseEnvFile(content: string | null): Record<string, string> {
  if (!content) return {};
  const result: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/**
 * Loads .env and .env.local files (in that order) from the directory of
 * the manifest, layered under (and overridden by) the host environment.
 *
 * `hostEnv` is the suite controller's `ctx.env` (the sanctioned host-env
 * snapshot) — not the locked `process.env` — and takes precedence over the
 * .env files, matching CLI behaviour. `suiteEnv` — the suite's own `env` —
 * wins over all of it: it is what the suite's author computed for these tests
 * (an address learnt at startup), which a stray host variable of the same name
 * must not replace.
 */
export function buildEnvForManifest(
  manifestPath: string,
  hostEnv: Record<string, string | undefined>,
  suiteEnv: Record<string, string>,
): Record<string, string | undefined> {
  const dir = path.dirname(path.resolve(manifestPath));
  const base = parseEnvFile(tryReadFile(path.join(dir, ".env")));
  const local = parseEnvFile(tryReadFile(path.join(dir, ".env.local")));
  return { ...base, ...local, ...hostEnv, ...suiteEnv };
}

/**
 * Drain one of a run's output streams into the test's retained tail, optionally
 * forwarding each chunk on as it arrives.
 *
 * Both at once is the point: with several tests in flight their output has to be
 * withheld until the test finishes, or two workers interleave mid-line; with a
 * single test there is nothing to interleave with and the author wants to watch
 * it happen — and a report still wants its tail. The seam returns streams rather
 * than captured text precisely so this is the caller's choice.
 */
async function collect(
  stream: Stream<string>,
  tail: OutputTail,
  forwardTo: NodeJS.WritableStream | undefined,
): Promise<void> {
  for await (const chunk of stream) {
    if (forwardTo) forwardTo.write(chunk);
    tail.push(chunk);
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function durationOfMillis(ms: number) {
  return celDurationFromNanos(BigInt(Math.max(0, Math.round(ms))) * 1_000_000n);
}

async function runOneTest(
  test: RunningTest,
  forwardOutput: boolean,
  parentStdout: NodeJS.WritableStream,
  parentStderr: NodeJS.WritableStream,
  hostEnv: Record<string, string | undefined>,
  suiteEnv: Record<string, string>,
  runtime: ResourceContext["runtime"],
  isolation: RuntimeIsolation | undefined,
  cancelledReason: () => string | undefined,
): Promise<Outcome> {
  let run: RuntimeRun;
  try {
    // The host's own manifest machinery, reached through the SDK rather than by
    // importing the kernel — so a published `test` module binds to a versioned
    // contract instead of to whatever kernel happens to load it.
    run = await runtime.run(test.file, {
      env: buildEnvForManifest(test.file, hostEnv, suiteEnv),
      ...(isolation !== undefined ? { isolation } : {}),
    });
  } catch (err) {
    return { failure: { message: messageOf(err) }, failureFromChild: false };
  }
  test.run = run;
  // The run was cancelled while the child was starting.
  if (test.finalized) void run.cancel(cancelledReason());

  // Drain both streams concurrently with waiting for the exit code. A stream
  // left unread stalls the child once its channel fills — the same backpressure
  // a pipe has — so neither may be skipped.
  const [, , exitCode, failure] = await Promise.all([
    collect(run.stdout, test.tail, forwardOutput ? parentStdout : undefined),
    collect(run.stderr, test.tail, forwardOutput ? parentStderr : undefined),
    run.exitCode,
    run.failure,
  ]);
  if (exitCode === 0) return { failureFromChild: false };
  if (failure) return { failure, failureFromChild: true };
  return { failure: { message: `exited with code ${exitCode}` }, failureFromChild: false };
}

export async function create(
  manifest: SuiteManifest,
  ctx: ResourceContext,
): Promise<Runnable> {
  const { bold, red, green, yellow, dim } = createColors(ctx.stderr);
  const reporters: KindRef[] = (manifest.reporters ?? []).map((entry) => ctx.ensureKindRef(entry));
  const suiteName = String(manifest.metadata.name);

  return {
    run: async (invokeCtx?: InvokeContext) => {
      const requestedConcurrency =
        manifest.concurrency === undefined
          ? defaultConcurrency()
          : integerInput(manifest.concurrency);
      if (requestedConcurrency === undefined) {
        throw new Error(
          `Test.Suite.${suiteName}: 'concurrency' must be an integer a number can hold, got ${String(manifest.concurrency)}.`,
        );
      }

      const shard = parseShard(suiteName, manifest.shard);

      const startedAt = ctx.now();
      const startMs = timestampMillis(startedAt);

      // The suite discovers test manifests by walking the declaring module's own
      // directory. `resolveModuleFile` is what knows where that is (an artifact
      // directory for a published module, the manifest's directory locally), so
      // discovery never silently falls back to the process working directory.
      let baseDir = "";
      let tests: string[] = [];
      let discoveryError: unknown;
      try {
        const baseUri = await ctx.resolveModuleFile("./");
        if (!baseUri.startsWith("file://")) {
          throw new Error(
            `Test.Suite cannot discover tests: the declaring module resolved to '${baseUri}', ` +
              `which is not a local directory.`,
          );
        }
        baseDir = path.resolve(fileURLToPath(baseUri));
        tests = discoverTests(
          baseDir,
          manifest.include ?? ["**/tests/*.yaml"],
          manifest.exclude ?? ["**/__fixtures__/**"],
          manifest.filter || undefined,
        );
      } catch (err) {
        discoveryError = err;
        tests = [];
      }

      const discovered = tests.length;
      if (shard && !discoveryError) {
        tests = shardTests(tests, shard, (file) => labelFor(file, baseDir));
        ctx.stdout.write(
          `Test.Suite.${suiteName}: shard ${shard.index}/${shard.total} \u2014 ${tests.length} of ${discovered} tests\n`,
        );
      }

      const singleTest = tests.length === 1;
      const records: TestRecord[] = [];
      const running = new Set<RunningTest>();
      const concurrency = singleTest ? 1 : Math.max(1, Math.min(requestedConcurrency, tests.length));
      let cancelReason: string | undefined;
      let started = 0;

      const finish = (test: RunningTest, outcome: Outcome): void => {
        test.finalized = true;
        running.delete(test);
        const durationMs = timestampMillis(ctx.now()) - test.startMs;
        // A failure that did not come from the child adds its own line to the tail.
        if (outcome.failure && !outcome.failureFromChild) {
          const text = test.tail.snapshot().text;
          if (text !== "" && !text.endsWith("\n")) test.tail.push("\n");
          test.tail.push(`${outcome.failure.message}\n`);
        }
        const tail = test.tail.snapshot();
        const record: TestRecord = {
          name: test.name,
          file: test.file,
          durationMs,
          failureFromChild: outcome.failureFromChild,
          ...(outcome.failure ? { failure: outcome.failure } : {}),
          ...(outcome.failure && (tail.text !== "" || tail.droppedBytes > 0) ? { output: tail } : {}),
        };
        records.push(record);

        if (!record.failure) {
          ctx.stdout.write(green("PASS") + " " + dim(record.name) + " " + dim(`(${durationMs}ms)`) + "\n");
          return;
        }
        // Compose the whole FAIL block into one write so a parallel worker's
        // output can't interleave between the header and the output tail. A
        // one-test run has streamed its output already, so it prints no block.
        let block =
          red("FAIL") + " " + record.name + " " + dim(`(${durationMs}ms)`) + " " + runtimeFailureCause(record.failure) + "\n";
        if (!singleTest && record.output) {
          if (record.output.droppedBytes > 0) block += droppedMarker(record.output.droppedBytes);
          block += record.output.text;
          if (!record.output.text.endsWith("\n")) block += "\n";
        }
        if (singleTest && !record.failureFromChild) block += dim(`  ${record.failure.message}`) + "\n";
        ctx.stderr.write(block);
      };

      const cancelRunning = (reason: string | undefined): void => {
        cancelReason = reason ?? "cancelled";
        for (const test of [...running]) {
          // Not awaited: the child's teardown is its own.
          void test.run?.cancel(cancelReason);
          finish(test, {
            failure: { code: ERR_INVOKE_CANCELLED, message: `cancelled before it finished: ${cancelReason}` },
            failureFromChild: false,
          });
        }
      };

      let nextIdx = 0;
      const worker = async () => {
        while (cancelReason === undefined) {
          const i = nextIdx++;
          if (i >= tests.length) return;
          const file = tests[i]!;
          const test: RunningTest = {
            name: labelFor(file, baseDir),
            file,
            startMs: timestampMillis(ctx.now()),
            tail: new OutputTail(),
            finalized: false,
          };
          started++;
          running.add(test);
          const outcome = await runOneTest(
            test,
            singleTest,
            ctx.stdout,
            ctx.stderr,
            ctx.env,
            manifest.env ?? {},
            ctx.runtime,
            manifest.isolation,
            () => cancelReason,
          );
          // A cancelled run recorded this test when it was cancelled.
          if (!test.finalized) finish(test, outcome);
        }
      };

      const token = invokeCtx?.cancellation;
      let release: (() => void) | undefined;
      const cancelled = new Promise<void>((resolve) => {
        release = token?.onCancelled((reason) => {
          cancelRunning(reason);
          resolve();
        });
      });
      try {
        await Promise.race([
          Promise.all(Array.from({ length: concurrency }, () => worker())),
          cancelled,
        ]);
      } finally {
        release?.();
      }

      const durationMs = timestampMillis(ctx.now()) - startMs;
      records.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const notStarted = tests.length - started;
      const result = {
        suite: suiteName,
        startedAt,
        duration: durationOfMillis(durationMs),
        tests: records.map((r) => ({
          name: r.name,
          file: r.file,
          status: r.failure ? "failed" : "passed",
          duration: durationOfMillis(r.durationMs),
          ...(r.failure ? { failure: r.failure, cause: runtimeFailureCause(r.failure) } : {}),
          ...(r.output ? { output: r.output } : {}),
        })),
        ...(cancelReason !== undefined ? { cancelled: { reason: cancelReason, notStarted } } : {}),
        ...(shard ? { shard: { index: shard.index, total: shard.total, discovered } } : {}),
      };

      const reporterFailures = await callReporters(result, cancelReason !== undefined, invokeCtx);

      const failed = records.filter((r) => r.failure);
      if (discovered === 0 && !discoveryError) {
        if (manifest.allowEmpty) {
          ctx.stderr.write(bold(yellow(`Test.Suite.${suiteName}: no tests found`)) + "\n");
        } else {
          ctx.stderr.write(
            bold(red(`Test.Suite.${suiteName}: no tests found`)) +
              dim(" — nothing matched include/exclude/filter; set allowEmpty to accept an empty run") +
              "\n",
          );
          ctx.requestExit(1);
        }
      }

      if (!singleTest && records.length > 0) {
        ctx.stdout.write("\n" + bold("Test Suite Results") + "\n");
        ctx.stdout.write(
          green(`  Passed: ${records.length - failed.length}`) +
            (failed.length > 0 ? "  " + red(`Failed: ${failed.length}`) : "") +
            "  " +
            dim(`Total: ${records.length}`) +
            (cancelReason !== undefined ? dim(` (cancelled: ${cancelReason}, ${notStarted} not started)`) : "") +
            (shard ? dim(` (shard ${shard.index}/${shard.total})`) : "") +
            "\n",
        );
        for (const r of failed) {
          ctx.stdout.write(
            red("FAIL") + " " + r.name + " " + dim(`(${r.durationMs}ms)`) + " " + runtimeFailureCause(r.failure!) + "\n",
          );
        }
      }

      if (failed.length > 0) ctx.requestExit(1);

      if (reporterFailures.length > 0) {
        const failure = reporterFailure(reporterFailures);
        if (cancelReason !== undefined || discoveryError) {
          ctx.stderr.write(
            formatRuntimeFailure({ ...failure, message: `${failure.code}: ${failure.message}` }, (source) => source),
          );
        } else {
          throw new RuntimeError(
            "ERR_TEST_REPORTER_FAILED",
            failure.message,
            failure.diagnostics!.map((d) => ({ ...(d.code ? { code: d.code } : {}), message: d.message })),
          );
        }
      }
      if (discoveryError) throw discoveryError;
      if (cancelReason !== undefined) token?.throwIfCancelled();
    },
  };

  function reporterFailure(failures: ReporterFailure[]): RuntimeFailure {
    return {
      code: "ERR_TEST_REPORTER_FAILED",
      message:
        `Test.Suite/${suiteName}: ${failures.length} ` +
        `reporter${failures.length === 1 ? "" : "s"} failed`,
      diagnostics: failures.map((f) => ({
        ...(f.code ? { code: f.code } : {}),
        message: `reporters[${f.index}] (${f.kind}) failed: ${f.message}`,
      })),
    };
  }

  /**
   * Hands `result` to each reporter in order. One failing does not stop the next;
   * a cancelled run calls them through an uncancelled context, all of them within
   * {@link CANCELLED_REPORTERS_BUDGET_MS}.
   */
  async function callReporters(
    result: Record<string, unknown>,
    cancelledRun: boolean,
    invokeCtx: InvokeContext | undefined,
  ): Promise<ReporterFailure[]> {
    const failures: ReporterFailure[] = [];
    const done = new Set<number>();
    let abandoned = false;
    const pass = async (): Promise<void> => {
      for (let index = 0; index < reporters.length && !abandoned; index++) {
        const ref = reporters[index]!;
        try {
          await ctx.invoke(ref.kind, ref.name, result, {
            ctx: cancelledRun ? ctx.rootContext() : invokeCtx,
          });
        } catch (err) {
          // A reporter finishing after the budget is already named as not finished.
          if (abandoned) return;
          if (isSuspension(err) || (!cancelledRun && isCancellationError(err))) throw err;
          const code = (err as { code?: unknown } | null)?.code;
          failures.push({
            index,
            kind: ref.kind,
            ...(typeof code === "string" && code ? { code } : {}),
            message: messageOf(err),
          });
        }
        done.add(index);
      }
    };
    if (!cancelledRun) {
      await pass();
      return failures;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<"expired">((resolve) => {
      timer = setTimeout(() => resolve("expired"), CANCELLED_REPORTERS_BUDGET_MS);
    });
    let outcome: "done" | "expired";
    try {
      outcome = await Promise.race([pass().then(() => "done" as const), expired]);
    } finally {
      clearTimeout(timer);
    }
    if (outcome === "expired") {
      abandoned = true;
      const seconds = CANCELLED_REPORTERS_BUDGET_MS / 1000;
      reporters.forEach((ref, index) => {
        if (!done.has(index)) {
          failures.push({ index, kind: ref.kind, message: `did not finish within ${seconds}s` });
        }
      });
      failures.sort((a, b) => a.index - b.index);
    }
    return failures;
  }
}
