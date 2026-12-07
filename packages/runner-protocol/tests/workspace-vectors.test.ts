import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WORKSPACE_EXCLUDED_NAMES } from "../src/index.js";

type Entry =
  | { path: string; kind: "file"; content: string; encoding?: "base64" }
  | { path: string; kind: "dir" }
  | { path: string; kind: "symlink"; target: string };
type Failure = { status: number; code: string };

const vectors = JSON.parse(readFileSync(new URL("../vectors/workspace.json", import.meta.url), "utf8"));

class Refusal extends Error {
  constructor(readonly failure: Failure) {
    super(failure.code);
  }
}
const invalid = () => new Refusal({ status: 400, code: "invalid_path" });

/** A small reference of the workspace contract over one directory. */
class ReferenceWorkspace {
  constructor(private readonly root: string) {}

  static normalize(input: string): string {
    if (input.includes("\0") || input.includes("\\")) throw invalid();
    const normalized = posix.normalize(input).replace(/^\/+/, "").replace(/\/+$/, "");
    if (normalized === "" || normalized === "." || normalized.split("/").includes("..")) throw invalid();
    return normalized;
  }

  /** Refuses a path holding an excluded name as any segment, or whose existing
   *  components include a symlink; `leaf` says whether the last one counts. */
  private async resolve(input: string, leaf: boolean): Promise<string> {
    const parts = ReferenceWorkspace.normalize(input).split("/");
    if (parts.some((part) => WORKSPACE_EXCLUDED_NAMES.includes(part))) throw invalid();
    let current = this.root;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      if (index === parts.length - 1 && !leaf) break;
      const stat = await lstat(current).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null;
        throw err;
      });
      if (stat?.isSymbolicLink()) throw invalid();
    }
    return current;
  }

  async tree(): Promise<{ files: Array<{ path: string; hash: string }> }> {
    const files: Array<{ path: string; hash: string }> = [];
    const visit = async (dir: string, prefix: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (WORKSPACE_EXCLUDED_NAMES.includes(entry.name)) continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await visit(join(dir, entry.name), relative);
        else if (entry.isFile()) {
          files.push({ path: relative, hash: createHash("sha256").update(await readFile(join(dir, entry.name))).digest("hex") });
        }
      }
    };
    await visit(this.root, "");
    files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    return { files };
  }

  async apply(changes: {
    write?: Array<{ path: string; content: string; encoding?: "utf8" | "base64" }>;
    delete?: string[];
  }): Promise<{ written: number; deleted: number }> {
    const writes = await Promise.all((changes.write ?? []).map(async (w) => ({ target: await this.resolve(w.path, true), w })));
    const deletes = await Promise.all((changes.delete ?? []).map((p) => this.resolve(p, false)));
    for (const { target, w } of writes) {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(w.content, w.encoding === "base64" ? "base64" : "utf8"));
    }
    for (const target of deletes) await rm(target, { force: true });
    return { written: writes.length, deleted: deletes.length };
  }

  async read(input: string, encoding: "utf8" | "base64" = "utf8"): Promise<{ content: string; size: number }> {
    const target = await this.resolve(input, true);
    const stat = await lstat(target).catch(() => null);
    if (!stat?.isFile()) throw new Refusal({ status: 404, code: "not_found" });
    const bytes = await readFile(target);
    return { content: bytes.toString(encoding), size: bytes.byteLength };
  }
}

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspace-vectors-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function materialise(entries: Entry[]): Promise<void> {
  for (const entry of entries) {
    const target = join(root, entry.path);
    await mkdir(dirname(target), { recursive: true });
    if (entry.kind === "dir") await mkdir(target, { recursive: true });
    else if (entry.kind === "symlink") await symlink(entry.target, target);
    else await writeFile(target, Buffer.from(entry.content, entry.encoding === "base64" ? "base64" : "utf8"));
  }
}

async function snapshot(dir = root, prefix = ""): Promise<Entry[]> {
  const found: Entry[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) found.push({ path: relative, kind: "symlink", target: await readlink(join(dir, entry.name)) });
    else if (entry.isDirectory()) found.push(...(await snapshot(join(dir, entry.name), relative)));
    else found.push({ path: relative, kind: "file", content: (await readFile(join(dir, entry.name))).toString("base64"), encoding: "base64" });
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** Expected state in the snapshot's form: files as base64, directories dropped. */
function expectedState(entries: Entry[]): Entry[] {
  return entries
    .filter((e) => e.kind !== "dir")
    .map((e) =>
      e.kind === "file"
        ? { path: e.path, kind: "file" as const, content: e.encoding === "base64" ? e.content : Buffer.from(e.content).toString("base64"), encoding: "base64" as const }
        : e,
    )
    .sort((a, b) => a.path.localeCompare(b.path));
}

async function refusal(run: () => Promise<unknown>): Promise<Failure> {
  try {
    await run();
  } catch (err) {
    if (err instanceof Refusal) return err.failure;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("workspace vector set", () => {
  it("names the excluded directories the TypeScript does", () => {
    expect(vectors.excludedNames).toEqual([...WORKSPACE_EXCLUDED_NAMES]);
  });

  it("holds the front's refusal codes in the README's list", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(vectors.limits.maxBodyBytes).toBe(64 * 1024 * 1024);
    for (const { status, code } of [vectors.limits.bodyTooLarge, vectors.limits.noRoom]) {
      expect(readme).toMatch(new RegExp(`\`${status}\`[^;]*\`${code}\``));
    }
  });

  for (const v of vectors.paths) {
    it(`path ${JSON.stringify(v.input)}`, async () => {
      if (v.error) expect(await refusal(async () => ReferenceWorkspace.normalize(v.input))).toEqual({ status: 400, code: v.error });
      else expect(ReferenceWorkspace.normalize(v.input)).toBe(v.normalized);
    });
  }

  for (const v of vectors.trees) {
    it(`tree: ${v.name}`, async () => {
      await materialise(v.entries);
      expect(await new ReferenceWorkspace(root).tree()).toEqual({ files: v.files });
    });
  }

  for (const v of vectors.applies) {
    it(`apply: ${v.name}`, async () => {
      await materialise(v.before);
      const workspace = new ReferenceWorkspace(root);
      if (v.error) expect(await refusal(() => workspace.apply(v.changes))).toEqual(v.error);
      else expect(await workspace.apply(v.changes)).toEqual(v.result);
      expect(await snapshot()).toEqual(expectedState(v.after));
    });
  }

  for (const v of vectors.reads) {
    it(`read: ${v.name}`, async () => {
      await materialise(v.before);
      const workspace = new ReferenceWorkspace(root);
      if (v.error) expect(await refusal(() => workspace.read(v.path, v.encoding))).toEqual(v.error);
      else expect(await workspace.read(v.path, v.encoding)).toEqual(v.result);
    });
  }
});
