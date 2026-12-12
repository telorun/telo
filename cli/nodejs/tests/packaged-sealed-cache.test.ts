import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { OciTransport, writeOriginDigests } from "@telorun/kernel";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unpackPayload } from "../src/package/app-payload.js";
import { encodeTrailer, payloadDigest } from "../src/package/app-trailer.js";
import { buildAppPayload } from "../src/package/build-app-payload.js";

/**
 * A packaged executable's payload is a sealed cache: reading the binary serves
 * every module the payload holds as it is — a mutable tag included — with no
 * request, removes nothing and writes nothing, and a start afterwards still
 * boots from it alone.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CLI = path.join(ROOT, "cli/nodejs/bin/telo.ts");
const SHIPPED_FIXTURE = path.join(ROOT, "cli/nodejs/tests/__fixtures__/sealed-payload");
/** The fixture's registry name, written as the fake registry's `host:port` in the test's copy. */
const FIXTURE_REGISTRY = "registry.test";
/** The test's copy of the fixture, naming the fake registry. */
let FIXTURE = "";
/** The fake registry's `host:port`, known once it is started. */
let REGISTRY_HOST = "";
const libraryRef = () => `oci://${REGISTRY_HOST}/acme/greetings@1.0.0`;
/** Where a copy of the library is cached: its OCI manifest digest names the directory. */
const libraryCachePath = (digest: string) => [
  "manifests",
  "oci",
  REGISTRY_HOST.replaceAll(":", "%3A"),
  "acme",
  "greetings",
  `sha256-${digest.replace(/^sha256:/, "")}`,
  "telo.yaml",
];
const VIA_CMD = process.platform === "win32";
const quote = (arg: string) => (VIA_CMD ? `"${arg}"` : arg);
const execFileAsync = promisify(execFile);

let dir: string;
let executable: string;
let unpackedTree: string;
let sealedCacheDigest: string;
let libraryDigest: string;
let registry: InMemoryRegistry;
/** Requests the registry has received so far: a command reading the sealed cache must add none. */
let requestsBefore = 0;
const requestsSince = () => registry.requests.length - requestsBefore;
const markRequests = () => (requestsBefore = registry.requests.length);
let childEnv: NodeJS.ProcessEnv;

async function runCli(
  args: string[],
  env: NodeJS.ProcessEnv = childEnv,
): Promise<{ stdout: string; stderr: string; status: number }> {
  try {
    const { stdout, stderr } = await execFileAsync("bun", [CLI, ...args].map(quote), {
      cwd: dir,
      encoding: "utf8",
      shell: VIA_CMD,
      env,
    });
    return { stdout, stderr, status: 0 };
  } catch (err: any) {
    return { stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? ""), status: err.code ?? 1 };
  }
}

/** Every file and link beneath `root`, by relative path, with its contents. */
function treeDigest(root: string): string {
  const hash = createHash("sha256");
  const walk = (rel: string): void => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.isSymbolicLink()) hash.update(`${child}\0link:${fs.readlinkSync(path.join(root, child))}\n`);
      else hash.update(`${child}\0${createHash("sha256").update(fs.readFileSync(path.join(root, child))).digest("hex")}\n`);
    }
  };
  walk("");
  return hash.digest("hex");
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-sealed-payload-"));
  registry = await startInMemoryRegistry();
  REGISTRY_HOST = registry.host;
  FIXTURE = path.join(dir, "fixture");
  fs.cpSync(SHIPPED_FIXTURE, FIXTURE, { recursive: true });
  const ordersManifest = path.join(FIXTURE, "orders", "telo.yaml");
  fs.writeFileSync(ordersManifest, fs.readFileSync(ordersManifest, "utf8").replaceAll(FIXTURE_REGISTRY, REGISTRY_HOST));

  // Packaged while the registry serves the library under its tag; the registry stays up and
  // counts what reaches it, so what the payload's cache serves is shown by no request.
  const library = fs.readFileSync(path.join(FIXTURE, "greetings.yaml"), "utf8");
  const published = await new OciTransport().publish(`oci://${REGISTRY_HOST}/acme/greetings`, {
    manifest: library,
    layers: [],
  });
  libraryDigest = published.digest!;
  const { payload, index } = await buildAppPayload({
    manifestPath: path.join(FIXTURE, "orders"),
    platform: { os: "linux", arch: "amd64", libc: "gnu", abi: "node-137" },
    report: () => {},
  });

  executable = path.join(dir, "orders");
  fs.writeFileSync(executable, Buffer.concat([Buffer.alloc(64, 1), payload, encodeTrailer(payload)]));
  unpackedTree = path.join(dir, "apps-root", "apps", `${index.app.name}-${payloadDigest(payload).slice(0, 16)}`);

  const pristine = path.join(dir, "pristine");
  await unpackPayload(payload, pristine);
  expect(fs.existsSync(path.join(pristine, "cache", ...libraryCachePath(libraryDigest)))).toBe(true);
  expect(fs.readdirSync(path.join(pristine, "cache", "manifests", "index"))).toHaveLength(1);
  sealedCacheDigest = treeDigest(path.join(pristine, "cache"));

  // The child finds no Docker credentials, whatever the machine running the test holds.
  childEnv = { ...process.env, TELO_APP_DIR: path.join(dir, "apps-root"), DOCKER_CONFIG: path.join(dir, "no-docker-config") };
  for (const key of ["TELO_CACHE_DIR", "TELO_APP_CLI", "GREETING"]) delete childEnv[key];
}, 60_000);

