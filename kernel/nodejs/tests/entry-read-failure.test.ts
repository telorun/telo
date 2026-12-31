import { ManifestSourceFailure } from "@telorun/analyzer";
import { RuntimeError, type RuntimeIsolation } from "@telorun/sdk";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";
import { HttpTransport } from "../src/transports/http-transport.js";
import { CHILD_COMMAND } from "./runtime-child-command.js";

/** What a load is refused with when its entry module cannot be read. The local
 *  rows are the Rust kernel's too (`kernel/rust/tests/entry_read_failure.rs`). */
const APP = "kind: Telo.Application\nmetadata: { name: App }\n";

let root: string;
const undo: (() => Promise<unknown>)[] = [];
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-entry-read-")));
  undo.push(() => fs.rm(root, { recursive: true, force: true }));
});
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

const url = (...parts: string[]) => pathToFileURL(path.join(root, ...parts)).href;

function kernelOver(...sources: ConstructorParameters<typeof Kernel>[0]["sources"]): Kernel {
  const kernel = new Kernel({ sources, env: {} });
  undo.push(() => kernel.teardown());
  return kernel;
}

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => expect.unreachable("the entry was read"),
    (error: unknown) => error,
  );

describe("an entry that cannot be read", () => {
  it.each([
    { what: "does not exist", content: undefined, entry: "absent.yaml", reason: (at: string) => `nothing exists at ${at}.` },
    { what: "is a directory without telo.yaml", content: undefined, entry: ".", reason: () => `${url()} is not a module: it holds no telo.yaml.` },
    {
      what: "is not UTF-8",
      content: Buffer.from("# caf\xe9\n", "latin1"),
      entry: "telo.yaml",
      reason: (at: string) =>
        `${at} exists but cannot be read: the byte 0xE9 at line 1, column 6 is not UTF-8, and a manifest is UTF-8 text; save the file as UTF-8, or name the manifest if this is another file.`,
    },
    {
      what: "holds a control character",
      content: Buffer.from("# \u0007\n"),
      entry: "telo.yaml",
      reason: (at: string) =>
        `${at} exists but cannot be read: it holds the control character U+0007 at line 1, column 3, which no manifest may hold; write it as an escape in a double-quoted value, or name the manifest if this is another file.`,
    },
  ])("is refused in the source failure's words when it $what", async ({ content, entry, reason }) => {
    if (content) await fs.writeFile(path.join(root, entry), content);
    const failure = await failureOf(kernelOver(new LocalFileSource()).load(path.join(root, entry), { analyzeOnly: true }));
    const message = reason(url(entry));
    expect(failure).toBeInstanceOf(RuntimeError);
    expect(failure).toMatchObject({ code: "ERR_MANIFEST_READ_FAILED", message });
    const { cause } = failure as Error;
    expect(cause).toBeInstanceOf(ManifestSourceFailure);
    expect(cause).toMatchObject({ message });
    expect(cause).not.toHaveProperty("code");
  });

  it("is refused the same when its pin does not match", async () => {
    const server = http.createServer((_, response) => response.end(APP));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    undo.push(() => new Promise((resolve) => server.close(resolve)));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/telo.yaml`;
    const pin = `sha256-${"A".repeat(43)}`;
    const failure = await failureOf(kernelOver(new HttpTransport().source).load(`${at}#${pin}`));
    expect(failure).toMatchObject({
      code: "ERR_MANIFEST_READ_FAILED",
      message: expect.stringMatching(/^Integrity check failed for /),
      cause: { message: (failure as Error).message },
    });
  });

  it("is refused the same for a partial its source fails to read outside the source failures", async () => {
    const memory = new MemorySource();
    memory.set("app", `${APP}include: [./part.yaml]\n`);
    expect(await failureOf(kernelOver(memory).load("memory://app"))).toMatchObject({
      code: "ERR_MANIFEST_READ_FAILED",
      message: "MemorySource: no entry for 'memory://app/part.yaml'. Tried keys 'app/part.yaml' and 'app/part.yaml/telo.yaml'.",
    });
  });

  it("reads what its `include:` names once for the analysis and once for the compiled read", async () => {
    await fs.mkdir(path.join(root, "parts"));
    await fs.writeFile(path.join(root, "telo.yaml"), `${APP}include: ["parts/*.yaml"]\n`);
    await fs.writeFile(path.join(root, "parts", "a.yaml"), "kind: Telo.Value\nmetadata: { name: one }\nvalue: 1\n");
    const globs: string[] = [];
    class Counted extends LocalFileSource {
      override async expandGlob(base: string, patterns: string[]): Promise<string[]> {
        globs.push(...patterns);
        return super.expandGlob(base, patterns);
      }
    }
    await kernelOver(new Counted()).load(url("telo.yaml"), { cacheDir: null, analyzeOnly: true });
    expect(globs).toEqual(["parts/*.yaml", "parts/*.yaml"]);
  });

  it("refuses a reconcile once it was deleted", async () => {
    const entry = path.join(root, "telo.yaml");
    await fs.writeFile(entry, APP);
    const kernel = kernelOver(new LocalFileSource());
    await kernel.load(entry);
    await kernel.boot();
    await fs.rm(entry);
    expect(await failureOf(kernel.reconcile())).toMatchObject({
      code: "ERR_MANIFEST_READ_FAILED",
      message: `nothing exists at ${url("telo.yaml")}.`,
      cause: { sourceFailure: "not-found" },
    });
  });

  it.each<RuntimeIsolation>(["none", "process"])("is a child's failure.code under isolation: %s", async (isolation) => {
    const parent = new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {} });
    const run = await new KernelRuntimeSeam(parent).run(path.join(root, "absent.yaml"), { isolation });
    expect(await run.failure).toEqual({ code: "ERR_MANIFEST_READ_FAILED", message: `nothing exists at ${url("absent.yaml")}.` });
    expect(await run.exitCode).toBe(1);
  });
});

/** Permissions stop no reader that is root, and Windows has none of these. */
const permissionsHold = process.platform !== "win32" && process.getuid?.() !== 0;

it.runIf(permissionsHold)("refuses a missing file whose directory cannot be listed as the missing file it is", async () => {
  await fs.writeFile(
    path.join(root, "telo.yaml"),
    `${APP}---\nkind: Telo.Value\nmetadata: { name: text }\nvalue: !include-text ./unlisted/absent.txt\n`,
  );
  await fs.mkdir(path.join(root, "unlisted"), { mode: 0o300 });
  const failure = await failureOf(kernelOver(new LocalFileSource()).load(path.join(root, "telo.yaml")));
  expect(failure).toMatchObject({
    code: "ERR_MANIFEST_VALIDATION_FAILED",
    diagnostics: [{ code: "INCLUDE_FILE_NOT_FOUND" }],
  });
  expect((failure as Error).message).toContain("The directory 'unlisted/' could not be listed: EACCES: permission denied");
});
