import { makeTarGz } from "@telorun/kernel";
import {
  EMBEDDED_ROOTS,
  generateKeyPair,
  payloadDigest,
  serializeEnvelope,
  signRelease,
  signReleaseKeys,
  statedKeysVersion,
  type DsseEnvelope,
  type Ed25519KeyPair,
  type ReleaseFile,
  type ReleasePayload,
} from "@telorun/release-signature";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { userReleaseKeys } from "../src/deploy/accepted-release-keys.js";
import { buildWithRelease, selfInvocation, type BuildWithReleaseOptions } from "../src/deploy/build-with-release.js";
import { negotiateContract, obtainRelease, type ObtainReleaseOptions } from "../src/deploy/obtain-release.js";
import { githubReleases, mirroredReleases } from "../src/deploy/release-places.js";
import { DeployReleaseError } from "../src/deploy/release-unavailable.js";

/**
 * Another release of telo, obtained verified and run: what is accepted from where, and what a build
 * by it answers.
 */

const VERSION = "0.150.0";
const TARGET = "linux-amd64-gnu";
const GITHUB = "https://github.test/releases";

let dir: string;
let root: Ed25519KeyPair;
let release: Ed25519KeyPair;
let requests: string[];

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-release-")));
  root = generateKeyPair();
  release = generateKeyPair();
  requests = [];
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const signer = ({ keyid, privateKey }: Ed25519KeyPair) => ({ keyid, privateKey });

const publicHalf = ({ keyid, publicKey }: Ed25519KeyPair) => ({ keyid, publicKey });

/** A keys envelope signed by the root: the release key, open, unless `keys` says otherwise. */
function keysOf(version: number, keys: { keyid: string; publicKey: string; releases?: string[] }[] = [publicHalf(release)]): DsseEnvelope {
  return signReleaseKeys({ version, keys }, signer(root));
}

/** What this build embeds: the set of a release made before any of the test's. */
const trust = () => ({ roots: [publicHalf(root)], embedded: keysOf(1) });

interface Published {
  envelopes: { release: string; keys: string };
  files: Map<string, Uint8Array>;
}

/** A signed release `version` whose program is `program`. */
async function publish(
  program: string,
  options: { version?: string; target?: string; contracts?: number[]; keys?: DsseEnvelope; signedBy?: Ed25519KeyPair } = {},
): Promise<Published> {
  const { version = VERSION, target = TARGET, contracts = [1], keys = keysOf(1), signedBy = release } = options;
  const name = `telo-${version}-${target}.tar.gz`;
  const archive = new Uint8Array(
    await makeTarGz([{ name: `telo-${version}-${target}/telo`, content: program, executable: true }]),
  );
  const [os, arch, libc] = target.split("-") as [string, string, string | undefined];
  const files: ReleaseFile[] = [{ name, role: "cli", os, arch, libc: libc ?? null, bytes: archive.length, sha256: sha256(archive) }];
  const payload: ReleasePayload = {
    release: 2,
    product: "telo",
    version,
    publishedAt: "2026-12-01T00:00:00Z",
    images: [],
    files,
    contracts: { deploy: contracts },
  };
  return {
    envelopes: {
      release: serializeEnvelope(signRelease(payload, signer(signedBy), { roots: [publicHalf(root)], keys: keysOf(1, [publicHalf(signedBy)]) })),
      keys: serializeEnvelope(keys),
    },
    files: new Map([[name, archive]]),
  };
}

/** GitHub's release assets, as published. */
function github(published: Published | undefined, extra: Record<string, Uint8Array | string> = {}): typeof fetch {
  return async (input) => {
    const url = String(input);
    requests.push(url);
    const name = url.slice(url.lastIndexOf("/") + 1);
    const body =
      extra[name] ??
      (name === "release.dsse.json" ? published?.envelopes.release : undefined) ??
      (name === "release-keys.dsse.json" ? published?.envelopes.keys : undefined) ??
      published?.files.get(name);
    return body === undefined ? new Response("", { status: 404 }) : new Response(body as BodyInit);
  };
}

