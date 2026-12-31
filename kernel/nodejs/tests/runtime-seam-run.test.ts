import { formatRuntimeFailure, RuntimeError, runtimeFailureCause, type RuntimeIsolation } from "@telorun/sdk";
import * as dgram from "node:dgram";
import { existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, relative } from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { classifyInitFailures, summarizeInitFailures } from "../src/init-failure-diagnostics.js";
import { Kernel } from "../src/kernel.js";
import { pidIn, until } from "./process-observation.js";
import { CHILD_COMMAND } from "./runtime-child-command.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { runtimeFailureOf } from "../src/child-runtime.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");

/** Every isolation a run is served in; each contract below holds in both. */
const ISOLATIONS: RuntimeIsolation[] = ["none", "process"];

/** Run `source` to its exit, answering its stderr text and the failure it ended with. */
async function exited(isolation: RuntimeIsolation, source: string, memory?: MemorySource) {
  const sources = memory ? [memory] : [new LocalFileSource()];
  const run = await new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources, env: {} })).run(source, { isolation });
  let stderr = "";
  for await (const chunk of run.stderr) stderr += chunk;
  return { exitCode: await run.exitCode, failure: await run.failure, stderr };
}

async function refusedStderr(isolation: RuntimeIsolation, memory: MemorySource): Promise<string[]> {
  const seam = new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources: [memory], env: {} }));
  const run = await seam.run("memory://app", { isolation });
  let text = "";
  for await (const chunk of run.stderr) text += chunk;
  expect(await run.exitCode).not.toBe(0);
  return text.split("\n");
}

