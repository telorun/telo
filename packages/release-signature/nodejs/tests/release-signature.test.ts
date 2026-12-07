import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EMBEDDED_RELEASE_KEYS,
  EMBEDDED_ROOTS,
  EMBEDDED_ROOTS_ARE_TEST_ROOTS,
  ReleaseSignatureError,
  compareSemver,
  currentReleaseKeys,
  checkReleaseFile,
  decideVersion,
  pae,
  payloadDigest,
  serializeEnvelope,
  signRelease,
  signReleaseKeys,
  signedRelease,
  statedKeysVersion,
  validateReleasePayload,
  verifyRelease,
  type ReleasePayload,
} from "../src/index.js";
import { testKey } from "./test-keys.js";

interface Row {
  name: string;
  roots: { keyid: string; publicKey: string }[];
  embedded: object;
  accepted: object | null;
  attached: object | null;
  release: object;
  expected: { product: "telo" | "control-plane"; version: string };
  expect: { ok?: true; keysVersion?: number; signedBy?: string; code?: string; learned: number | null };
}
const vectors = JSON.parse(readFileSync(new URL("../../conformance/vectors.json", import.meta.url), "utf8")) as {
  rfc8032: { name: string; secret: string; publicKey: string; message: string; signature: string }[];
  pae: { payloadType: string; payload: string; pae: string }[];
  verify: Row[];
  versions: { running: string | null; candidate: string; expect: "newer" | "same" | "release_older" }[];
  payloads: { name: string; payload: unknown; expected: { files?: unknown[]; code?: string } }[];
};

describe("reference vectors", () => {
  it.each(vectors.rfc8032)("$name: Node's Ed25519 reproduces the RFC 8032 signature", ({ secret, publicKey, message, signature }) => {
    const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(secret, "hex")]), format: "der", type: "pkcs8" });
    expect(createPublicKey(key).export({ format: "der", type: "spki" }).subarray(12).toString("hex")).toBe(publicKey);
    expect(sign(null, Buffer.from(message, "hex"), key).toString("hex")).toBe(signature);
  });

  it.each(vectors.pae)("PAE of $payloadType", ({ payloadType, payload, pae: expected }) => {
    expect(Buffer.from(pae(payloadType, Buffer.from(payload))).toString()).toBe(expected);
  });
});

describe("verification vectors", () => {
  it.each(vectors.verify)("$name", (row) => {
    let learned: number | null = null;
    const attempt = () => {
      const keys = currentReleaseKeys({
        embedded: row.embedded,
        roots: row.roots,
        ...(row.accepted === null ? {} : { accepted: row.accepted }),
        ...(row.attached === null ? {} : { attached: row.attached }),
      });
      learned = keys.learned === null ? null : statedKeysVersion(keys.learned);
      return verifyRelease({ keys, release: row.release, expected: row.expected });
    };
    if (row.expect.ok) {
      const verified = attempt();
      expect(verified.keysVersion).toBe(row.expect.keysVersion);
      expect(verified.signedBy).toBe(row.expect.signedBy);
      expect(verified.release.product).toBe(row.expected.product);
    } else {
      expect(attempt).toThrowError(expect.objectContaining({ code: row.expect.code }));
    }
    expect(learned).toBe(row.expect.learned);
  });

  it.each(vectors.payloads)("payload generations: $name", ({ payload, expected }) => {
    if (expected.code) {
      expect(() => validateReleasePayload(payload)).toThrowError(expect.objectContaining({ code: expected.code }));
    } else {
      expect(validateReleasePayload(payload).files).toEqual(expected.files);
    }
  });

  it.each(vectors.versions)("never backwards: running $running, candidate $candidate", ({ running, candidate, expect: outcome }) => {
    if (outcome === "release_older") {
      expect(() => decideVersion({ running, candidate })).toThrowError(expect.objectContaining({ code: "release_older" }));
    } else {
      expect(decideVersion({ running, candidate })).toBe(outcome);
    }
    if (running !== null) expect(Math.sign(compareSemver(candidate, running))).toBe(outcome === "newer" ? 1 : outcome === "same" ? 0 : -1);
  });
});

