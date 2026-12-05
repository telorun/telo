import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { DebugEventSubscriber } from "../src/debug-event-subscriber.js";
import { Output, installOutput } from "../src/output.js";

describe("the --debug file sink", () => {
  it("reports a lost log file once and stops, though its report is teed back into it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-debug-sink-"));
    const file = path.join(dir, ".telo.debug.jsonl");
    const sink = new DebugEventSubscriber(file);
    await sink.open();
    fs.rmSync(dir, { recursive: true, force: true });

    const pending: Promise<void>[] = [];
    const lines: string[] = [];
    // As `--debug` does: every stderr line is written to the sink again.
    const stderr = {
      write: (chunk: string) => {
        lines.push(chunk);
        pending.push(sink.write(JSON.stringify({ kind: "log", line: chunk })));
        return true;
      },
    };
    const stdout = { write: () => true };
    const restore = installOutput(new Output({ format: "text", stdout, stderr, env: {} }));
    try {
      await sink.write("{}");
      await sink.write("{}");
      while (pending.length > 0) await pending.shift();
    } finally {
      restore();
    }

    expect(lines).toEqual([expect.stringMatching(/^Debug log stopped: cannot write .*\.telo\.debug\.jsonl: ENOENT/)]);
  });
});
