import assert from "node:assert/strict";
import { test } from "node:test";
import { TARGETS, caddyArchives, executableName, releaseUrlOf, renderInstaller, teloArchiveName } from "../studio-server-release.mjs";

test("every target has a pinned Caddy archive, one release of it", () => {
  const pins = caddyArchives();
  assert.equal(pins.size, 6);
  assert.equal(new Set([...pins.values()].map(({ archive }) => archive.tag)).size, 1);
});

test("Caddy pins of two releases are refused", () => {
  const files = {
    "apps/studio-server/upstream-archives.json": JSON.stringify({ archives: [{ role: "caddy", tag: "2.11.9", source: "s", files: [] }] }),
    "apps/agent/upstream-archives.json": JSON.stringify({ archives: [{ role: "deploy-proxy", tag: "2.12.0", source: "s", files: [] }] }),
  };
  assert.throws(() => caddyArchives((file) => files[file]), /pin one release/);
});

test("the files are named by version, system and architecture", () => {
  assert.equal(executableName("0.2.0", { os: "windows", arch: "arm64" }), "telo-studio-server-0.2.0-windows-arm64.exe");
  assert.equal(executableName("0.2.0", { os: "darwin", arch: "amd64" }), "telo-studio-server-0.2.0-darwin-amd64");
  assert.equal(executableName("0.2.0", { os: "linux", arch: "arm64", libc: "musl" }), "telo-studio-server-0.2.0-linux-arm64-musl");
  assert.equal(teloArchiveName("0.144.0", { os: "linux", arch: "arm64", libc: "gnu" }), "telo-0.144.0-linux-arm64-gnu.tar.gz");
  assert.equal(teloArchiveName("0.144.0", { os: "linux", arch: "amd64", libc: "musl" }), "telo-0.144.0-linux-amd64-musl.tar.gz");
  assert.deepEqual(
    TARGETS.map((target) => executableName("1", target)).filter((name) => name.includes("-linux-")),
    ["amd64", "arm64"].flatMap((arch) => ["gnu", "musl"].map((libc) => `telo-studio-server-1-linux-${arch}-${libc}`)),
  );
  assert.equal(teloArchiveName("0.144.0", { os: "windows", arch: "amd64" }), "telo-0.144.0-windows-amd64.zip");
});

test("an installer is rendered with the version and the release's address, and one without a word is refused", () => {
  assert.equal(
    renderInstaller("V='@TELO_STUDIO_SERVER_VERSION@' U='@TELO_STUDIO_SERVER_RELEASE_URL@'", "0.2.0", "studio.sh"),
    `V='0.2.0' U='${releaseUrlOf("0.2.0")}'`,
  );
  assert.equal(releaseUrlOf("0.2.0"), "https://github.com/telorun/telo/releases/download/apps/studio-server@0.2.0");
  assert.throws(() => renderInstaller("nothing", "0.2.0", "studio.sh"), /holds no/);
  assert.throws(() => renderInstaller("@TELO_STUDIO_SERVER_VERSION@", "0.2.0", "studio.sh"), /holds no/);
});