describe.each(ISOLATIONS)("RuntimeSeam.run under isolation: %s", (isolation) => {
  describe("— the cache", () => {
    it("is added to by a child exactly when its parent adds to it", async () => {
      const root = mkdtempSync(join(tmpdir(), "telo-seam-cache-"));
      try {
        const memory = new MemorySource();
        memory.set("parent", "kind: Telo.Application\nmetadata: { name: Parent }\n");
        memory.set("child", 'kind: Telo.Application\nmetadata: { name: Child }\n---\nkind: Telo.Value\nmetadata: { name: v }\nvalue: !cel "1 + 1"\n');
        for (const writeCache of [false, true]) {
          const parent = new Kernel({ childCommand: CHILD_COMMAND, sources: [memory], env: {} });
          await parent.load("memory://parent", { cacheDir: join(root, String(writeCache)), writeCache });
          const run = await new KernelRuntimeSeam(parent).run("memory://child", { isolation });
          expect(await run.exitCode).toBe(0);
          expect(existsSync(join(root, String(writeCache), "cel"))).toBe(writeCache);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  describe("— what a refused child writes to stderr", () => {
    it("writes the headline, then each analysis diagnostic as [<CODE>] <message>", async () => {
      const memory = new MemorySource();
      memory.set(
        "app",
        `kind: Telo.Application
metadata:
  name: RefusedApp
  version: 1.0.0
---
kind: Telo.Definition
metadata:
  name: Thing
extends: Telo.Invokable
`,
      );

      expect(await refusedStderr(isolation, memory)).toEqual([
        "Manifest validation failed",
        "  [EXTENDS_UNKNOWN_TARGET] Telo.Definition/Thing: 'extends' target 'Telo.Invokable' is not a registered definition. Extend one of: Telo.Callable, Telo.Component, Telo.Mount, Telo.Operation, Telo.Provider, Telo.Service, Telo.Sink, Telo.Task, Telo.Type.",
        "",
      ]);
    });

    it("writes an import's nested root cause one level further in", async () => {
      const memory = new MemorySource();
      memory.set(
        "lib",
        `kind: Telo.Library
metadata:
  name: Lib
  version: 1.0.0
exports:
  resources: [thing]
---
kind: Telo.Definition
metadata:
  name: Thing
extends: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./missing.mjs#Thing
---
kind: Self.Thing
metadata:
  name: thing
`,
      );
      memory.set(
        "app",
        `kind: Telo.Application
metadata:
  name: ImportingApp
  version: 1.0.0
imports:
  Lib: memory://lib
`,
      );

      const lines = await refusedStderr(isolation, memory);

      expect(lines[0]).toBe("1 resource failed to initialize:");
      const carried = lines.indexOf("  [ERR_RESOURCE_INITIALIZATION_FAILED] 1 resource failed to initialize");
      expect(carried).toBeGreaterThan(0);
      expect(lines[carried + 1]).toMatch(
        /^ {4}\[ERR_CONTROLLER_NOT_FOUND\] RuntimeError: kind 'Lib\.Thing': No controller resolved/,
      );
    });
  });

  describe("— the failure a child exits with", () => {
    it("ends its stderr, a failed assertion located on the line written", async () => {
      const fixture = join(fixtures, "failure-location", "boot-target.yaml");
      const { failure, stderr } = await exited(isolation, fixture);

      expect(failure).toEqual({
        code: "ERR_ASSERTION_FAILED",
        message: expect.any(String),
        location: { source: expect.stringMatching(/^file:.*\/boot-target\.yaml$/), line: 9, column: 36 },
      });
      // What the run wrote before it failed comes first; the failure's rendering ends it.
      const rendered = formatRuntimeFailure(failure!, (source) => relative(process.cwd(), fileURLToPath(source)));
      expect(rendered.startsWith(`${relative(process.cwd(), fixture)}:9:36  `)).toBe(true);
      expect(stderr.endsWith(rendered)).toBe(true);
    });

    it("is what a refused child's stderr renders, each analysis error under diagnostics", async () => {
      const memory = new MemorySource();
      memory.set(
        "app",
        `kind: Telo.Application
metadata: { name: RefusedApp, version: 1.0.0 }
targets: [!ref main]
---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: call
    invoke: !ref missing
---
kind: Telo.Definition
metadata: { name: Thing }
extends: Telo.Invokable
`,
      );
      const { failure, stderr } = await exited(isolation, "memory://app", memory);

      expect(failure?.code).toBe("ERR_MANIFEST_VALIDATION_FAILED");
      expect(failure?.diagnostics?.map((d) => d.code)).toEqual(["UNRESOLVED_REFERENCE", "EXTENDS_UNKNOWN_TARGET"]);
      expect(runtimeFailureCause(failure!)).toMatch(/^\[UNRESOLVED_REFERENCE\] .* \(\+1 more\)$/);
      expect(stderr).toBe(formatRuntimeFailure(failure!, (source) => source));
    });

    it("is undefined for a child that ends with a bare non-zero exit request", async () => {
      const { exitCode, failure, stderr } = await exited(isolation, join(fixtures, "child-exit-request"));

      expect(exitCode).toBe(3);
      expect(failure).toBeUndefined();
      expect(stderr).toBe("");
    });
  });

  describe("— the child's input and output", () => {
    const start = (fixture: string) =>
      new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {} })).run(
        join(fixtures, "runtime-child", fixture),
        { isolation },
      );
    const drained = async (stream: AsyncIterable<string>) => {
      let text = "";
      for await (const chunk of stream) text += chunk;
      return text;
    };

    it("reach it as the UTF-8 of the text written, wherever the writes divide it", async () => {
      const run = await start("input-probe.yaml");
      await run.stdin.write("\ud83d");
      await run.stdin.write("\ude00\n");
      await run.stdin.end();
      expect(JSON.parse(await drained(run.stdout))).toEqual({ bytes: true, hex: "f09f98800a" });
      expect(await run.exitCode).toBe(0);
    });

    it("end with U+FFFD when the text ends inside a character", async () => {
      const run = await start("input-probe.yaml");
      await run.stdin.write("a\ud83d");
      await run.stdin.end();
      expect(JSON.parse(await drained(run.stdout))).toEqual({ bytes: true, hex: "61efbfbd" });
      expect(await run.exitCode).toBe(0);
    });

    it("come back whole when a write ends inside a character", async () => {
      const run = await start("split-output.yaml");
      expect(await drained(run.stdout)).toBe("€\ufffd");
      expect(await run.exitCode).toBe(0);
    });
  });

  describe("— the child's ports", () => {
    it("are every declared port once the child's load succeeds, before its targets are dispatched", async () => {
      const fixture = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "child-ports");
      const seam = new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {} }));
      const run = await seam.run(fixture, { isolation, inputs: { ports: { echo: 0 } } });
      try {
        const order: string[] = [];
        const ports = run.ports.then((value) => (order.push("ports"), value));
        await run.started.then(() => order.push("started"));
        const resolved = await ports;
        expect(order).toEqual(["ports", "started"]);
        // A map crosses the runtime link in the typed frame's key order, so it is compared as a set.
        expect(Object.keys(resolved ?? {}).sort()).toEqual(["admin", "echo"]);
        expect(resolved?.admin).toBeNull();
        const echo = resolved!.echo!;
        expect(echo).toMatchObject({ protocol: "acme-echo", transport: "udp", address: "127.0.0.1", suppliedBy: "kernel" });
        // The number announced is the one the child's server answers on.
        const client = dgram.createSocket("udp4");
        try {
          const answer = await new Promise<string>((resolve, reject) => {
            client.once("error", reject);
            client.once("message", (data) => resolve(String(data)));
            client.send("hi", echo.port, "127.0.0.1", (error) => error && reject(error));
          });
          expect(answer).toBe("hi");
        } finally {
          client.close();
        }
      } finally {
        await run.cancel();
      }
    });

    it("are undefined for a child refused at load", async () => {
      const memory = new MemorySource();
      memory.set("app", "kind: Telo.Application\nmetadata: { name: Refused }\nports: { http: { env: P, protocol: http, default: 70000 } }\n");
      const run = await new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources: [memory], env: {} })).run("memory://app", { isolation });
      expect(await run.ports).toBeUndefined();
      expect(await run.exitCode).not.toBe(0);
    });
  });
});