/** A control plane's `/v2`, serving the release as its OCI artifact to a holder of the token. */
function mirrorOf(published: Published | undefined, alter: (bytes: Uint8Array) => Uint8Array = (bytes) => bytes): typeof fetch {
  const blobs = new Map<string, Uint8Array>();
  const layer = (bytes: Uint8Array) => {
    blobs.set(`sha256:${sha256(bytes)}`, bytes);
    return { mediaType: "application/octet-stream", digest: `sha256:${sha256(bytes)}`, size: bytes.length };
  };
  const layers = published
    ? [published.envelopes.release, published.envelopes.keys].map((text) => layer(Buffer.from(text))).concat([...published.files.values()].map(layer))
    : [];
  const manifest = JSON.stringify({
    schemaVersion: 2,
    artifactType: "application/vnd.telo.release.v1+json",
    config: { mediaType: "application/vnd.oci.empty.v1+json", digest: "sha256:" + "0".repeat(64), size: 2 },
    layers,
  });
  return async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.href);
    if (new Headers(init?.headers).get("authorization") !== "Bearer tdt_x") return new Response("", { status: 401 });
    if (url.searchParams.get("ns") !== "ghcr.io" || !published) return new Response("", { status: 404 });
    if (url.pathname === `/v2/telorun/releases/telo/manifests/${VERSION}`) return new Response(manifest);
    const blob = blobs.get(url.pathname.slice(url.pathname.lastIndexOf("/") + 1));
    return blob ? new Response(alter(blob) as BodyInit) : new Response("", { status: 404 });
  };
}

const mirror = (serves: typeof fetch) => ({
  url: "https://control.test/acme",
  headers: () => ({ authorization: "Bearer tdt_x" }),
  fetch: serves,
});

function obtain(rest: Partial<ObtainReleaseOptions> = {}): ReturnType<typeof obtainRelease> {
  return obtainRelease({
    version: VERSION,
    cacheRoot: path.join(dir, "cache"),
    target: TARGET,
    acceptedKeys: userReleaseKeys(path.join(dir, "user")),
    trust: trust(),
    ...rest,
  });
}

const failure = (work: Promise<unknown>): Promise<DeployReleaseError> =>
  work.then(
    () => Promise.reject(new Error("it was obtained")),
    (err) => {
      if (!(err instanceof DeployReleaseError)) throw err;
      return err;
    },
  );

