import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { celDurationFromNanos, celTimestampFromMillis, runtimeFailureCause } from "@telorun/sdk";
import type { RuntimeFailure } from "@telorun/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { create as createGitHub } from "../src/github-reporter.js";
import {
  ANNOTATION_MESSAGE_MAX_BYTES,
  ANNOTATION_OVERFLOW,
  ANNOTATION_TRUNCATED,
  Workspace,
  annotationFor,
  escapeCommandMessage,
  escapeCommandProperty,
  truncateMessage,
} from "../src/github-annotations.js";
import { SUMMARY_BLOCK_MAX_BYTES, summaryBlock, summaryCause } from "../src/github-summary.js";
import { renderJUnit } from "../src/junit-document.js";
import { create as createJUnit } from "../src/junit-reporter.js";
import { readSuiteResult, type ReportedRun, type ReportedTest } from "../src/suite-result.js";
import { create as createSuite } from "../src/suite.js";

interface TestSpec {
  name: string;
  failure?: RuntimeFailure;
  output?: { text: string; droppedBytes: number };
  ms?: number;
}

/** A `Test.SuiteResult` as the suite hands it over, instants and durations being CEL values. */
function suiteResult(suite: string, tests: TestSpec[], extra: Record<string, unknown> = {}, workspace = "/work/acme") {
  return {
    suite,
    startedAt: celTimestampFromMillis(Date.UTC(2026, 11, 6, 9, 14, 2, 118)),
    duration: celDurationFromNanos(2_751_000_000n),
    tests: tests.map((t) => ({
      name: t.name,
      file: `${workspace}/${t.name}`,
      status: t.failure ? "failed" : "passed",
      duration: celDurationFromNanos(BigInt(t.ms ?? 100) * 1_000_000n),
      ...(t.failure ? { failure: t.failure, cause: runtimeFailureCause(t.failure) } : {}),
      ...(t.output ? { output: t.output } : {}),
    })),
    ...extra,
  };
}

const failed = (name: string, message = "boom", code?: string, extra: Partial<RuntimeFailure> = {}): TestSpec => ({
  name,
  failure: { ...(code ? { code } : {}), message, ...extra },
});

function jUnitOf(...results: ReturnType<typeof suiteResult>[]): string {
  return renderJUnit(results.map(readSuiteResult));
}

