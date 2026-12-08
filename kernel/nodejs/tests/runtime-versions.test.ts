import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "fs";
import * as os from "os";
import * as path from "path";
import { describe, expect, it, vi } from "vitest";
import {
  CACHE_KEY_PACKAGES,
  checkoutFingerprintOf,
  readCheckoutFingerprint,
  readCacheKeyVersion,
  readKernelVersion,
  readVersion,
  reportUndeterminableVersion,
} from "../src/runtime-versions.js";

/**
 * The rule these caches rest on: a version that cannot be determined is not a
 * version. Keyed on a placeholder every installation agrees on, one version's
 * cache entry is served to another — which is what the string `unknown` did.
 */
describe("runtime versions", () => {
  it("reads an installed dependency's version", () => {
    expect(readVersion("ajv")).toMatch(/^\d+\.\d+\.\d+/);
    expect(readKernelVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("answers undefined rather than a placeholder", () => {
    expect(readVersion("@telorun/not-a-real-package")).toBeUndefined();
  });

  it("reports an undeterminable version once per cache", () => {
    const report = vi.fn();
    reportUndeterminableVersion("a-cache-named-for-this-test", ["pkg-a", "pkg-b"], report);
    reportUndeterminableVersion("a-cache-named-for-this-test", ["pkg-a", "pkg-b"], report);
    expect(report).toHaveBeenCalledTimes(1);
    // The message has to say what stopped working, or a silent slowdown is all
    // the reader gets.
    expect(report.mock.calls[0]![0]).toContain("pkg-a / pkg-b");
    expect(report.mock.calls[0]![0]).toContain("neither read nor written");
  });
});

describe("the cache-key packages", () => {
  it("resolves every package a cache key reads, a dependency's dependency through the package declaring it", () => {
    for (const { name } of CACHE_KEY_PACKAGES) expect(readCacheKeyVersion(name), name).toMatch(/^\d+\.\d+\.\d+/);
    expect(CACHE_KEY_PACKAGES).toContainEqual({ name: "re2js", through: "@telorun/cel" });
  });

  it("refuses a version no cache key is listed for", () => {
    expect(() => readCacheKeyVersion("left-pad")).toThrow("'left-pad' is not a cache-key package");
  });
});

/**
 * A checkout's versions never move while its code does, so a key of versions
 * alone kept serving a verdict the edited analyzer would no longer give.
 */
describe("the checkout fingerprint", () => {
  function packageAt(root: string, name: string, dependencies: Record<string, string> = {}): void {
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name, dependencies }));
    writeFileSync(path.join(root, "src", "index.ts"), "export {};\n");
  }

  it("is present when this kernel runs from its checkout", () => {
    expect(readCheckoutFingerprint()).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when a linked package's code changes, and not otherwise", () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "telo-checkout-"));
    const kernel = path.join(workspace, "kernel");
    const linked = path.join(workspace, "linked");
    packageAt(kernel, "@telorun/kernel", { "@telorun/linked": "workspace:*" });
    packageAt(linked, "@telorun/linked");
    mkdirSync(path.join(kernel, "node_modules", "@telorun"), { recursive: true });
    symlinkSync(linked, path.join(kernel, "node_modules", "@telorun", "linked"));

    const before = checkoutFingerprintOf(kernel);
    expect(checkoutFingerprintOf(kernel)).toBe(before);
    writeFileSync(path.join(linked, "src", "index.ts"), "export const x = 1;\n");
    expect(checkoutFingerprintOf(kernel)).not.toBe(before);

    const edited = checkoutFingerprintOf(kernel);
    const later = new Date(Date.now() + 10_000);
    utimesSync(path.join(linked, "src", "index.ts"), later, later);
    expect(checkoutFingerprintOf(kernel)).not.toBe(edited);
  });

  it("is absent for a package installed under node_modules", () => {
    const installed = path.join(mkdtempSync(path.join(os.tmpdir(), "telo-installed-")), "node_modules", "kernel");
    packageAt(installed, "@telorun/kernel");
    expect(checkoutFingerprintOf(installed)).toBeUndefined();
  });
});
