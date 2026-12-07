import { classifySensitiveEnvFiles } from "@telorun/analyzer";
import {
  ArchiveError,
  packSource,
  SOURCE_EXCLUDED_NAMES,
  SOURCE_ROOT,
  type ArchiveFile,
} from "@telorun/application-archive";

import type { DirEntry } from "../model";
import { pathJoin, pathRelative } from "../loader/paths";

/** What the source archive needs of the workspace: bytes and directories, by absolute path. */
export interface SourceReader {
  readBytes(path: string): Promise<Uint8Array>;
  /** One level of a directory; throws when it names nothing. */
  listDir(path: string): Promise<DirEntry[]>;
}

export interface WorkspaceSourceInput {
  /** The opened folder, absolute. */
  rootDir: string;
  /** The application's `telo.yaml`, absolute, inside `rootDir`. */
  entry: string;
  reader: SourceReader;
}

export interface WorkspaceSource {
  bytes: Uint8Array;
  /** `sha256:<hex>` of the content listing: the source archive's identity. */
  digest: string;
  unpackedBytes: number;
  entries: number;
  /** The workspace files the archive holds, absolute. */
  sources: string[];
}

/** Why a workspace cannot be packed, in words for the person deploying. */
export class SourceRefusal extends Error {
  constructor(
    readonly code: "too_large" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "SourceRefusal";
  }
}

/** The workspace-relative paths of every file below `rootDir` outside the excluded directories. */
async function walk(reader: SourceReader, rootDir: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    const entries = await reader.listDir(dir);
    for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = pathJoin(dir, entry.name);
      if (entry.kind === "symlink") {
        throw new SourceRefusal("invalid", `'${pathRelative(rootDir, path)}' is a symbolic link, which a source archive does not hold. Replace it with the file, or deploy with \`telo deploy\`.`);
      }
      if (entry.isDirectory) {
        if (!SOURCE_EXCLUDED_NAMES.includes(entry.name)) await visit(path);
      } else {
        found.push(pathRelative(rootDir, path));
      }
    }
  };
  await visit(rootDir);
  return found;
}

/**
 * Packs the opened workspace as it is edited into a source archive: every file but the directories a
 * source archive never holds (`node_modules`, `.telo`, `.git`) and every sensitive env file, judged by the
 * nearest `telo-workspace.yaml` as a session's sync judges them. The control plane builds it.
 */
export async function packWorkspaceSource(input: WorkspaceSourceInput): Promise<WorkspaceSource> {
  const { rootDir, reader } = input;
  const root = rootDir.replace(/\/+$/, "") || "/";
  const entryRel = pathRelative(root, input.entry);
  if (entryRel.startsWith("..")) {
    throw new SourceRefusal("invalid", `${input.entry} lies outside the opened folder, so it cannot travel with the application.`);
  }
  const all = await walk(reader, root);
  const classified = await classifySensitiveEnvFiles(all, async (path) => {
    try {
      return { kind: "text", text: new TextDecoder().decode(await reader.readBytes(pathJoin(root, path))) };
    } catch (error) {
      return { kind: "unreadable", reason: error instanceof Error ? error.message : String(error) };
    }
  });
  if ("failed" in classified) throw new SourceRefusal("invalid", classified.failed);
  const kept = all.filter((path) => !classified.sensitive.has(path));
  if (!kept.includes(entryRel)) {
    throw new SourceRefusal("invalid", `${entryRel} is not a file the source archive can hold.`);
  }
  const files: ArchiveFile[] = [];
  for (const path of kept) {
    const bytes = await reader.readBytes(pathJoin(root, path));
    files.push({
      path: `${SOURCE_ROOT}/${path}`,
      size: bytes.length,
      open: () =>
        (async function* () {
          yield bytes;
        })(),
    });
  }
  try {
    const { stream, result } = packSource({ index: { format: 1, entry: `${SOURCE_ROOT}/${entryRel}` }, files });
    const bytes = await readAll(stream);
    const { digest, unpackedBytes, entries } = await result;
    return { bytes, digest, unpackedBytes, entries, sources: kept.map((path) => pathJoin(root, path)) };
  } catch (error) {
    if (error instanceof ArchiveError) {
      throw new SourceRefusal(error.code === "archive_too_large" ? "too_large" : "invalid", error.message);
    }
    throw error;
  }
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(next.value);
    length += next.value.length;
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