describe("JUnit document", () => {
  it("groups by directory, sorts suites, directories and cases, and writes the failure with its cause, type and tail", () => {
    const xml = jUnitOf(
      suiteResult("tests", [
        { ...failed("orders/tests/refund.yaml", "expected 200, got 409", "ERR_ASSERTION_FAILED"), output: { text: "expected 200, got 409\n", droppedBytes: 0 } },
        { name: "orders/tests/create.yaml", ms: 812 },
        {
          ...failed("billing/tests/invoice.yaml", "cannot be loaded", "ERR_MANIFEST_VALIDATION_FAILED", {
            diagnostics: [{ code: "UNRESOLVED_REFERENCE", message: "!ref stripeStub names no resource" }],
          }),
          ms: 95,
          output: { text: "billing/tests/invoice.yaml cannot be loaded\n  [UNRESOLVED_REFERENCE] x\n", droppedBytes: 0 },
        },
      ]),
    );
    expect(xml).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="tests" tests="3" failures="2" errors="0" skipped="0" time="2.751" timestamp="2026-12-06T09:14:02.118Z">
  <testsuite name="tests:billing/tests" tests="1" failures="1" errors="0" skipped="0" time="0.095">
    <testcase classname="billing/tests" name="invoice.yaml" file="billing/tests/invoice.yaml" time="0.095">
      <failure message="[UNRESOLVED_REFERENCE] !ref stripeStub names no resource" type="ERR_MANIFEST_VALIDATION_FAILED">billing/tests/invoice.yaml cannot be loaded
  [UNRESOLVED_REFERENCE] x
</failure>
    </testcase>
  </testsuite>
  <testsuite name="tests:orders/tests" tests="2" failures="1" errors="0" skipped="0" time="0.912">
    <testcase classname="orders/tests" name="create.yaml" file="orders/tests/create.yaml" time="0.812"/>
    <testcase classname="orders/tests" name="refund.yaml" file="orders/tests/refund.yaml" time="0.100">
      <failure message="[ERR_ASSERTION_FAILED] expected 200, got 409" type="ERR_ASSERTION_FAILED">expected 200, got 409
</failure>
    </testcase>
  </testsuite>
</testsuites>
`);
  });

  it("escapes text and attributes, removes ANSI escapes, replaces characters XML 1.0 forbids and omits type without a code", () => {
    const xml = jUnitOf(
      suiteResult("s", [
        {
          ...failed("a.yaml", 'a "q" <b> & \x1b[31mred\x1b[0m\ttab \x01 end'),
          output: { text: "x -> y & <z>\r\n\x1b[1mbold\x1b[0m \x07 \ud800\n", droppedBytes: 0 },
        },
      ]),
    );
    expect(xml).toContain('message="a &quot;q&quot; &lt;b&gt; &amp; red&#9;tab � end"');
    expect(xml).not.toContain("type=");
    expect(xml).toContain(">x -&gt; y &amp; &lt;z&gt;&#13;\nbold � �\n");
    expect(xml).not.toContain("CDATA");
    expect(xml).not.toContain("\x1b");
  });

  it("writes the retained tail alone, opened by the drop marker for a cut one, and nothing for a failure without output", () => {
    const xml = jUnitOf(
      suiteResult("s", [
        { ...failed("a.yaml", "exited with code 3"), output: { text: "tail\nexited with code 3\n", droppedBytes: 70 } },
        failed("b.yaml", "cancelled before it finished: stop", "ERR_INVOKE_CANCELLED"),
      ]),
    );
    expect(xml).toContain(">[… 70 earlier bytes dropped …]\ntail\nexited with code 3\n</failure>");
    expect(xml).toContain('type="ERR_INVOKE_CANCELLED"></failure>');
  });

  it("holds the suites of one run in one document with summed root counts, and a repeated report of one suite replaces it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-junit-"));
    try {
      const file = path.join(dir, "reports", "junit.xml");
      const ctx: any = { kernelInstanceId: "kernel-1" };
      const first = await createJUnit({ file }, ctx);
      const second = await createJUnit({ file }, ctx);
      await first.invoke(suiteResult("one", [failed("a/x.yaml")]));
      await second.invoke(suiteResult("two", [{ name: "b/y.yaml" }, { name: "b/z.yaml" }]));
      const xml = fs.readFileSync(file, "utf8");
      expect(xml).toContain('<testsuites name="one, two" tests="3" failures="1"');
      expect(xml).toContain('<testsuite name="one:a"');
      expect(xml).toContain('<testsuite name="two:b"');
      expect(fs.readdirSync(path.dirname(file))).toEqual(["junit.xml"]);

      // Another kernel is another run: nothing of the first is kept.
      const later = await createJUnit({ file }, { kernelInstanceId: "kernel-2" } as any);
      await later.invoke(suiteResult("three", [{ name: "c/w.yaml" }]));
      const replaced = fs.readFileSync(file, "utf8");
      expect(replaced).toContain('<testsuites name="three" tests="1" failures="0"');
      expect(replaced).not.toContain("one:a");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps two suites of one name in different modules apart in one document", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-junit-"));
    try {
      const file = path.join(dir, "junit.xml");
      const ctx: any = { kernelInstanceId: "kernel-same-name" };
      const reporter = await createJUnit({ file }, ctx);
      const inModule = (module: string) => {
        const result = suiteResult("tests", [{ name: "cases/a.yaml" }]);
        result.tests[0]!.file = `/work/${module}/cases/a.yaml`;
        return result;
      };
      await reporter.invoke(inModule("orders"));
      await reporter.invoke(inModule("billing"));
      const xml = fs.readFileSync(file, "utf8");
      expect(xml).toContain('<testsuites name="tests" tests="2"');
      expect(xml.match(/<testsuite name="tests:cases"/g)).toHaveLength(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("forgets the runs of its file when its effect is undone", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-junit-"));
    try {
      const file = path.join(dir, "junit.xml");
      let undo: (() => Promise<void>) | undefined;
      const ctx: any = {
        kernelInstanceId: "kernel-evicted",
        effect: (_reason: string, body: () => Promise<{ inverse: () => Promise<void> }>) => ({
          body,
        }),
      };
      const reporter: any = await createJUnit({ file }, ctx);
      await reporter.invoke(suiteResult("one", [{ name: "a/x.yaml" }]));
      undo = (await reporter.init().body()).inverse;
      await undo!();
      // The same kernel id starting over holds nothing of the earlier generation.
      const next: any = await createJUnit({ file }, ctx);
      await next.invoke(suiteResult("two", [{ name: "b/y.yaml" }]));
      const xml = fs.readFileSync(file, "utf8");
      expect(xml).toContain('<testsuites name="two" tests="1"');
      expect(xml).not.toContain("one:a");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes nothing for a null file", async () => {
    const reporter = await createJUnit({ file: null }, { kernelInstanceId: "kernel-null" } as any);
    await expect(reporter.invoke(suiteResult("s", []))).resolves.toBeUndefined();
  });
});

describe("GitHub annotation text", () => {
  it("escapes properties and messages as workflow commands require", () => {
    expect(escapeCommandProperty("a%b\r\nc:d,e")).toBe("a%25b%0D%0Ac%3Ad%2Ce");
    expect(escapeCommandMessage("a%b\r\nc:d,e")).toBe("a%25b%0D%0Ac:d,e");
  });

  it("cuts a long message on a line boundary within the byte bound and ends with the truncation line", () => {
    const line = "x".repeat(99);
    const text = Array.from({ length: 100 }, () => line).join("\n");
    const cut = truncateMessage(text, ANNOTATION_MESSAGE_MAX_BYTES);
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(ANNOTATION_MESSAGE_MAX_BYTES);
    expect(cut.endsWith(`\n${ANNOTATION_TRUNCATED}`)).toBe(true);
    expect(cut.split("\n").slice(0, -1).every((l) => l === line)).toBe(true);
    expect(truncateMessage("short", ANNOTATION_MESSAGE_MAX_BYTES)).toBe("short");
  });

  // Absolute on the running platform, so file URLs convert on Windows too.
  const abs = (p: string) => path.resolve(p);
  const fileUrl = (p: string) => pathToFileURL(abs(p)).href;
  const workspace = new Workspace(abs("/work/acme"));
  const test = (failure: RuntimeFailure, file = abs("/work/acme/orders/tests/refund.yaml")): ReportedTest => ({
    name: "orders/tests/refund.yaml",
    file,
    status: "failed",
    durationMs: 1,
    failure,
    cause: runtimeFailureCause(failure),
  });

  it("ignores a located source that is not a file URL and points at the test manifest", () => {
    const line = annotationFor(
      test({ message: "remote", location: { source: "https://example.com/x.yaml", line: 3, column: 1 } }),
      workspace,
    );
    expect(line).toContain("::error file=orders/tests/refund.yaml,title=orders/tests/refund.yaml::");
    expect(line).not.toContain("line=");
  });

  it("points at the first located entry depth-first, with workspace-relative sources in the message", () => {
    const line = annotationFor(
      test({
        message: "cannot be loaded",
        diagnostics: [
          { code: "A", message: "no place" },
          {
            code: "B",
            message: "wrapper",
            diagnostics: [{ code: "C", message: "deep", location: { source: fileUrl("/work/acme/lib/x.yaml"), line: 41, column: 9 } }],
          },
        ],
      }),
      workspace,
    );
    expect(line).toBe(
      "::error file=lib/x.yaml,line=41,col=9,title=orders/tests/refund.yaml::cannot be loaded%0A  [A] no place%0A  [B] wrapper%0A    lib/x.yaml:41:9  [C] deep",
    );
  });

  it("falls back to the test manifest with no line when the failure has no place or lies outside the workspace, and to no file when the manifest is outside too", () => {
    const outside = { message: "m", location: { source: fileUrl("/elsewhere/x.yaml"), line: 3, column: 1 } };
    expect(annotationFor(test({ message: "m" }), workspace)).toMatch(/^::error file=orders\/tests\/refund\.yaml,title=/);
    expect(annotationFor(test(outside), workspace)).toMatch(/^::error file=orders\/tests\/refund\.yaml,title=/);
    expect(annotationFor(test(outside), workspace)).toContain(`${abs("/elsewhere/x.yaml")}:3:1`);
    expect(annotationFor(test(outside, abs("/tmp/other.yaml")), workspace)).toMatch(/^::error title=/);
  });
});

describe("GitHub step summary", () => {
  const run = (tests: Partial<ReportedTest>[], extra: Partial<ReportedRun> = {}): ReportedRun => ({
    suite: "tests",
    startedMs: 0,
    durationMs: 0,
    tests: tests.map((t, i) => ({ name: `t${i}.yaml`, file: `/w/t${i}.yaml`, status: "passed", durationMs: 95, ...t }) as ReportedTest),
    ...extra,
  });
  const links = { fileUrl: (rel: string) => `https://github.com/acme/shop/blob/4f1c2e9/${rel}` };

  it("writes a heading for a green run and a linked table, sorted as given, for a failing one", () => {
    expect(summaryBlock(run([{}, { status: "passed" }]), () => undefined, links)).toBe("### Test.Suite tests: 0 failed, 2 passed, 2 total\n\n");
    const block = summaryBlock(
      run([{ status: "failed", cause: "[E] bad", durationMs: 1204 }, {}], { cancelled: { reason: "interrupted", notStarted: 3 } }),
      (t) => t.name,
      links,
    );
    expect(block).toBe(
      "### Test.Suite tests: 1 failed, 1 passed, 2 total; cancelled: interrupted, 3 not started\n\n" +
        "| Test | Cause | Time |\n| --- | --- | --- |\n" +
        "| [t0.yaml](https://github.com/acme/shop/blob/4f1c2e9/t0.yaml) | [E] bad | 1.204s |\n",
    );
  });

  it("escapes a cause and cuts it at 300 characters ending with an ellipsis", () => {
    expect(summaryCause("a | `b` <c>")).toBe("a \\| \\`b\\` &lt;c>");
    expect(summaryCause("C:\\x\\|y")).toBe("C:\\\\x\\\\\\|y");
    const cut = summaryCause("y".repeat(400));
    expect([...cut]).toHaveLength(300);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("holds the block to 64 KiB and ends a longer table with one row counting the rest", () => {
    const many = Array.from({ length: 1000 }, () => ({ status: "failed" as const, cause: "c".repeat(300) }));
    const block = summaryBlock(run(many), () => undefined, undefined);
    expect(Buffer.byteLength(block)).toBeLessThanOrEqual(SUMMARY_BLOCK_MAX_BYTES);
    const rows = block.trimEnd().split("\n");
    const shown = rows.length - 5;
    expect(rows.at(-1)).toBe(`| … ${1000 - shown} more failed tests — see the JUnit report or the job log |  |  |`);
    expect(shown).toBeGreaterThan(100);
  });
});

describe("GitHub Actions reporter", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-github-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function reporter(env: Record<string, string | undefined>) {
    const out: string[] = [];
    const ctx: any = { env, stdout: { write: (t: string) => out.push(t) } };
    return { out, make: () => createGitHub({}, ctx) };
  }
  const jobEnv = (summary = "summary.md", extra: Record<string, string | undefined> = {}) => ({
    GITHUB_ACTIONS: "true",
    GITHUB_WORKSPACE: "/work/acme",
    GITHUB_STEP_SUMMARY: path.join(dir, summary),
    RUNNER_TEMP: path.join(dir, "runner"),
    ...extra,
  });
  const failures = (n: number, prefix = "t") => Array.from({ length: n }, (_, i) => failed(`${prefix}${String(i).padStart(2, "0")}.yaml`));
  const annotations = (out: string[]) => out.join("").split("\n").filter((l) => l.startsWith("::error"));

  it("writes neither annotations nor a summary unless GITHUB_ACTIONS is set", async () => {
    const { out, make } = reporter({ ...jobEnv(), GITHUB_ACTIONS: undefined });
    await (await make()).invoke(suiteResult("s", failures(2)));
    expect(out).toEqual([]);
    expect(fs.existsSync(path.join(dir, "summary.md"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "runner"))).toBe(false);
  });

  it("emits one annotation per failed test, sorted by name, and appends a block per suite", async () => {
    const { out, make } = reporter(jobEnv());
    const r = await make();
    await r.invoke(suiteResult("one", [failed("b.yaml"), { name: "a.yaml" }, failed("a2.yaml")]));
    await r.invoke(suiteResult("two", [{ name: "c.yaml" }]));
    expect(annotations(out).map((l) => l.match(/title=([^:]+)/)![1])).toEqual(["a2.yaml", "b.yaml"]);
    const summary = fs.readFileSync(path.join(dir, "summary.md"), "utf8");
    expect(summary).toContain("### Test.Suite one: 2 failed, 1 passed, 3 total");
    expect(summary).toContain("### Test.Suite two: 0 failed, 1 passed, 1 total");
    expect(summary.indexOf("| a2.yaml")).toBeLessThan(summary.indexOf("| b.yaml"));
  });

  it("shares ten annotations per step across suites: nine failures then the overflow", async () => {
    const { out, make } = reporter(jobEnv());
    const r = await make();
    await r.invoke(suiteResult("one", failures(6, "a")));
    await r.invoke(suiteResult("two", failures(6, "b")));
    const lines = annotations(out);
    expect(lines).toHaveLength(10);
    expect(lines.slice(0, 9).every((l) => l.includes("title="))).toBe(true);
    expect(lines[9]).toBe(`::error::${ANNOTATION_OVERFLOW}`);
  });

  it("shares the budget between processes of one step, and gives another step a fresh one", async () => {
    const first = reporter(jobEnv());
    await (await first.make()).invoke(suiteResult("one", failures(7, "a")));
    const second = reporter(jobEnv());
    await (await second.make()).invoke(suiteResult("two", failures(7, "b")));
    expect(annotations(first.out)).toHaveLength(7);
    expect(annotations(second.out)).toHaveLength(3);
    expect(annotations(first.out).concat(annotations(second.out)).filter((l) => l.includes(ANNOTATION_OVERFLOW))).toHaveLength(1);

    const other = reporter(jobEnv("other-step.md"));
    await (await other.make()).invoke(suiteResult("three", failures(2, "c")));
    expect(annotations(other.out)).toHaveLength(2);
  });

  it("fails naming RUNNER_TEMP when it is unset or cannot be written", async () => {
    const unset = reporter(jobEnv("summary.md", { RUNNER_TEMP: undefined }));
    await expect((await unset.make()).invoke(suiteResult("s", failures(1)))).rejects.toThrow(/RUNNER_TEMP is not set/);
    fs.writeFileSync(path.join(dir, "file"), "");
    const unwritable = reporter(jobEnv("summary.md", { RUNNER_TEMP: path.join(dir, "file") }));
    await expect((await unwritable.make()).invoke(suiteResult("s", failures(1)))).rejects.toThrow(/RUNNER_TEMP \(/);
  });

  it("links a failed test at the commit when the server, repository and commit are known", async () => {
    const { make } = reporter(
      jobEnv("linked.md", {
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "acme/shop",
        GITHUB_SHA: "4f1c2e9",
      }),
    );
    await (await make()).invoke(suiteResult("s", [failed("orders/refund.yaml", "boom", "ERR_X")]));
    expect(fs.readFileSync(path.join(dir, "linked.md"), "utf8")).toContain(
      "| [orders/refund.yaml](https://github.com/acme/shop/blob/4f1c2e9/orders/refund.yaml) | [ERR_X] boom | 0.100s |",
    );
  });
});

describe("one cause everywhere", () => {
  it("is byte-equal in the recap FAIL line, the JUnit message, the GitHub summary cell and what a reporter receives", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-cause-"));
    try {
      fs.mkdirSync(path.join(dir, "cases"));
      fs.writeFileSync(path.join(dir, "cases", "a.yaml"), "");
      fs.writeFileSync(path.join(dir, "cases", "b.yaml"), "");
      const failure: RuntimeFailure = {
        code: "ERR_ASSERTION_FAILED",
        message: 'Assert.Equals "check": expected 2, got 1',
        location: { source: pathToFileURL(path.join(dir, "cases", "a.yaml")).href, line: 6, column: 36 },
      };
      const received: any[] = [];
      const stdout: string[] = [];
      const done = Promise.resolve(0);
      const ctx: any = {
        stdout: { write: (t: string) => stdout.push(t) },
        stderr: { write: () => undefined },
        env: {},
        now: () => celTimestampFromMillis(Date.now()),
        resolveModuleFile: async () => pathToFileURL(dir + path.sep).href,
        ensureKindRef: (entry: unknown) => entry,
        requestExit: () => undefined,
        invoke: async (_k: string, _n: string, input: unknown) => void received.push(input),
        runtime: {
          run: async (file: string) => {
            const bad = path.basename(file) === "a.yaml";
            const none = (async function* () {})();
            return {
              stdout: none,
              stderr: (async function* () {})(),
              exitCode: bad ? Promise.resolve(1) : done,
              failure: Promise.resolve(bad ? failure : undefined),
              cancel: async () => undefined,
            };
          },
        },
      };
      const suite = await createSuite({ metadata: { name: "tests" }, include: ["cases/*.yaml"], exclude: [], reporters: [{ kind: "A.R", name: "r" }] } as any, ctx);
      await suite.run();

      const recapLine = stdout.join("").split("\n").find((l) => l.startsWith("FAIL cases/a.yaml"))!;
      const cause = recapLine.slice(recapLine.indexOf(") ") + 2);
      const [result] = received;
      expect(result.tests[0].cause).toBe(cause);

      const message = jUnitOf(result).match(/<failure message="([^"]*)"/)![1]!.replace(/&quot;/g, '"');
      expect(message).toBe(cause);

      const summaryFile = path.join(dir, "summary.md");
      const github = await createGitHub({}, {
        env: { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summaryFile, RUNNER_TEMP: path.join(dir, "tmp") },
        stdout: { write: () => undefined },
      } as any);
      await github.invoke(result);
      const cell = fs.readFileSync(summaryFile, "utf8").split("\n").find((l) => l.startsWith("| cases/a.yaml"))!.split(" | ")[1]!;
      expect(cell).toBe(cause);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
