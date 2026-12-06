import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * An Invocable reports observed state once the kernel has dispatched it: it
 * starts before its first invocation and completes when an invocation returns.
 * A Mount is never dispatched, so it declares no `status:` and reports nothing.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(here, "__fixtures__/invocable-observed-state");

async function booted(file: string): Promise<Kernel> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(path.join(FIXTURE, file));
  await kernel.boot();
  return kernel;
}

/** The message of the failure `run` rejects with, or of what it caused. */
async function failureOf(run: Promise<unknown>): Promise<string> {
  const err = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  const messages: string[] = [];
  for (let at: any = err; at; at = at.cause) messages.push(`${at.code ?? ""} ${at.message ?? ""}`);
  return messages.join("\n");
}

describe("an Invocable's observed state", () => {
  it("is readable once an invocation has reported it", async () => {
    const kernel = await booted("telo.yaml");
    try {
      await kernel.invoke("Self.Tally.tally", {});
      expect(Number(await kernel.invoke("Telo.Value.readTally", {}))).toBe(1);
    } finally {
      await kernel.teardown();
    }
  });

  it("is unavailable before anything has invoked it, saying nothing has dispatched it", async () => {
    const kernel = await booted("telo.yaml");
    try {
      expect(await failureOf(kernel.invoke("Telo.Value.readUntouched", {}))).toContain(
        "'untouched' reports 'runs' only once it has been started or invoked, and nothing has dispatched it yet.",
      );
    } finally {
      await kernel.teardown();
    }
  });

  it("is a producer defect once an invocation returned without reporting it", async () => {
    const kernel = await booted("telo.yaml");
    try {
      await Promise.all([kernel.invoke("Self.Silent.silent", {}), kernel.invoke("Self.Silent.silent", {})]);
      expect(await failureOf(kernel.invoke("Telo.Value.readSilent", {}))).toContain(
        "'silent' returned from a run or an invocation without ever reporting its observed state",
      );
    } finally {
      await kernel.teardown();
    }
  });

  it("publishes its start once, whatever number of first invocations run together", async () => {
    const kernel = await booted("telo.yaml");
    try {
      await Promise.all([kernel.invoke("Self.Silent.silent", {}), kernel.invoke("Self.Silent.silent", {})]);
      // The capture after init(), one on start, then one after each invocation.
      expect(Number(await kernel.invoke("Telo.Value.silentSnapshots", {}))).toBe(4);
    } finally {
      await kernel.teardown();
    }
  });
});

describe("a Mount's observed state", () => {
  it("is refused as undeclared, since a Mount declares no status:", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    try {
      const failure = await failureOf(
        kernel.load(path.join(FIXTURE, "mount.yaml")).then(() => kernel.boot()),
      );
      expect(failure).toContain("ERR_OBSERVED_STATE_UNDECLARED");
    } finally {
      await kernel.teardown();
    }
  });
});
