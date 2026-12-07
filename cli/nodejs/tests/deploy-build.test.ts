import { Kernel, LocalFileSource, readTarGz } from "@telorun/kernel";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildArchive, type BuildArchiveOptions } from "../src/deploy/build-archive.js";
import type { DeployBuildDocument } from "../src/deploy/deploy-contract.js";
import { executableBit } from "../src/deploy/git-file-mode.js";
import { createLogger } from "../src/logger.js";
import { Output, installOutput } from "../src/output.js";

/**
 * `telo deploy build`: an application as one archive — what it holds, that it is the same archive
 * wherever it is built, and what refuses it.
 */

let dir: string;
let restoreOutput: () => void;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-build-")));
  restoreOutput = installOutput(
    new Output({ format: "json", stdout: { write: () => {} }, stderr: { write: () => {} }, env: { NO_COLOR: "1" } }),
  );
});

afterEach(() => {
  restoreOutput();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): string {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

let outputs = 0;
function build(manifest: string, rest: Partial<BuildArchiveOptions> = {}): Promise<DeployBuildDocument> {
  const output = path.join(dir, `out-${outputs++}`);
  fs.mkdirSync(output);
  return buildArchive({ manifest, output, contract: 1, log: createLogger(false), report: () => {}, ...rest });
}

async function entriesOf(document: DeployBuildDocument): Promise<Map<string, { content: Buffer; executable: boolean }>> {
  const entries = new Map<string, { content: Buffer; executable: boolean }>();
  for (const entry of await readTarGz(fs.readFileSync(document.archive!.file))) {
    if ("link" in entry) throw new Error(`the archive holds the link ${entry.name}`);
    entries.set(entry.name, { content: Buffer.from(entry.content), executable: entry.executable === true });
  }
  return entries;
}

/** An application over a library outside its directory, whose controller inlines a package. */
function workspace(root: string): string {
  write(`${root}/telo-workspace.yaml`, "telo: 0.142.0\n");
  write(`${root}/node_modules/leftpadx/package.json`, '{"name":"leftpadx","version":"1.0.0","main":"index.js","license":"MIT"}\n');
  write(`${root}/node_modules/leftpadx/index.js`, "module.exports = (text) => text.padStart(8, '.');\n");
  write(
    `${root}/libs/greet/telo.yaml`,
    `kind: Telo.Library
metadata: { name: Greet, version: 1.0.0, license: MIT }
exports: { kinds: [Hello] }
---
kind: Telo.Definition
metadata: { name: Hello }
capability: Telo.Runnable
controllers: ["pkg:telo/local/js?path=./nodejs/greet.mjs&local_path=./nodejs/src/index.ts#Hello"]
schema: { type: object, additionalProperties: false, properties: { file: { type: string } } }
`,
  );
  write(
    `${root}/libs/greet/nodejs/src/index.ts`,
    `import leftpad from "leftpadx";
import { writeFileSync } from "node:fs";
export const Hello = {
  create: (resource: { file: string }) => ({ run: async () => writeFileSync(resource.file, leftpad("hello")) }),
};
`,
  );
  write(`${root}/apps/shop/.envfixture`, "SECRET=1\n");
  write(`${root}/apps/shop/public/index.html`, "page\n");
  write(`${root}/apps/shop/public/.envfixture`, "SECRET=1\n");
  write(`${root}/apps/shop/public/telo-workspace.yaml`, "telo: 0.142.0\n");
  fs.chmodSync(write(`${root}/apps/shop/public/run.sh`, "#!/bin/sh\n"), 0o755);
  write(`${root}/apps/shop/child/telo.yaml`, "kind: Telo.Application\nmetadata: { name: Child }\n");
  return write(
    `${root}/apps/shop/telo.yaml`,
    `kind: Telo.Application
metadata: { name: Shop, version: 1.2.3 }
imports: { Greet: ../../libs/greet, Acme: ./acme }
variables:
  pages: { type: string, x-telo-type: { name: Telo.HostPath }, env: PAGES, default: /pages }
ports:
  broker: { env: BROKER_PORT, protocol: mqtt, exposure: local, default: 1883 }
targets: [!ref hello]
---
kind: Greet.Hello
metadata: { name: hello }
file: ${JSON.stringify(path.join(dir, "hello.txt"))}
---
kind: Acme.Runs
metadata: { name: child }
source: ./child/telo.yaml
pages: !module-path ./public
`,
  );
}

function acme(root: string, extra = ""): void {
  write(
    `${root}/apps/shop/acme/telo.yaml`,
    `kind: Telo.Library
metadata: { name: Acme, version: 1.0.0, license: MIT }
exports: { kinds: [Runs] }
assets: [./assets/, ./nodejs/]
${extra}---
kind: Telo.Definition
metadata: { name: Runs }
capability: Telo.Runnable
controllers: ["pkg:telo/local/js?path=./nodejs/acme.mjs&local_path=./nodejs/src/index.ts#Runs"]
schema:
  type: object
  required: [source]
  additionalProperties: false
  properties:
    source: { type: string, x-telo-application-source: {} }
    pages: { type: string, x-telo-type: { name: Telo.HostPath } }
`,
  );
  write(`${root}/apps/shop/acme/assets/stream.ts`, "segment\n");
  write(`${root}/apps/shop/acme/nodejs/src/unused.ts`, "export {};\n");
  write(`${root}/apps/shop/acme/nodejs/src/index.ts`, "export const Runs = { create: () => ({ run: async () => {} }) };\n");
}

describe("the archive of an application", () => {
  it("is one digest wherever it is built, and holds what the application runs from and nothing else", async () => {
    acme("one");
    const first = await build(workspace("one"));
    acme("two/deeper");
    const second = path.dirname(workspace("two/deeper"));
    for (const entry of fs.readdirSync(path.join(dir, "two"), { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (entry.isFile() && entry.name !== "run.sh") fs.chmodSync(file, 0o600);
      fs.utimesSync(file, 1, 1);
    }
    const cwd = process.cwd();
    process.chdir(path.join(dir, "two"));
    let moved: DeployBuildDocument;
    try {
      moved = await build(second);
    } finally {
      process.chdir(cwd);
    }

    expect(first.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(first.ok).toBe(true);
    expect(moved.archive!.digest).toBe(first.archive!.digest);

    const entries = await entriesOf(first);
    expect([...entries.keys()].sort()).toEqual([
      "app/_/_/acme/assets/stream.ts",
      "app/_/_/acme/nodejs/acme.mjs",
      "app/_/_/acme/telo.yaml",
      "app/_/_/child/telo.yaml",
      "app/_/_/public/index.html",
      "app/_/_/public/run.sh",
      "app/_/_/telo.yaml",
      "app/libs/greet/nodejs/greet.mjs",
      "app/libs/greet/telo.yaml",
      "telo-archive.json",
    ]);
    // Windows has no executable bit, and nothing here is in a repository whose index records one.
    const executable = process.platform === "win32" ? [] : ["app/_/_/public/run.sh"];
    expect([...entries].filter(([, entry]) => entry.executable).map(([name]) => name)).toEqual(executable);
    expect(entries.get("app/libs/greet/nodejs/greet.mjs")!.content.toString()).not.toMatch(/\.\.\/|leftpadx\/\.\.|two|one\//);
    expect(JSON.parse(entries.get("telo-archive.json")!.content.toString())).toMatchObject({
      application: { name: "Shop", version: "1.2.3" },
      entry: "app/_/_/telo.yaml",
      modules: [
        { path: "app/_/_/acme/telo.yaml", name: "Acme", kind: "library" },
        { path: "app/_/_/child/telo.yaml", name: "Child", kind: "application" },
        { path: "app/_/_/telo.yaml", name: "Shop", kind: "application" },
        { path: "app/libs/greet/telo.yaml", name: "Greet", kind: "library" },
      ],
    });
    expect(first.application).toEqual({ name: "Shop", version: "1.2.3" });
    expect(first.inputs!.variables.map((variable) => variable.env)).toEqual(["PAGES"]);
    expect(first.inputs!.ports).toEqual([
      {
        name: "broker",
        description: "",
        required: false,
        env: "BROKER_PORT",
        default: 1883,
        arg: null,
        protocol: "mqtt",
        transport: "tcp",
        exposure: "local",
      },
    ]);
    expect(first.needs!.applications.map((application) => application.path)).toEqual(["child"]);
    expect(first.sources).toContain(path.join(dir, "one/libs/greet/nodejs/src/index.ts"));
    expect(first.sources).toContain(path.join(dir, "one/node_modules/leftpadx/index.js"));
    expect(first.sources.filter((source) => /envfixture|workspace/.test(source))).toEqual([]);
  }, 60_000);

  it("names the configuration its builds read, and no input a bundler made up", async () => {
    acme("one");
    const manifest = workspace("one");
    // A package disabled by a browser map is an input with no file.
    write("one/libs/greet/package.json", '{"name":"greet","private":true,"browser":{"leftpadx":false}}\n');
    write("one/libs/greet/nodejs/package.json", '{"name":"greet-build","private":true}\n');
    write("one/libs/greet/nodejs/tsconfig.json", '{\n  // shared\n  "extends": ["../../tsconfig.base.json", "shared-config"],\n}\n');
    write("one/libs/tsconfig.base.json", '{ "extends": "./tsconfig.root" }\n');
    write("one/libs/tsconfig.root.json", "{}\n");
    write("one/node_modules/shared-config/tsconfig.json", "{}\n");
    write("one/node_modules/leftpadx/tsconfig.json", "{}\n");
    write("one/libs/greet/web/index.ts", 'import pad from "leftpadx";\nexport const page = () => pad;\n');
    const library = path.join(dir, "one/libs/greet/telo.yaml");
    fs.writeFileSync(
      library,
      fs
        .readFileSync(library, "utf8")
        .replace("exports: { kinds: [Hello] }", 'exports: { kinds: [Hello], browser: [{ specifier: "@x/greet", path: ./web/greet.js, source: ./web/index.ts }] }'),
    );
    const built = await build(manifest);
    expect(built.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(built.sources.filter((source) => /(package|tsconfig[\w.]*)\.json$/.test(source)).map((source) => path.relative(path.join(dir, "one"), source).split(path.sep).join("/"))).toEqual([
      "libs/greet/nodejs/package.json",
      "libs/greet/nodejs/tsconfig.json",
      "libs/greet/package.json",
      "libs/tsconfig.base.json",
      "libs/tsconfig.root.json",
      "node_modules/shared-config/tsconfig.json",
    ]);
    expect(built.sources.filter((source) => !fs.existsSync(source))).toEqual([]);
  });

  it("runs from wherever it is unpacked, with no source to build", async () => {
    acme("one");
    const built = await build(workspace("one"));
    const unpacked = path.join(dir, "unpacked");
    for (const [name, { content }] of await entriesOf(built)) {
      fs.mkdirSync(path.join(unpacked, path.dirname(name)), { recursive: true });
      fs.writeFileSync(path.join(unpacked, name), content);
    }
    fs.renameSync(path.join(dir, "one"), path.join(dir, "gone"));
    const kernel = new Kernel({ sources: [new LocalFileSource()] });
    await kernel.load(path.join(unpacked, "app/_/_/telo.yaml"), { cacheDir: path.join(dir, "cache") });
    await kernel.start();
    expect(kernel.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(dir, "hello.txt"), "utf8")).toBe("...hello");
  });

  it("leaves a file a pinned source fetches to whoever prepares it", async () => {
    const sha256 = createHash("sha256").update("staged\n").digest("hex");
    acme(
      "one",
      `sources:
  data:
    version: 1.0.0
    purl: pkg:generic/data
    url: https://staging.invalid/data-{version}.tgz
    archive: tar.gz
    notices: [./assets/NOTICE]
    entries:
      ./assets/NOTICE: { upstream: x, member: package/notice, sha256: "${sha256}", executable: false }
`,
    );
    write("one/apps/shop/acme/assets/NOTICE", "staged\n");
    const built = await build(workspace("one"));
    expect(built.ok).toBe(true);
    expect([...(await entriesOf(built)).keys()]).not.toContain("app/_/_/acme/assets/NOTICE");
  });

  it.skipIf(process.platform === "win32")("stores a link inside its module as what it leads to, and refuses one leaving it", async () => {
    acme("one");
    const manifest = workspace("one");
    fs.symlinkSync("index.html", path.join(dir, "one/apps/shop/public/home.html"));
    fs.mkdirSync(path.join(dir, "one/apps/shop/other"));
    fs.writeFileSync(path.join(dir, "one/apps/shop/other/deep.txt"), "deep\n");
    fs.symlinkSync("../other", path.join(dir, "one/apps/shop/public/linked"));
    const built = await build(manifest);
    const entries = await entriesOf(built);
    expect(entries.get("app/_/_/public/home.html")!.content.toString()).toBe("page\n");
    expect(entries.get("app/_/_/public/linked/deep.txt")!.content.toString()).toBe("deep\n");
    // A path beyond a link is no file of the author's: the link and what it leads to are.
    expect(built.sources).toContain(path.join(dir, "one/apps/shop/public/linked"));
    expect(built.sources).toContain(path.join(dir, "one/apps/shop/other/deep.txt"));
    expect(built.sources).not.toContain(path.join(dir, "one/apps/shop/public/linked/deep.txt"));

    fs.symlinkSync("../../../libs/greet/telo.yaml", path.join(dir, "one/apps/shop/public/out.txt"));
    const refused = await build(manifest);
    expect(refused).toMatchObject({ ok: false, archive: null });
    expect(refused.diagnostics.map((d) => d.message).join("\n")).toContain("'public/out.txt' is a symbolic link that leaves its module");
  });

  it("carries the mode git records where files have no executable bit", () => {
    const repository = path.join(dir, "repo");
    const script = write("repo/bin/run.sh", "#!/bin/sh\n");
    const plain = write("repo/bin/plain.sh", "#!/bin/sh\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, stdio: "ignore" });
    git("init");
    git("add", ".");
    git("update-index", "--chmod=+x", "bin/run.sh");
    const untracked = write("repo/bin/untracked.sh", "#!/bin/sh\n");
    const isExecutable = executableBit("win32");
    expect([script, plain, untracked].map(isExecutable)).toEqual([true, false, false]);
  });
});

describe("an application that cannot be deployed", () => {
  const refusals = (document: DeployBuildDocument) => document.refusals.map((refusal) => refusal.code);

  it("is refused for an error of its check, with nothing packed", async () => {
    const manifest = write("app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\ntargets: [!ref nothing]\n");
    const refused = await build(manifest);
    expect(refused).toMatchObject({ ok: false, archive: null, application: { name: "App" } });
    expect(refused.diagnostics).toContainEqual(expect.objectContaining({ severity: "error", code: expect.any(String) }));
  });

  it("is refused for an error in an application it runs", async () => {
    acme("one");
    const manifest = workspace("one");
    write("one/apps/shop/child/telo.yaml", "kind: Telo.Application\nmetadata: { name: Child }\ntargets: [!ref nothing]\n");
    const refused = await build(manifest);
    expect(refused).toMatchObject({ ok: false, archive: null });
    expect(refused.diagnostics.map((d) => path.basename(path.dirname(d.file)))).toContain("child");
  });

  it("is refused past the archive's bounds", async () => {
    const manifest = write("app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\n");
    const refused = await build(manifest, { bounds: { maxUnpackedBytes: 10 } });
    expect(refused).toMatchObject({ ok: false, archive: null });
    expect(refusals(refused)).toEqual(["ERR_DEPLOY_SOURCE_TOO_LARGE"]);
  });

  it("is refused for a remote import with no pin, naming it", async () => {
    const server = http.createServer((_, res) =>
      res.end("kind: Telo.Library\nmetadata: { name: Remote, version: 1.0.0, license: MIT }\n"),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const source = `http://127.0.0.1:${(server.address() as AddressInfo).port}/telo.yaml`;
      const refused = await build(
        write("app/telo.yaml", `kind: Telo.Application\nmetadata: { name: App }\nimports: { Remote: "${source}" }\n`),
      );
      expect(refused).toMatchObject({ ok: false, archive: null });
      expect(refused.refusals).toEqual([
        expect.objectContaining({ code: "ERR_DEPLOY_IMPORT_UNPINNED", details: expect.objectContaining({ alias: "Remote", source }) }),
      ]);
    } finally {
      server.close();
    }
  });

  it("is refused for a kind only a package manager delivers, once it declares one", async () => {
    write(
      "lib/telo.yaml",
      `kind: Telo.Library
metadata: { name: Lib, version: 1.0.0, license: MIT }
exports: { kinds: [Task] }
---
kind: Telo.Definition
metadata: { name: Task }
capability: Telo.Runnable
controllers: ["pkg:npm/acme-task@1.0.0#Task"]
schema: { type: object, additionalProperties: false }
`,
    );
    const app = (body: string) =>
      write("app/telo.yaml", `kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n${body}`);
    expect((await build(app(""))).ok).toBe(true);
    const refused = await build(app("targets: [!ref task]\n---\nkind: Lib.Task\nmetadata: { name: task }\n"));
    expect(refused).toMatchObject({ ok: false, archive: null });
    expect(refused.refusals).toEqual([
      expect.objectContaining({ code: "ERR_DEPLOY_CONTROLLER_NOT_PORTABLE", details: expect.objectContaining({ kind: "Task", module: "Lib" }) }),
    ]);
  }, 60_000);

  it("is refused for naming a file that is never deployed", async () => {
    acme("one");
    const manifest = workspace("one");
    fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace("!module-path ./public", "!module-path ./.envfixture"));
    const refused = await build(manifest);
    expect(refused).toMatchObject({ ok: false, archive: null });
    expect(refused.diagnostics.map((d) => d.message).join("\n")).toContain("never deployed: it is an env file");
  });
});
