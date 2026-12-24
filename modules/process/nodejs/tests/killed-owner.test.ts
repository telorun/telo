import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * The module's manifest test kills an owner too, with programs only POSIX can execute. This
 * one starts the program from the controller's own code, so it runs on Windows as well, where
 * the tree is contained by other means.
 */
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const exists = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it("leaves nothing of a program's tree behind when the process owning it is killed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "telo-process-owner-"));
  try {
    const outfile = join(directory, "owner.mjs");
    await build({ entryPoints: [at("./__fixtures__/owner.ts")], outfile, bundle: true, platform: "node", format: "esm", target: "node20", conditions: ["source"], logLevel: "error" });
    const owner = spawn(process.execPath, [outfile, at(`../../guards/${process.platform === "win32" ? "windows.ps1" : "posix.sh"}`), at("./__fixtures__/tree.mjs")], { stdio: ["ignore", "pipe", "inherit"] });
    const [line] = (await once(createInterface({ input: owner.stdout! }), "line")) as [string];
    const pids = JSON.parse(line) as number[];
    expect(pids.map(exists)).toEqual([true, true, true]);
    owner.kill("SIGKILL");
    await expect.poll(() => pids.filter(exists), { timeout: 60_000, interval: 50 }).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
