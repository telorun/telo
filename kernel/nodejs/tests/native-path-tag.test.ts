import * as path from "path";
import { hostPlatformTarget } from "../src/bundle/module-artifact.js";
import { describe, expect, it } from "vitest";
import { running } from "./reconciled-app.js";

const { os, arch } = hostPlatformTarget();
const elsewhere = os === "linux" ? "darwin" : "linux";
const native = (platform: string) =>
  `native: [{ name: tool, format: program, os: ${platform}, arch: ${arch}, entry: directory, path: ./native/tool }]\n`;
const value = (name: string, written: string) => `---\nkind: Telo.Value\nmetadata: { name: ${name} }\nvalue: ${written}\n`;
const app = (...documents: string[]) => documents.join("").slice(4);
const LIBRARY = `kind: Telo.Library
metadata: { name: Tools }
variables: { given: { type: string, x-telo-type: Telo.HostPath } }
exports: { resources: [own, given] }
${native(os!)}${value("own", "!native-path tool/bin/run")}${value("given", '!cel "string(variables.given)"')}`;
const FILES = { "native/tool/bin/run": "app", "lib/telo.yaml": LIBRARY, "lib/native/tool/bin/run": "library" };
/** What the library's exported values answer. */
const ASKED = `---
kind: Telo.Sequence
metadata: { name: library }
steps:
  - { name: own, invoke: !ref Tools.own }
  - { name: given, invoke: !ref Tools.given }
outputs: { own: !cel "steps.own.result", given: !cel "steps.given.result" }
`;
const IMPORTS = "{ Acme: ./acme, Tools: { source: ./lib, variables: { given: !native-path tool/bin/run } } }";

describe("!native-path", () => {
  it("is the absolute path of what the module writing it ships for this host", async () => {
    const { kernel, file } = await running(
      app(value("args", "[!native-path tool/./bin/../bin/run, --version]"), value("whole", "!native-path tool"), ASKED),
      native(os!),
      FILES,
      {},
      IMPORTS,
    );
    const dir = path.dirname(file);
    expect(await kernel.invoke("Telo.Value.args", {})).toEqual([path.join(dir, "native/tool/bin/run"), "--version"]);
    expect(await kernel.invoke("Telo.Value.whole", {})).toBe(path.join(dir, "native/tool"));
    // The library's own block names its own copy; a path handed to it names the importer's.
    expect(await kernel.invoke("Telo.Sequence.library", {})).toEqual({
      own: path.join(dir, "lib/native/tool/bin/run"),
      given: path.join(dir, "native/tool/bin/run"),
    });
  }, 60_000);

  it("refuses the resource when the entry holds nothing there, or none is for this host", async () => {
    const boot = (written: string, platform: string) => running(app(value("tool", written)), native(platform), FILES);
    const refusal = (reason: string) => ({
      diagnostics: [{ code: "ERR_NATIVE_FILE_UNAVAILABLE", message: expect.stringContaining(reason) }],
    });
    await expect(boot("!native-path tool/bin/other", os!)).rejects.toMatchObject(refusal("holds nothing at 'bin/other'"));
    await expect(boot("!native-path tool/bin/run", elsewhere)).rejects.toMatchObject(refusal("no entry matches this host"));
  }, 60_000);

  it("replaces the resource on a reload when what it names was edited", async () => {
    const { kernel, editFile } = await running(
      app(value("tool", "!native-path tool/bin/run"), value("other", "!native-path tool/bin/other")),
      native(os!),
      { ...FILES, "native/tool/bin/other": "other" },
    );
    await editFile("native/tool/bin/run", ["app", "edited"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Telo.Value/tool"], removed: [] });
  }, 60_000);
});
