import { unpackSource } from "@telorun/application-archive";
import { describe, expect, it } from "vitest";

import type { DirEntry } from "../../model";
import { packWorkspaceSource, SourceRefusal, type SourceReader } from "../workspace-source";

const enc = (text: string) => new TextEncoder().encode(text);

function reader(files: Record<string, string>): SourceReader {
  return {
    readBytes: async (path) => enc(files[path]!),
    async listDir(path) {
      const prefix = path.endsWith("/") ? path : `${path}/`;
      const names = new Map<string, boolean>();
      for (const file of Object.keys(files)) {
        if (!file.startsWith(prefix)) continue;
        const rest = file.slice(prefix.length);
        const slash = rest.indexOf("/");
        names.set(slash === -1 ? rest : rest.slice(0, slash), slash !== -1);
      }
      return [...names].map(([name, isDirectory]): DirEntry => ({ name, isDirectory, kind: isDirectory ? "directory" : "file" }));
    },
  };
}

const files: Record<string, string> = {
  "/w/telo-workspace.yaml": "env:\n  files:\n    - { name: .env.secrets, sensitive: true }\n    - .env\n",
  "/w/apps/api/telo.yaml": "kind: Telo.Application\nmetadata: { name: Api }\n",
  "/w/apps/api/.env.secrets": "TOKEN=1",
  "/w/package.json": "{}",
  "/w/node_modules/x/index.js": "x",
  "/w/.git/HEAD": "ref",
  "/w/.telo/cache": "c",
  "/w/.env": "PLAIN=1",
};

async function entriesOf(bytes: Uint8Array, digest: string) {
  const written: string[] = [];
  const unpacked = await unpackSource({
    source: (async function* () {
      yield bytes;
    })(),
    sink: {
      openFile: (entry) => {
        written.push(entry.path);
        return { write: () => undefined, close: () => undefined, abort: () => undefined };
      },
      commit: () => undefined,
      abort: () => undefined,
    },
    expectedDigest: digest,
  });
  return { written, index: unpacked.index };
}

describe("a workspace packed as a source archive", () => {
  it("holds the workspace below src/ with the entry named, without excluded directories, and has a stable digest", async () => {
    const input = { rootDir: "/w", entry: "/w/apps/api/telo.yaml", reader: reader(files) };
    const first = await packWorkspaceSource(input);
    expect((await packWorkspaceSource(input)).digest).toBe(first.digest);
    const { written, index } = await entriesOf(first.bytes, first.digest);
    expect(index.entry).toBe("src/apps/api/telo.yaml");
    expect(written.sort()).toEqual(["src/.env", "src/apps/api/telo.yaml", "src/package.json", "src/telo-workspace.yaml"]);
  });

  it("leaves out a sensitive env file the marker names and the default sensitive file where no marker governs", async () => {
    const packed = await packWorkspaceSource({ rootDir: "/w", entry: "/w/apps/api/telo.yaml", reader: reader(files) });
    expect(packed.sources).not.toContain("/w/apps/api/.env.secrets");
    const bare = { "/w/app/telo.yaml": "kind: Telo.Application\n", ["/w/app/.env" + ".local"]: "A=1", "/w/app/.env": "B=1" };
    const second = await packWorkspaceSource({ rootDir: "/w", entry: "/w/app/telo.yaml", reader: reader(bare) });
    expect(second.sources.sort()).toEqual(["/w/app/.env", "/w/app/telo.yaml"]);
  });

  it("refuses an entry outside the opened folder", async () => {
    await expect(packWorkspaceSource({ rootDir: "/w", entry: "/other/telo.yaml", reader: reader(files) })).rejects.toBeInstanceOf(SourceRefusal);
  });
});