describe("RuntimeSeam.run — the failure a child exits with", () => {
  it("leaves a derived entry out, its nested entries in its place", () => {
    const diagnostics = classifyInitFailures([
      { resource: "db", message: "connect ECONNREFUSED", details: "host: db.internal", deps: [] },
      {
        resource: "store",
        message: "not initialized yet",
        code: "ERR_LOCAL_REF_PENDING",
        children: [{ message: "pool exhausted", code: "ERR_POOL_EXHAUSTED" }],
        deps: ["db"],
      },
    ]);
    const err = new RuntimeError(
      "ERR_RESOURCE_INITIALIZATION_FAILED",
      summarizeInitFailures(diagnostics),
      diagnostics,
    );

    const failure = runtimeFailureOf(err);
    expect(failure).toEqual({
      code: "ERR_RESOURCE_INITIALIZATION_FAILED",
      message: "2 resources failed to initialize (1 root cause, rest blocked)",
      diagnostics: [
        { message: "connect ECONNREFUSED", details: "host: db.internal" },
        { code: "ERR_POOL_EXHAUSTED", message: "pool exhausted" },
      ],
    });
    expect(formatRuntimeFailure(failure, (source) => source)).toBe(
      "2 resources failed to initialize (1 root cause, rest blocked)\n" +
        "  connect ECONNREFUSED\n" +
        "    host: db.internal\n" +
        "  [ERR_POOL_EXHAUSTED] pool exhausted\n",
    );
  });
});

describe("RuntimeSeam — choosing isolation", () => {
  const PID_HOLDER = join(fixtures, "runtime-child", "pid-holder.yaml");

  it("refuses an isolation it does not name with ERR_INVALID_VALUE", async () => {
    const seam = new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources: [new MemorySource()], env: {} }));
    const options = { isolation: "thread" } as unknown as { isolation: RuntimeIsolation };
    for (const call of [() => seam.run("memory://app", options), () => seam.check("memory://app", options)]) {
      await expect(call()).rejects.toMatchObject({ code: "ERR_INVALID_VALUE" });
    }
  });

  it("runs and checks in this process on a host that cannot start a process, and refuses isolation: process there", async () => {
    const memory = new MemorySource();
    memory.set("app", "kind: Telo.Application\nmetadata: { name: App }\n");
    const seam = new KernelRuntimeSeam(new Kernel({ sources: [memory], env: {} }));
    expect(await (await seam.run("memory://app")).exitCode).toBe(0);
    expect(await seam.check("memory://app")).toEqual({ diagnostics: [] });
    for (const call of [
      () => seam.run("memory://app", { isolation: "process" }),
      () => seam.check("memory://app", { isolation: "process" }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        code: "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        message: expect.stringMatching(/isolation: process.*KernelOptions\.childCommand.*isolation: none/s),
      });
    }
  });

  it.each([
    ["none", true],
    ["process", false],
  ] as const)("under isolation: %s runs the child in this process: %s", async (isolation, here) => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-seam-pid-"));
    const parent = new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {} });
    try {
      const pidFile = join(scratch, "child.pid");
      const run = await new KernelRuntimeSeam(parent).run(PID_HOLDER, { isolation, inputs: { variables: { pidFile } } });
      const pid = await until(pidIn(pidFile), 60_000, "the child's process id");
      expect(pid === process.pid).toBe(here);
      await run.cancel();
    } finally {
      await parent.teardown();
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 90_000);

  it("ends a child running in this process when the kernel that started it is torn down", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-seam-teardown-"));
    try {
      const memory = new MemorySource();
      memory.set("app", "kind: Telo.Application\nmetadata: { name: App }\n");
      const parent = new Kernel({ sources: [new LocalFileSource(), memory], env: {} });
      await parent.load("memory://app");
      const pidFile = join(scratch, "child.pid");
      const run = await new KernelRuntimeSeam(parent).run(PID_HOLDER, { inputs: { variables: { pidFile } } });
      await until(pidIn(pidFile), 60_000, "the child's process id");
      await parent.teardown();
      // The child's hold is released by its own teardown, so its run settles.
      await expect(run.exitCode).resolves.toEqual(expect.any(Number));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 90_000);
});
