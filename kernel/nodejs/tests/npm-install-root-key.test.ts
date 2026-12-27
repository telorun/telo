import * as os from "os";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { resolveInstallRoot } from "../src/controller-loaders/npm-install-root.js";

/**
 * The runner directory is keyed by the realm its roots import and by what a native
 * controller build is compiled for. Two runners may share its roots exactly when each
 * can load everything in them, and a cache shared by several runners at once — a host
 * and the containers mounting its workspace — is the normal shape.
 *
 * Tested directly: the other platforms' axes cannot be a public input on this host.
 */
describe("npm install root key", () => {
  const REALM = "0".repeat(32);
  const HOST = { os: "linux", arch: "amd64", libc: "gnu", abi: "node-137" };
  const base = path.join(os.tmpdir(), "ws", ".telo", "cache", "npm");

  it.each([
    ["architecture", { arch: "arm64" }],
    ["C library", { libc: "musl" }],
    ["Node module version", { abi: "node-141" }],
    ["undetermined axis", { abi: undefined }],
  ])("separates two runners differing in one %s", (axis, difference) => {
    expect(resolveInstallRoot(base, REALM, { ...HOST, ...difference })).not.toBe(resolveInstallRoot(base, REALM, HOST));
  });

  it("separates two kernels exporting different surfaces", () => {
    expect(resolveInstallRoot(base, "1".repeat(32), HOST)).not.toBe(resolveInstallRoot(base, REALM, HOST));
  });

  it("names one directory wherever the workspace is mounted or copied", () => {
    const nameAt = (workspace: string) => path.basename(resolveInstallRoot(path.join(workspace, ".telo", "cache", "npm"), REALM, HOST));
    expect(nameAt("/deep/a/b/c/w")).toBe(nameAt("/w"));
  });

  it("puts the root under the base it was given", () => {
    const root = resolveInstallRoot(base, REALM, HOST);
    expect(path.dirname(root)).toBe(base);
    expect(path.basename(root)).toMatch(/^[0-9a-f]{32}$/);
  });
});
