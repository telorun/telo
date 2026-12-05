import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { LocalManifestCacheSource } from "../src/manifest-sources/local-manifest-cache-source.js";

/**
 * `kernel.load(entry, { analyzeOnly: true })` is the build-time warm pass
 * (`telo install`) bakes into a prebuilt image: it persists the analysis
 * stamp and the compiled `validators` cache on a writable filesystem so the
 * runtime `load()` — on a read-only session rootfs — hits both caches and
 * never attempts a write. These tests pin that contract: warm once, freeze the
 * cache read-only, then a fresh runtime load must boot without a single
 * `[telo:kernel] … write failed` line on stderr.
 */

let workdir: string;

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-warm-"));
});

afterEach(async () => {
  // The test chmods the cache tree read-only; restore write perms top-down
  // (a read-only parent blocks rmdir of its children) before removing.
  for (const p of [
    workdir,
    path.join(workdir, ".telo"),
    path.join(workdir, ".telo/cache/manifests"),
    path.join(workdir, ".telo/cache/analysis"),
    path.join(workdir, ".telo/cache/validators"),
  ]) {
    await fs.chmod(p, 0o755).catch(() => {});
  }
  await fs.rm(workdir, { recursive: true, force: true });
});

function makeKernel(stderr?: { write: (s: string) => boolean }): Kernel {
  return new Kernel({
    sources: [new LocalFileSource(), new LocalManifestCacheSource(workdir)],
    ...(stderr ? { stderr: stderr as NodeJS.WritableStream } : {}),
  });
}

async function freezeReadOnly(): Promise<void> {
  for (const p of [
    path.join(workdir, ".telo/cache/validators"),
    path.join(workdir, ".telo/cache/analysis"),
    path.join(workdir, ".telo/cache/manifests"),
    path.join(workdir, ".telo"),
    workdir,
  ]) {
    try {
      await fs.chmod(p, 0o555);
    } catch {
      // not present — fine
    }
  }
}

describe("kernel.load analyzeOnly warm pass", () => {
  it("bakes the analysis stamp; runtime boot on a read-only fs writes nothing", async () => {
    const entry = path.join(workdir, "app.telo.yaml");
    await fs.writeFile(
      entry,
      `kind: Telo.Application\nmetadata:\n  name: WarmTest\n  version: 1.0.0\n`,
    );

    await makeKernel().load(entry, { analyzeOnly: true });

    const stamps = await fs.readdir(path.join(workdir, ".telo/cache/analysis"));
    expect(stamps).toHaveLength(1);

    await freezeReadOnly();

    let stderr = "";
    await makeKernel({ write: (s) => ((stderr += s), true) }).load(entry);
    expect(stderr).toBe("");
  });

  it("bakes application-env validators so resolveApplicationEnv hits the cache read-only", async () => {
    const entry = path.join(workdir, "app.telo.yaml");
    // variables + ports → resolveApplicationEnv compiles residual validators on
    // every boot, regardless of the stamp. The warm must pre-compile them.
    await fs.writeFile(
      entry,
      [
        "kind: Telo.Application",
        "metadata:",
        "  name: WarmEnvTest",
        "  version: 1.0.0",
        "variables:",
        "  retries:",
        "    env: RETRIES",
        "    type: integer",
        "    default: 3",
        "ports:",
        "  http:",
        "    env: HTTP_PORT",
        "    protocol: http",
        "    default: 8080",
        "",
      ].join("\n"),
    );

    await makeKernel().load(entry, { analyzeOnly: true });

    const validators = path.join(workdir, ".telo/cache/validators");
    const baked = await fs.readdir(validators);
    expect(baked.length).toBeGreaterThan(0);

    await freezeReadOnly();

    let stderr = "";
    await makeKernel({ write: (s) => ((stderr += s), true) }).load(entry);
    expect(stderr).toBe("");
  });

  it("emits the expressions of the entry and its libraries, which the runtime boot then serves", async () => {
    const entry = path.join(workdir, "app.telo.yaml");
    await fs.mkdir(path.join(workdir, "lib"));
    await fs.writeFile(
      path.join(workdir, "lib/telo.yaml"),
      [
        "kind: Telo.Library",
        "metadata: { name: Lib, version: 1.0.0 }",
        "exports: { resources: [double] }",
        "---",
        "kind: Telo.Function",
        "metadata: { name: double }",
        "params: [{ name: x, schema: { type: integer } }]",
        "returns: { schema: { type: integer } }",
        'body: !cel "x * 2"',
        "",
      ].join("\n"),
    );
    await fs.writeFile(
      entry,
      [
        "kind: Telo.Application",
        "metadata: { name: WarmCelTest, version: 1.0.0 }",
        "imports: { Lib: ./lib }",
        "---",
        "kind: Telo.Value",
        "metadata: { name: four }",
        'value: !cel "Lib.double(2)"',
        "",
      ].join("\n"),
    );

    await makeKernel().load(entry, { analyzeOnly: true });
    const cel = path.join(workdir, ".telo/cache/cel");
    const emitted = (await fs.readdir(cel)).sort();
    expect(emitted).toHaveLength(2);

    const kernel = makeKernel();
    await kernel.load(entry);
    await kernel.start();
    expect((await fs.readdir(cel)).sort()).toEqual(emitted);
  });

  // Root may write anywhere, whatever the mode says.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "reads a cache root that cannot be written without attempting to add to it",
    async () => {
      const entry = path.join(workdir, "app.telo.yaml");
      await fs.writeFile(
        entry,
        'kind: Telo.Application\nmetadata: { name: ReadOnlyTest, version: 1.0.0 }\n---\nkind: Telo.Value\nmetadata: { name: v }\nvalue: !cel "1 + 1"\n',
      );
      const cache = path.join(workdir, ".telo/cache");
      await fs.mkdir(cache, { recursive: true });
      await fs.chmod(cache, 0o555);
      try {
        let stderr = "";
        const kernel = makeKernel({ write: (s) => ((stderr += s), true) });
        await kernel.load(entry);
        expect(kernel.writesCache).toBe(false);
        expect(stderr).toContain("The cache is read-only");
        expect(stderr).not.toContain("WARN");
        expect(await fs.readdir(cache)).toEqual([]);
      } finally {
        await fs.chmod(cache, 0o755);
      }
    },
  );
});
