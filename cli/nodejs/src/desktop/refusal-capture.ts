import { installOutput, Output } from "../output.js";

/**
 * What `write` prints through the `Output` seam, as plain text: the diagnostics
 * of a boot refusal, read again to be shown in the desktop host's window. Both
 * streams are read, uncoloured, in the order they were written.
 */
export function captureOutput(write: () => void): string {
  const chunks: string[] = [];
  const recorder = {
    write(chunk: string): boolean {
      chunks.push(chunk);
      return true;
    },
  };
  const restore = installOutput(new Output({ format: "text", stdout: recorder, stderr: recorder, env: {} }));
  try {
    write();
  } finally {
    restore();
  }
  return chunks.join("").trimEnd();
}

const ESCAPES = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * What `read` prints through the `Output` it is handed — still printed to the
 * terminal as ever, and read again as plain text for the desktop host's window.
 * The ambient seam is untouched, so what the running application writes while
 * `read` awaits is not captured.
 */
export async function teeOutput<T>(read: (out: Output) => Promise<T>): Promise<{ result: T; text: string }> {
  const chunks: string[] = [];
  const tee = (stream: NodeJS.WriteStream) => ({
    isTTY: stream.isTTY,
    columns: stream.columns,
    write(chunk: string): boolean {
      chunks.push(chunk);
      return stream.write(chunk);
    },
  });
  const out = new Output({ format: "text", stdout: tee(process.stdout), stderr: tee(process.stderr) });
  const result = await read(out);
  return { result, text: chunks.join("").replace(ESCAPES, "").trimEnd() };
}