afterAll(async () => {
  await registry?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a packaged executable's sealed cache", () => {
  it("is read as it is by every command that reads the binary: no request, nothing removed or written, and the start boots offline", async () => {
    // The registry sees the request a read of this tag makes where no cache holds it.
    const empty = path.join(dir, "empty-cache");
    fs.mkdirSync(empty);
    markRequests();
    const unsealed = await runCli(["describe", path.join(FIXTURE, "orders")], { ...childEnv, TELO_CACHE_DIR: empty });
    expect(unsealed.status, unsealed.stderr).toBe(0);
    expect(requestsSince()).toBeGreaterThan(0);
    markRequests();

    for (const command of [["check"], ["describe"], ["needs", "report"], ["env", "template"], ["cel", "functions"]]) {
      const result = await runCli([...command, executable]);
      expect(result.status, `${command.join(" ")}: ${result.stderr}`).toBe(0);
    }
    expect(requestsSince()).toBe(0);
    expect(treeDigest(path.join(unpackedTree, "cache"))).toBe(sealedCacheDigest);

    const start = await runCli(["run", executable]);
    expect(start.status, start.stderr).toBe(0);
    expect(requestsSince()).toBe(0);
  }, 120_000);

  it("judges the binary against its own payload's copy, beside a path whose cache holds another build of the tag", async () => {
    // `other` pins its own copy of the same tag, so nothing in this check
    // reaches the registry.
    const other = path.join(dir, "other");
    const otherLibrary = fs.readFileSync(path.join(FIXTURE, "other-greetings.yaml"));
    const pin = `sha256-${createHash("sha256").update(otherLibrary).digest("base64url")}`;
    const otherDigest = `sha256:${createHash("sha256").update(otherLibrary).digest("hex")}`;
    const otherManifests = path.join(other, ".telo", "cache", "manifests");
    const otherPath = path.join(other, ".telo", "cache", ...libraryCachePath(otherDigest));
    fs.mkdirSync(path.dirname(otherPath), { recursive: true });
    fs.writeFileSync(otherPath, otherLibrary);
    await writeOriginDigests(otherManifests, new Map([[libraryRef(), otherDigest]]));
    fs.writeFileSync(
      path.join(other, "telo.yaml"),
      [
        "kind: Telo.Application",
        "metadata:",
        "  name: Other",
        "  version: 1.0.0",
        "imports:",
        `  Greetings: ${libraryRef()}#${pin}`,
        "---",
        "kind: Greetings.Greeting",
        "metadata:",
        "  name: Salute",
        "salutation: hi",
        "",
      ].join("\n"),
    );

    markRequests();
    const result = await runCli(["check", "-o", "json", other, executable]);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, errorCount: 0 });
    expect(requestsSince()).toBe(0);
  }, 60_000);
});
