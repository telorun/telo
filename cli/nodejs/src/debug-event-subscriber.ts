import * as fs from "fs/promises";
import * as path from "path";
import { outErrLine } from "./output.js";

/**
 * The JSONL file sink for `--debug`: one wire-format event per line, appended to
 * `<manifest-dir>/.telo.debug.jsonl`. A pure writer — it does not serialize (that's
 * `debug-serialize.ts`, shared with the SSE server) and does not subscribe to the
 * kernel (the caller owns the single `kernel.on("*")` tap and fans each
 * already-serialized line to both this and the `DebugServer`).
 */
export class DebugEventSubscriber {
  private failed = false;

  constructor(private readonly filePath: string) {}

  /** Create the directory and truncate the file so each run starts fresh. */
  async open(): Promise<void> {
    const dir = path.dirname(this.filePath);
    if (dir && dir !== ".") await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(this.filePath, "", "utf-8");
  }

  /**
   * Append one pre-serialized wire line. The first failure is reported and ends
   * the file sink: the report reaches stderr, which `--debug` tees back into this
   * sink, so reporting every failure would feed itself without end.
   */
  async write(line: string): Promise<void> {
    if (this.failed) return;
    try {
      await fs.appendFile(this.filePath, line + "\n", "utf-8");
    } catch (error) {
      if (this.failed) return;
      this.failed = true;
      outErrLine(
        `Debug log stopped: cannot write ${this.filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
