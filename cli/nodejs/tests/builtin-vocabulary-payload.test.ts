import { readOwnerManifest } from "@telorun/kernel";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtinVocabularyPayload } from "../src/bundle/builtin-vocabulary-payload.js";

const ARCHIVE = `kind: Telo.Builtins
metadata:
  name: Telo
  version: 0.119.0
  license: MIT
$defs:
  LogLevel:
    type: string
---
kind: Telo.Abstract
metadata:
  name: Service
capability: Telo.Service
declarable: true
`;

const dirs: string[] = [];
function archiveDir(text: string, license = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-builtins-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "builtins.yaml"), text);
  if (license) fs.writeFileSync(path.join(dir, "LICENSE"), "MIT License\n");
  return path.join(dir, "builtins.yaml");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("builtinVocabularyPayload", () => {
  it("publishes the archive's bytes with the layers: index appended to its first document", async () => {
    const payload = await builtinVocabularyPayload(archiveDir(ARCHIVE), "oci://ghcr.io/example/telo");

    const [root, rest] = ARCHIVE.split(/(?<=\n)(?=---\n)/);
    expect(payload.manifest.startsWith(root!)).toBe(true);
    expect(payload.manifest.endsWith(rest!)).toBe(true);
    const block = payload.manifest.slice(root!.length, payload.manifest.length - rest!.length);
    const entry = (role: string) =>
      ` {2}- role: "${role}"\n {4}blob: "sha256:[0-9a-f]{64}"\n {4}integrity: "sha256-[A-Za-z0-9_-]{43}"\n`;
    expect(block).toMatch(new RegExp(`^layers:\n${entry("common")}${entry("sbom")}$`));
    expect(readOwnerManifest(payload.manifest)).toMatchObject({
      name: "Telo",
      version: "0.119.0",
      license: "MIT",
      layers: [{ role: "common" }, { role: "sbom" }],
    });
    expect(payload.layers.map((layer) => layer.files.map((file) => file.name))).toEqual([
      ["LICENSE"],
      ["sbom.cdx.json"],
    ]);
    const record = payload.layers[1]!.files[0] as { content: Uint8Array };
    expect(new TextDecoder().decode(record.content)).toBe(
      '{"bomFormat":"CycloneDX","metadata":{"component":{"licenses":[{"license":{"id":"MIT"}}],' +
        '"name":"Telo","type":"data","version":"0.119.0"}},"specVersion":"1.6","version":1}\n',
    );
  });

  it("ships the archive's browser entries as a browser layer of format esm and their abi", async () => {
    const withEntries = `${ARCHIVE.replace("---\nkind: Telo.Abstract", `browserEntries:\n  "@demo/engine":\n    specifier: "@demo/engine"\n    abi: eng-1\n    exports:\n      - Run\n---\nkind: Telo.Abstract`)}`;
    const manifest = archiveDir(withEntries);
    const beside = path.join(path.dirname(manifest), "browser-entries");
    fs.mkdirSync(beside);
    fs.writeFileSync(path.join(beside, "demo-engine.mjs"), "export const Run = 1;\n");
    fs.writeFileSync(path.join(beside, "demo-engine.mjs.siblings.json"), '{"files":[]}\n');
    const payload = await builtinVocabularyPayload(manifest, "oci://ghcr.io/example/telo");
    expect(readOwnerManifest(payload.manifest)).toMatchObject({
      layers: [{ role: "common" }, { role: "browser", selector: { format: "esm", abi: "eng-1" } }, { role: "sbom" }],
    });
    expect(payload.layers[1]!.files.map((file) => file.name)).toEqual(["demo-engine.mjs", "demo-engine.mjs.siblings.json"]);
  });

  it("refuses a listed browser entry whose built file is not beside the archive", async () => {
    const withEntries = ARCHIVE.replace("---\nkind: Telo.Abstract", `browserEntries:\n  "@demo/engine":\n    specifier: "@demo/engine"\n    abi: eng-1\n    exports:\n      - Run\n---\nkind: Telo.Abstract`);
    await expect(builtinVocabularyPayload(archiveDir(withEntries), "oci://ghcr.io/example/telo")).rejects.toMatchObject({
      code: "manifest_invalid",
      message: expect.stringContaining("lists the browser entry '@demo/engine'"),
    });
  });

  it.each([
    ["an archive the reader refuses", archiveDir.bind(null, ARCHIVE.replace("  license: MIT\n", "")), "does not declare `metadata.license: MIT`"],
    ["an unreleased archive", archiveDir.bind(null, ARCHIVE.replace("0.119.0", "0.119.0+unreleased")), "a build of an unreleased tree"],
    ["an archive with no LICENSE beside it", archiveDir.bind(null, ARCHIVE, false), "has no LICENSE beside it"],
  ])("refuses %s as manifest_invalid", async (_case, write, message) => {
    await expect(builtinVocabularyPayload(write(), "oci://ghcr.io/example/telo")).rejects.toMatchObject({
      code: "manifest_invalid",
      message: expect.stringContaining(message),
    });
  });
});
