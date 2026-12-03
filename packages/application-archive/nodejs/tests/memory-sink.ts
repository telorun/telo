import type { ArchiveFileWriter, ArchiveSink } from "../src/index.js";

export class MemorySink implements ArchiveSink {
  files = new Map<string, { executable: boolean; bytes: Uint8Array }>();
  links = new Map<string, string>();
  committed = false;
  aborted: unknown = null;
  opened: string[] = [];

  openFile(entry: { path: string; executable: boolean; size: number }): ArchiveFileWriter {
    this.opened.push(entry.path);
    const parts: Uint8Array[] = [];
    return {
      write: (chunk) => {
        parts.push(chunk.slice());
      },
      close: () => {
        this.files.set(entry.path, { executable: entry.executable, bytes: Buffer.concat(parts) });
      },
      abort: () => undefined,
    };
  }

  createLink(entry: { path: string; target: string }): void {
    this.links.set(entry.path, entry.target);
  }

  commit(): void {
    this.committed = true;
  }

  abort(error: unknown): void {
    this.aborted = error;
  }
}
