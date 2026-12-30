import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { check } from "../src/commands/check.js";
import { Output, installOutput } from "../src/output.js";

let scratch: string;
let exitCode: typeof process.exitCode;
beforeEach(() => {
  exitCode = process.exitCode;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-check-text-"));
  fs.writeFileSync(path.join(scratch, "telo.yaml"), Buffer.from("kind: Telo.Application\n# caf\xe9\n", "latin1"));
});
afterEach(() => {
  process.exitCode = exitCode;
  fs.rmSync(scratch, { recursive: true, force: true });
});

async function run(format: "text" | "json"): Promise<{ stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const restore = installOutput(
    new Output({
      format,
      stdout: { isTTY: false, write: (c: string) => ((stdout += c), true) },
      stderr: { isTTY: false, write: (c: string) => ((stderr += c), true) },
      env: {},
    }),
  );
  try {
    await check({ paths: [path.join(scratch, "telo.yaml")], cacheWrite: false });
  } finally {
    restore();
  }
  return { stdout, stderr };
}

describe("telo check over an entry that is no manifest text", () => {
  const sentence = () =>
    `${pathToFileURL(path.join(scratch, "telo.yaml")).href} exists but cannot be read: the byte 0xE9 at line 2, ` +
    "column 6 is not UTF-8, and a manifest is UTF-8 text; save the file as UTF-8, or name the manifest if this is another file.";

  it("positions the refusal in the text form and exits 1", async () => {
    const { stderr } = await run("text");
    const shown = path.relative(process.cwd(), path.join(scratch, "telo.yaml"));
    expect(stderr).toContain(`${shown}:2:6`);
    expect(stderr).toContain(sentence());
    expect(process.exitCode).toBe(1);
  });

  it("carries the line and column under -o json", async () => {
    const { stdout } = await run("json");
    expect(JSON.parse(stdout).diagnostics).toEqual([
      {
        file: path.relative(process.cwd(), path.join(scratch, "telo.yaml")),
        line: 2,
        column: 6,
        severity: "error",
        message: sentence(),
      },
    ]);
    expect(process.exitCode).toBe(1);
  });
});