describe("a telo release", () => {
  it("comes from the first place that answers, and from the cache afterwards", async () => {
    const published = await publish("the program");
    const places = [mirroredReleases(mirror(mirrorOf(published))), githubReleases(GITHUB, github(published))];
    const obtained = await obtain({ places });
    expect(fs.readFileSync(obtained.command, "utf8")).toBe("the program");
    expect(obtained).toMatchObject({ contract: 1, args: [], command: path.join(dir, "cache", VERSION, `telo-${TARGET}`) });
    expect(requests.filter((url) => url.startsWith(GITHUB))).toEqual([]);

    const before = requests.length;
    expect(await obtain({ places })).toEqual(obtained);
    expect(requests).toHaveLength(before);
  });

  it("is fetched again once its cached bytes changed, or were kept with no signature", async () => {
    const published = await publish("the program");
    const places = [githubReleases(GITHUB, github(published))];
    const binary = path.join(dir, "cache", VERSION, `telo-${TARGET}`);
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, "kept by telo package");
    fs.writeFileSync(`${binary}.sha256`, sha256(Buffer.from("kept by telo package")));
    await obtain({ places });
    expect(fs.readFileSync(binary, "utf8")).toBe("the program");

    fs.writeFileSync(binary, "altered");
    await obtain({ places });
    expect(fs.readFileSync(binary, "utf8")).toBe("the program");
  });

  it.each([
    ["a file altered by the place serving it", async () => mirrorOf(await publish("the program"), (bytes) => (bytes[0] === 0x1f ? Buffer.from("altered") : bytes))],
    ["a release signed by a key no keys file lists", async () => mirrorOf(await publish("the program", { signedBy: generateKeyPair() }))],
  ])("is refused for %s, and no other place is asked", async (_, serving) => {
    const refused = await failure(
      obtain({ places: [mirroredReleases(mirror(await serving())), githubReleases(GITHUB, github(await publish("the program")))] }),
    );
    expect(refused.code).toBe("release_signature_invalid");
    expect(requests.filter((url) => url.startsWith(GITHUB))).toEqual([]);
    expect(fs.existsSync(path.join(dir, "cache", VERSION))).toBe(false);
  });

  const user = () => userReleaseKeys(path.join(dir, "user"));
  const rotated = (...closedOver: Published[]) => {
    const digests = closedOver.map(({ envelopes }) => payloadDigest(JSON.parse(envelopes.release) as DsseEnvelope));
    return keysOf(2, [publicHalf(generateKeyPair()), ...(digests.length > 0 ? [{ ...publicHalf(release), releases: digests }] : [])]);
  };

  it("signed by a key closed since is still obtained and still cached when that key lists it, and no other release is", async () => {
    const published = await publish("the program");
    await user().accept(rotated(published));
    const places = [githubReleases(GITHUB, github(published))];
    await obtain({ places });
    const before = requests.length;
    await obtain({ places });
    expect(requests).toHaveLength(before);

    const second = [githubReleases(GITHUB, github(await publish("another payload for the same version")))];
    const refused = await failure(obtain({ places: second, cacheRoot: path.join(dir, "another") }));
    expect(refused).toMatchObject({ code: "release_signature_invalid", message: expect.stringContaining(`${release.keyid} (closed`) });
  });

  it("teaches the user's CLI the keys it carries, refused or not, and its cached copy is judged by them", async () => {
    const published = await publish("the program");
    await obtain({ places: [githubReleases(GITHUB, github(published))] });
    const carrying = await publish("refused", { keys: rotated(), signedBy: generateKeyPair() });
    expect((await failure(obtain({ places: [githubReleases(GITHUB, github(carrying))], cacheRoot: path.join(dir, "another") }))).code).toBe("release_signature_invalid");
    expect(statedKeysVersion((await user().read())!)).toBe(2);
    expect(statedKeysVersion(fs.readFileSync(path.join(dir, "user", "release-keys.dsse.json"), "utf8"))).toBe(2);

    // A lower one never replaces it.
    await user().accept(keysOf(1));
    expect(statedKeysVersion((await user().read())!)).toBe(2);
    expect((await failure(obtain({ places: [githubReleases(GITHUB, github(undefined))] }))).code).toBe("telo_release_unavailable");
  });

  it("is refused, asking no place, when the keys accepted once are above what this build can verify", async () => {
    const other = generateKeyPair();
    await user().accept(signReleaseKeys({ version: 2, keys: [publicHalf(release)] }, signer(other)));
    const refused = await failure(obtain({ places: [githubReleases(GITHUB, github(await publish("the program")))] }));
    expect(refused).toMatchObject({ code: "release_signature_invalid", message: expect.stringContaining("too old for the release keys") });
    expect(requests).toEqual([]);
  });

  it("is unavailable naming every place asked", async () => {
    const unreachable: typeof fetch = async () => {
      throw new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") });
    };
    const refused = await failure(
      obtain({ places: [mirroredReleases(mirror(mirrorOf(undefined))), githubReleases(GITHUB, unreachable)] }),
    );
    expect(refused.code).toBe("telo_release_unavailable");
    expect(refused.details.places).toEqual([
      { place: "https://control.test/v2/telorun/releases/telo", reason: expect.stringContaining("404") },
      { place: GITHUB, reason: expect.stringContaining("ECONNREFUSED") },
    ]);
  });

  it("is unsupported when it predates signing, or names no exact release", async () => {
    const unsigned = await failure(obtain({ places: [githubReleases(GITHUB, github(undefined, { "checksums.txt": "x" }))] }));
    expect(unsigned.code).toBe("telo_version_unsupported");
    expect(unsigned.details.lowestSupported).toMatch(/^\d+\.\d+\.\d+$/);
    for (const version of ["0.150.0+unreleased", "latest", "../0.150.0"]) {
      expect((await failure(obtain({ version, places: [] }))).code).toBe("telo_version_unsupported");
    }
    expect((await failure(obtain({ version: "0.150.0+unreleased", places: [] }))).message).toBe(
      "telo 0.150.0+unreleased is another build's unreleased identity, which only that build can deploy on. Pass --telo <version> to deploy on a release.",
    );
  });

  it("speaks the highest contract both know, else says which side is too old", () => {
    const offering = (deploy: number[]) => ({ version: VERSION, contracts: { deploy } }) as ReleasePayload;
    expect(negotiateContract(offering([1, 2, 3]), [1, 2])).toBe(2);
    expect(() => negotiateContract(offering([3, 4]), [1, 2])).toThrow(/Upgrade this telo/);
    expect(() => negotiateContract(offering([1]), [2, 3])).toThrow(/lowest supported version/);
  });

  it("is verified against the embedded roots and keys unless a caller supplies its own", async () => {
    const refused = await failure(obtain({ trust: undefined, places: [githubReleases(GITHUB, github(await publish("the program")))] }));
    expect(EMBEDDED_ROOTS.length).toBeGreaterThan(0);
    expect(refused.code).toBe("release_signature_invalid");
  });
});

