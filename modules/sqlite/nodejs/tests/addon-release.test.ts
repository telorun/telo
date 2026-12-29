import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));

// The controller bundles better-sqlite3's JavaScript and loads the addon the
// module stages; the two must come from one release.
describe("better-sqlite3", () => {
  it("bundles the JavaScript of the release whose addons the module stages", () => {
    const moduleDoc = parseAllDocuments(readFileSync(join(here, "../../telo.yaml"), "utf8"))[0]!.toJSON();
    const wrapper = JSON.parse(
      readFileSync(join(here, "../node_modules/better-sqlite3/package.json"), "utf8"),
    );

    expect(wrapper.version).toBe(moduleDoc.sources["better-sqlite3"].version);
    expect(wrapper.version).toBe(moduleDoc.sources["better-sqlite3-musl"].version);
  });

  it("stages every musl addon from Telo's own build, never upstream's", () => {
    const moduleDoc = parseAllDocuments(readFileSync(join(here, "../../telo.yaml"), "utf8"))[0]!.toJSON();
    const muslPaths = moduleDoc.native
      .filter((entry: { name: string; libc?: string }) => entry.name === "better-sqlite3" && entry.libc === "musl")
      .map((entry: { path: string }) => entry.path)
      .sort();

    expect(muslPaths.length).toBeGreaterThan(0);
    expect(Object.keys(moduleDoc.sources["better-sqlite3-musl"].entries).sort()).toEqual(muslPaths);
  });
});

describe("sqlite-interrupt", () => {
  it("ships for every platform better-sqlite3 does", () => {
    const { native } = parseAllDocuments(readFileSync(join(here, "../../telo.yaml"), "utf8"))[0]!.toJSON() as {
      native: { name: string; os: string; arch: string; libc?: string }[];
    };
    const platforms = (name: string) =>
      new Set(native.filter((entry) => entry.name === name).map(({ os, arch, libc }) => [os, arch, libc].join("/")));

    expect(platforms("sqlite-interrupt")).toEqual(platforms("better-sqlite3"));
  });

  // A published build is never replaced: a changed source is a new VERSION, a new release and new pins.
  it("ships the build of the source beside it", () => {
    const script = readFileSync(join(here, "../../scripts/build-interrupt-extension.mjs"), "utf8");
    const source = readFileSync(join(here, "../../interrupt-extension/sqlite_interrupt.c"));

    expect(createHash("sha256").update(source).digest("hex")).toBe(/SOURCE_SHA256 = "(\w+)"/.exec(script)![1]);
    const { sources } = parseAllDocuments(readFileSync(join(here, "../../telo.yaml"), "utf8"))[0]!.toJSON();
    expect(sources["sqlite-interrupt"].version).toBe(/const VERSION = "([\d.]+)"/.exec(script)![1]);
  });
});
