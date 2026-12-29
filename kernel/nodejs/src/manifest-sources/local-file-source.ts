import {
  DEFAULT_MANIFEST_FILENAME,
  ManifestSourceFailure,
  fileSourceFailure,
  manifestTextOf,
  type ManifestSource,
} from "@telorun/analyzer";
import { selectByPatterns } from "@telorun/glob";
import * as fs from "fs/promises";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";

function toFilePath(pathOrUrl: string): string {
  return pathOrUrl.startsWith("file://") ? fileURLToPath(pathOrUrl) : pathOrUrl;
}

function toFileUrl(filePath: string): string {
  return pathToFileURL(filePath).href;
}

export class LocalFileSource implements ManifestSource {
  supports(pathOrUrl: string): boolean {
    return (
      pathOrUrl.startsWith("file://") ||
      pathOrUrl.startsWith("/") ||
      pathOrUrl.startsWith("./") ||
      pathOrUrl.startsWith("../") ||
      (!pathOrUrl.includes("://") && !pathOrUrl.includes("@"))
    );
  }

  /** A failure is the closed `ManifestSourceFailure` set, named by the file URL
   *  asked for: a path that does not exist is `not-found`, a directory holding
   *  no `telo.yaml` `not-a-module`, anything else the OS refuses, or content
   *  that is no manifest text, `unreadable`. */
  async read(pathOrUrl: string): Promise<{ text: string; source: string }> {
    const resolvedPath = path.resolve(toFilePath(pathOrUrl));
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(resolvedPath);
    } catch (error) {
      throw fileSourceFailure(error, toFileUrl(resolvedPath));
    }
    const filePath = stat.isDirectory() ? path.join(resolvedPath, DEFAULT_MANIFEST_FILENAME) : resolvedPath;
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (stat.isDirectory() && (code === "ENOENT" || code === "ENOTDIR")) {
        throw new ManifestSourceFailure("not-a-module", toFileUrl(resolvedPath), { cause: error });
      }
      throw fileSourceFailure(error, toFileUrl(filePath));
    }
    const source = toFileUrl(filePath);
    return { text: manifestTextOf(bytes, source), source };
  }

  async readAll(pathOrUrl: string): Promise<string[]> {
    const resolvedPath = path.resolve(toFilePath(pathOrUrl));
    const stat = await fs.stat(resolvedPath);
    if (stat.isDirectory()) {
      return this.collectYamlSources(resolvedPath);
    }
    return [toFileUrl(resolvedPath)];
  }

  resolveRelative(base: string, relative: string): string {
    const basePath = toFilePath(base);
    const baseDir = basePath.endsWith("/") ? basePath : path.dirname(basePath);
    return toFileUrl(path.resolve(baseDir, relative));
  }

  async expandGlob(base: string, patterns: string[]): Promise<string[]> {
    const baseDir = path.dirname(path.resolve(toFilePath(base)));
    const entries = await fs.readdir(baseDir, { recursive: true, withFileTypes: true });
    const rels: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      rels.push(path.relative(baseDir, path.join(entry.parentPath, entry.name)).replace(/\\/g, "/"));
    }
    // `include:` resolution may reach any co-located partial, so it opts out of
    // the soft default-ignore tier (parity with `telo publish`'s include path).
    // The hard tier (`node_modules`/`.git`/`.telo`) is always denied, so a broad
    // `**` include never recurses into the manifest cache.
    return selectByPatterns(rels, patterns, { applyDefaultIgnore: false }).map((rel) =>
      toFileUrl(path.resolve(baseDir, rel)),
    );
  }

  async resolveOwnerOf(fileUrl: string): Promise<string | null> {
    const resolved = path.resolve(toFilePath(fileUrl));
    let dir = path.dirname(resolved);

    while (true) {
      const candidate = path.join(dir, DEFAULT_MANIFEST_FILENAME);
      if (candidate !== resolved) {
        try {
          await fs.access(candidate);
          return toFileUrl(candidate);
        } catch {
          // telo.yaml not found at this level
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  }

  async entryAt(base: string, relative: string): Promise<"file" | "directory" | undefined> {
    try {
      return (await fs.stat(this.locate(base, relative))).isDirectory() ? "directory" : "file";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw error;
    }
  }

  async readHead(base: string, relative: string, length: number): Promise<Uint8Array | undefined> {
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(this.locate(base, relative), "r");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return undefined;
      throw error;
    }
    try {
      const buffer = new Uint8Array(length);
      const { bytesRead } = await handle.read(buffer, 0, length, 0);
      return buffer.subarray(0, bytesRead);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EISDIR") return undefined;
      throw error;
    } finally {
      await handle.close();
    }
  }

  locate(base: string, relative: string): string {
    return path.resolve(path.dirname(path.resolve(toFilePath(base))), relative);
  }

  async listDirectory(base: string, relative: string): Promise<string[] | undefined> {
    try {
      return await fs.readdir(this.locate(base, relative));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw error;
    }
  }

  private async collectYamlSources(dirPath: string): Promise<string[]> {
    const sources: string[] = [];
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        sources.push(...(await this.collectYamlSources(fullPath)));
      } else if (entry.isFile() && this.isYamlFile(entry.name)) {
        sources.push(toFileUrl(fullPath));
      }
    }
    return sources;
  }

  private isYamlFile(filename: string): boolean {
    return filename.endsWith(".yaml") || filename.endsWith(".yml");
  }
}