describe.skipIf(process.platform === "win32")("a build by another release", () => {
  /** A program that is a release's CLI: it writes what `answer` says, having seen its arguments and environment. */
  const program = (answer: string) => `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
const output = args[args.indexOf("--output") + 1];
const seen = { args, env: Object.keys(process.env).filter((name) => name.startsWith("TELO_")) };
const document = (rest) => ({ contract: Number(args[args.indexOf("--contract") + 1]), telo: "${VERSION}", ok: true, diagnostics: [], refusals: [], archive: null,
  application: { name: "Seen" }, inputs: null, needs: null, sources: [], seen, future: true, ...rest });
process.stderr.write("progress\\n");
${answer}
`;
  const ANSWERS = `const file = path.join(output, "application.tar.gz");
fs.writeFileSync(file, "archive");
process.stdout.write(JSON.stringify(document({ archive: { file, digest: "sha256:x", bytes: 7, unpackedBytes: 7, files: 1 } })));`;

  async function build(answer: string, { publishContracts, ...rest }: Partial<BuildWithReleaseOptions> & { publishContracts?: number[] } = {}) {
    const published = await publish(program(answer), publishContracts ? { contracts: publishContracts } : {});
    const output = path.join(dir, "out");
    fs.mkdirSync(output, { recursive: true });
    return buildWithRelease({
      manifest: "/work/app/telo.yaml",
      telo: VERSION,
      output,
      obtain: {
        places: [githubReleases(GITHUB, github(published))],
        cacheRoot: path.join(dir, "cache"),
        target: TARGET,
        acceptedKeys: userReleaseKeys(path.join(dir, "user")),
        trust: trust(),
      },
      ...rest,
    });
  }

  it("answers its document and archive, asked by the contract with nothing of the CLI's environment", async () => {
    const added = ["TELO_DEPLOY_TOKEN", "TELO_HOST_STATE_DIR", "TELO_NEED_X__URL", "TELO_OCI_MIRRORS"];
    for (const name of added) process.env[name] = "x";
    const progress: string[] = [];
    try {
      const built = await build(ANSWERS, { report: (line) => progress.push(line) });
      expect(built).toMatchObject({ contract: 1, archive: path.join(dir, "out", "application.tar.gz"), document: { telo: VERSION, application: { name: "Seen" } } });
      const { seen } = built.document as unknown as { seen: { args: string[]; env: string[] } };
      expect(seen.args).toEqual(["deploy", "build", "/work/app/telo.yaml", "--contract", "1", "--output", path.join(dir, "out")]);
      expect(seen.env.filter((name) => added.includes(name))).toEqual(["TELO_OCI_MIRRORS"]);
      expect(progress).toContain("progress");
    } finally {
      for (const name of added) delete process.env[name];
    }
  });

  it("passes generation 2 the root of its tree: the workspace's, else the manifest's directory", async () => {
    const seenBy = async (manifest: string) => {
      const built = await build(ANSWERS, { manifest, publishContracts: [1, 2] });
      return (built.document as unknown as { seen: { args: string[] } }).seen.args;
    };
    fs.mkdirSync(path.join(dir, "ws/apps"), { recursive: true });
    fs.writeFileSync(path.join(dir, "ws/telo-workspace.yaml"), "telo: 0.143.0\n");
    fs.mkdirSync(path.join(dir, "bare/apps"), { recursive: true });
    for (const [manifest, root] of [[path.join(dir, "ws/apps/telo.yaml"), path.join(dir, "ws")], [path.join(dir, "bare/apps/telo.yaml"), path.join(dir, "bare/apps")]]) {
      const args = await seenBy(manifest!);
      expect(args.slice(args.indexOf("--contract"), args.indexOf("--output"))).toEqual(["--contract", "2", "--root", root]);
    }
  });

  it("answers a refusal with no archive", async () => {
    const built = await build(`process.stdout.write(JSON.stringify(document({ ok: false, refusals: [{ code: "ERR_DEPLOY_IMPORT_UNPINNED", message: "m" }] }))); process.exitCode = 1;`);
    expect(built.archive).toBeNull();
    expect(built.document.refusals.map((refusal) => refusal.code)).toEqual(["ERR_DEPLOY_IMPORT_UNPINNED"]);
  });

  it.each([
    ["a status that contradicts it", `${ANSWERS} process.exitCode = 1;`, /another shape/],
    ["no document", `process.exitCode = 3;`, /no deploy document/],
    ["a refused invocation", `process.exitCode = 2;`, /refused to be asked/],
    ["an archive outside its output", `process.stdout.write(JSON.stringify(document({ archive: { file: "/etc/hosts", digest: "sha256:x" } })));`, /not a file of/],
  ])("fails for %s", async (_, answer, message) => {
    await expect(build(answer)).rejects.toThrow(message);
  });

  it("runs this telo again when it is that release, and never when it is an unreleased build", async () => {
    const own = path.join(dir, "own.cjs");
    fs.writeFileSync(own, program(ANSWERS));
    const running = (version: string) => ({ version, invocation: () => ({ command: process.execPath, args: [own] }) });
    await build(ANSWERS, { running: running(VERSION) });
    expect(requests).toEqual([]);
    fs.rmSync(path.join(dir, "out"), { recursive: true });
    await build(ANSWERS, { running: running(`${VERSION}+unreleased`) });
    expect(requests.length).toBeGreaterThan(0);
  });

  it("starts a script install's own program", () => {
    const { command, args } = selfInvocation();
    expect(command).toBe(process.execPath);
    expect(args).toEqual([path.join(path.dirname(import.meta.dirname), "bin", "telo.mjs")]);
  });
});