describe("signing and rotation with the helpers", () => {
  const root = testKey("root-in-use");
  const release = testKey("release-key");
  const payload: ReleasePayload = {
    release: 1,
    product: "control-plane",
    version: "1.2.3",
    publishedAt: "2026-12-01T00:00:00Z",
    images: [],
    files: [{ name: "compose.yaml", role: "compose", bytes: 3, sha256: "5e8b8f6a1d0f6a3f3c3d0d6c8d4a3f8b0f0e6a4b6c4c0d6e9d8e7f6a5b4c3d2e" }],
    agentGenerations: [1],
  };

  const roots = [{ keyid: root.keyid, publicKey: root.publicKey }];
  const pub = { keyid: release.keyid, publicKey: release.publicKey };
  const trust = { roots, keys: signReleaseKeys({ version: 1, keys: [pub] }, root) };

  it("a release signed with signRelease verifies after a round trip through the file text", () => {
    const keys = currentReleaseKeys({ attached: serializeEnvelope(trust.keys), embedded: trust.keys, roots });
    const verified = verifyRelease({
      keys,
      release: serializeEnvelope(signRelease(payload, release, trust)),
      expected: { product: "control-plane", version: "1.2.3" },
    });
    expect(verified.release).toEqual(payload);
  });

  it("a key that is closed, unlisted or not the one it names signs nothing", () => {
    const closed = signReleaseKeys({ version: 2, keys: [{ ...pub, releases: [`sha256:${"0".repeat(64)}`] }] }, root);
    expect(() => signRelease(payload, release, { roots, keys: closed })).toThrow(/is closed in the release keys version 2/);
    expect(() => signRelease(payload, testKey("other-key"), trust)).toThrow(/is not listed/);
    expect(() => signRelease(payload, { keyid: release.keyid, privateKey: testKey("other-key").privateKey }, trust)).toThrow(/does not verify/);
  });

  it("the record of a signed release is what closes its key over it, and nothing else signed later", () => {
    const envelope = signRelease(payload, release, trust);
    const record = signedRelease(payload, envelope);
    expect(record).toEqual({ product: "control-plane", version: "1.2.3", keyid: release.keyid, payload: payloadDigest(envelope) });
    const keys = currentReleaseKeys({
      embedded: signReleaseKeys({ version: 2, keys: [{ ...pub, releases: [record.payload] }] }, root),
      roots,
    });
    const expected = { product: "control-plane", version: "1.2.3" } as const;
    expect(verifyRelease({ keys, release: envelope, expected }).signedBy).toBe(release.keyid);
    const forged = signRelease({ ...payload, publishedAt: "2026-12-02T00:00:00Z" }, release, trust);
    expect(() => verifyRelease({ keys, release: forged, expected })).toThrow(
      new RegExp(`${release.keyid} \\(closed, and not for ${payloadDigest(forged)}\\); the release keys version 2 does not trust it`),
    );
  });

  it("a payload that fails its own validation is not signed", () => {
    expect(() => signRelease({ ...payload, agentGenerations: undefined }, release, trust)).toThrowError(ReleaseSignatureError);
  });

  it("checks a fetched file against its signed size and hash", () => {
    const bytes = new TextEncoder().encode("abc");
    const file = { name: "f", role: "x", bytes: 3, sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" };
    expect(() => checkReleaseFile(file, bytes)).not.toThrow();
    expect(() => checkReleaseFile(file, new TextEncoder().encode("abd"))).toThrowError(expect.objectContaining({ code: "release_signature_invalid" }));
    expect(() => checkReleaseFile({ ...file, bytes: 4 }, bytes)).toThrowError(expect.objectContaining({ code: "release_signature_invalid" }));
  });
});

describe("the embedded roots", () => {
  it("are the committed roots, none of them a test root", () => {
    const committed = JSON.parse(readFileSync(new URL("../../release-roots.json", import.meta.url), "utf8"));
    expect(EMBEDDED_ROOTS_ARE_TEST_ROOTS).toBe(false);
    expect(EMBEDDED_ROOTS).toEqual(committed.roots);
    const testIds = ["root-in-use", "root-spare", "release-key", "other-key"].map((name) => testKey(name).keyid);
    expect(EMBEDDED_ROOTS.filter(({ keyid }) => testIds.includes(keyid))).toEqual([]);
  });
});

describe("the test trust a Rust test build embeds", () => {
  it("is the derivable test roots and a keys file the root in use signs, listing the test release key", () => {
    const listed = (label: string) => (({ keyid, publicKey }) => ({ keyid, publicKey }))(testKey(label));
    const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
    expect(JSON.parse(read("test-roots.json"))).toEqual({ testRoots: true, roots: [listed("root-in-use"), listed("root-spare")] });
    const keys = read("test-release-keys.dsse.json");
    expect(keys).toBe(serializeEnvelope(signReleaseKeys({ version: 1, keys: [listed("release-key")] }, testKey("root-in-use"))));
    expect(currentReleaseKeys({ embedded: JSON.parse(keys), roots: [listed("root-in-use")] }).keys.keys).toEqual([listed("release-key")]);
  });
});

describe("the embedded keys", () => {
  it("are the committed file, signed by an embedded root", () => {
    execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/embed.mjs", import.meta.url)), "--check"]);
    expect(currentReleaseKeys().envelope).toEqual(EMBEDDED_RELEASE_KEYS);
  });

  it("change their payload only under a higher version", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-keys-"));
    try {
      const root = testKey("root-in-use");
      const key = testKey("release-key");
      const other = testKey("other-key");
      const file = join(dir, "release-keys.dsse.json");
      const write = (version: number, ...keys: (typeof key)[]) =>
        writeFileSync(file, serializeEnvelope(signReleaseKeys({ version, keys: keys.map(({ keyid, publicKey }) => ({ keyid, publicKey })) }, root)));
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdio: "ignore" });
      mkdirSync(join(dir, "scripts"));
      cpSync(fileURLToPath(new URL("../../scripts/check-release-keys.mjs", import.meta.url)), join(dir, "scripts/check-release-keys.mjs"));
      const check = () => spawnSync(process.execPath, [join(dir, "scripts/check-release-keys.mjs"), "--base", "HEAD"], { encoding: "utf8" });
      git("init");
      git("commit", "--allow-empty", "-m", "empty");
      write(1, key);
      expect(check().status).toBe(0);
      git("add", ".");
      git("commit", "-m", "keys");
      expect(check().status).toBe(0);
      write(1, key, other);
      expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining("takes a higher version") });
      write(2, key, other);
      expect(check().status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the publish guard", () => {
  const source = fileURLToPath(new URL("../../scripts/check-release-roots.mjs", import.meta.url));
  /** Runs the guard beside a roots file flagged `testRoots`, as the package held before the ceremony. */
  const run = (args: string[], env: Record<string, string>, testRoots = true) => {
    const dir = mkdtempSync(join(tmpdir(), "release-roots-"));
    try {
      mkdirSync(join(dir, "scripts"));
      cpSync(source, join(dir, "scripts/check-release-roots.mjs"));
      writeFileSync(join(dir, "release-roots.json"), JSON.stringify({ testRoots, roots: [] }));
      return spawnSync(process.execPath, [join(dir, "scripts/check-release-roots.mjs"), ...args], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("refuses an image build or a publish while the test roots are embedded, saying what to do", () => {
    const direct = run([], {});
    expect(direct.status).toBe(1);
    expect(direct.stderr).toContain("root ceremony");
    expect(run(["--when-publishing"], { npm_command: "publish" }).status).toBe(1);
    expect(run(["--when-publishing"], { TELO_REQUIRE_RELEASE_ROOTS: "1" }).status).toBe(1);
  });

  it("lets the planner's pack and ordinary CI through", () => {
    expect(run(["--when-publishing"], { npm_command: "pack" }).status).toBe(0);
    expect(run(["--when-publishing"], {}).status).toBe(0);
  });

  it("lets a publish through once real roots are embedded", () => {
    expect(run(["--when-publishing"], { npm_command: "publish" }, false).status).toBe(0);
    expect(spawnSync(process.execPath, [source], { encoding: "utf8" }).status).toBe(0);
  });
});
