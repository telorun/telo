import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import semver from "semver";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveCacheRoot } from "@telorun/kernel";
import { checkWorkspaceRequires } from "../src/release/check-requires.js";
import {
  FloorMeasurementError,
  FloorProbe,
  RegistryUnreachableError,
  listPublishedFinals,
  mentions,
  mirrorEntry,
  type CliRunner,
} from "../src/release/floor-measurement.js";
import { floorLine, floorTargets, measureAndWriteFloors } from "../src/release/floor-workspace.js";
import { verifyFloor } from "../src/release/verify-requires.js";
import { loadWorkspace } from "../src/release/workspace.js";

const FINALS = Array.from({ length: 14 }, (_, i) => `0.${77 + i}.0`); // 0.77.0 .. 0.90.0

let root: string;
let calls: Array<{ version: string; paths: string[] }>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "telo-floors-"));
  calls = [];
  fs.writeFileSync(path.join(root, "telo-workspace.yaml"), "release:\n  units:\n    - { path: modules/*, ecosystem: telo }\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/**
 * One module: `needs` is what the fake CLI needs of a release to read it (a
 * version, or `unreleased`), `floor` what it declares, `imports` a sibling,
 * `restricted` a `restrictions:` entry's telo bound (over `restrictedVersions`).
 */
function writeModule(
  name: string,
  options: { needs?: string; floor?: string; imports?: string; restricted?: string; restrictedVersions?: string } = {},
): string {
  const lines = [
    "kind: Telo.Library",
    "metadata:",
    `  name: ${name}`,
    "  version: 1.0.0",
    ...(options.needs ? [`  # needs: ${options.needs}`] : []),
    ...(options.floor ? [`requires: { telo: "${options.floor}" }`] : []),
    ...(options.restricted
      ? [
          "restrictions:",
          ...(options.restrictedVersions ? [`  - versions: "${options.restrictedVersions}"`, "    requires:"] : ["  - requires:"]),
          `      telo: "${options.restricted}"`,
          '    reason: "needs a runtime feature"',
        ]
      : []),
    ...(options.imports ? ["imports:", `  Sibling: ../${options.imports}`] : []),
    "exports:",
    "  kinds: []",
    "",
  ];
  const file = path.join(root, "modules", name, "telo.yaml");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join("\n"));
  return file;
}

/** The module's declared floor in a manifest text. */
function floorIn(text: string): string | undefined {
  return /^requires: \{ telo: "?>=([^"\s]+)/m.exec(text)?.[1];
}

/** Why the fake CLI at `version` rejects the manifest, if it does. */
function rejection(version: string, file: string): string | undefined {
  const text = fs.readFileSync(file, "utf8");
  const floor = floorIn(text);
  if (floor && floor !== "unreleased" && semver.lt(version, floor)) return "MODULE_REQUIRES_NEWER_RUNTIME";
  const needs = /# needs: (\S+)/.exec(text)?.[1];
  if (needs && (needs === "unreleased" || semver.lt(version, needs))) return "SPAN_ATTRIBUTE_MISPLACED";
  return undefined;
}

/** A `telo check` that rejects exactly what `rejection` says, on line 25. */
function fakeCli(): CliRunner {
  return async (version, paths) => {
    calls.push({ version, paths });
    const lines = paths.flatMap((file) => {
      const code = rejection(version, file);
      return code ? [`${file}:25:1  error  nope  ${code}`] : [];
    });
    return lines.length > 0
      ? { status: "failed", output: `${lines.join("\n")}\n\n${lines.length} errors` }
      : { status: "passed" };
  };
}

const manifest = (name: string): string => fs.readFileSync(path.join(root, "modules", name, "telo.yaml"), "utf8");

describe("telo release floor", () => {
  it("writes each measured floor, siblings first, and reports it as the plan prints it", async () => {
    writeModule("geocode", { needs: "unreleased" });
    writeModule("geocode-cache", { floor: ">=0.80.0", imports: "geocode" });
    writeModule("kv-store", { needs: "0.82.0", floor: ">=0.82.0" });
    writeModule("console", { floor: ">=0.80.0" });

    const results = await measureAndWriteFloors(loadWorkspace(root), loadWorkspace(root).modules, {
      runner: fakeCli(),
      finals: FINALS,
    });

    expect(results.map(floorLine)).toEqual([
      // The copy gained a one-line requires block, so the CLI's line 25 is line 24 here.
      "modules/console: >=0.80.0 → (none) (accepted by 0.77.0, the oldest telo that reads requires:)",
      "modules/geocode: (none) → >=unreleased (no published telo accepts it; 0.90.0 reports SPAN_ATTRIBUTE_MISPLACED at telo.yaml:24)",
      "modules/geocode-cache: >=0.80.0 → >=unreleased (imports modules/geocode at >=unreleased)",
      "modules/kv-store: >=0.82.0 unchanged",
    ]);
    expect(floorIn(manifest("geocode"))).toBe("unreleased");
    expect(floorIn(manifest("geocode-cache"))).toBe("unreleased");
    expect(manifest("console")).not.toContain("requires:");
    expect(fs.existsSync(path.join(root, "modules", "geocode", ".telo-floor-measure.yaml"))).toBe(false);
  });

  it("measures every module the floor check judges, one that also ships an image included", async () => {
    fs.writeFileSync(
      path.join(root, "telo-workspace.yaml"),
      "release:\n  units:\n    - { path: modules/*, ecosystem: telo }\n    - { path: modules/agent, ecosystem: [telo, docker] }\n",
    );
    writeModule("otlp", { needs: "unreleased" });
    writeModule("agent", { floor: ">=0.80.0", imports: "otlp" });
    fs.writeFileSync(path.join(root, "modules", "agent", "Dockerfile"), "FROM scratch\n");
    const workspace = loadWorkspace(root);
    expect(workspace.modules.find((m) => m.key === "modules/agent")?.artifactKind).toBe("image");

    const results = await measureAndWriteFloors(workspace, floorTargets(workspace), { runner: fakeCli(), finals: FINALS });

    expect(results.map(floorLine)).toContain("modules/agent: >=0.80.0 → >=unreleased (imports modules/otlp at >=unreleased)");
    expect(floorIn(manifest("agent"))).toBe("unreleased");
    expect(floorTargets(workspace, ["modules/otlp"]).map((m) => m.key)).toEqual(["modules/otlp"]);
  });

  it("measures the lowest accepting release, sharing one run among modules probing the same one", async () => {
    writeModule("a", { needs: "0.85.0" });
    writeModule("b", { needs: "0.85.0" });
    const workspace = loadWorkspace(root);

    const results = await measureAndWriteFloors(workspace, workspace.modules, {
      runner: fakeCli(),
      finals: FINALS,
    });

    expect(results.map((r) => r.to)).toEqual([
      { kind: "version", version: "0.85.0" },
      { kind: "version", version: "0.85.0" },
    ]);
    expect(calls.every((call) => call.paths.length === 2)).toBe(true);
  });

  it("restores every file it wrote when a later module cannot be measured", async () => {
    writeModule("geocode", { needs: "0.85.0" });
    writeModule("geocode-cache", { imports: "geocode" });
    const before = manifest("geocode");
    const workspace = loadWorkspace(root);
    const inner = fakeCli();
    const runner: CliRunner = async (version, paths) =>
      paths.some((p) => p.includes("geocode-cache"))
        ? { status: "failed", output: "something unrelated broke" }
        : inner(version, paths);

    await expect(
      measureAndWriteFloors(workspace, workspace.modules, { runner, finals: FINALS }),
    ).rejects.toBeInstanceOf(FloorMeasurementError);
    expect(manifest("geocode")).toBe(before);
  });

  it("refuses a module whose requires.telo declares an upper bound", async () => {
    writeModule("geocode", { floor: ">=0.80.0 <0.85.0" });
    const workspace = loadWorkspace(root);
    await expect(
      measureAndWriteFloors(workspace, workspace.modules, { runner: fakeCli(), finals: FINALS }),
    ).rejects.toThrow(/upper bound.*restrictions: entry/s);
  });

  it("fails with the registry and its reason when the versions cannot be listed", async () => {
    const failing = (async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    }) as unknown as typeof fetch;
    await expect(listPublishedFinals(failing, "https://registry.npmjs.org")).rejects.toThrow(
      new RegistryUnreachableError(
        "https://registry.npmjs.org/@telorun%2fcli",
        "ENOTFOUND",
      ),
    );
  });

  it("lists published finals from the oldest release that reads requires:", async () => {
    const registry = (async () =>
      new Response(
        JSON.stringify({
          versions: { "0.76.0": {}, "0.77.0": {}, "0.78.0-rc.1": {}, "0.121.0": {}, "0.78.0": {} },
        }),
      )) as unknown as typeof fetch;
    expect(await listPublishedFinals(registry)).toEqual(["0.77.0", "0.78.0", "0.121.0"]);
  });
});

describe("telo release check — floors", () => {
  const check = (currentVersion = "0.90.0") =>
    checkWorkspaceRequires(loadWorkspace(root), { currentVersion, runner: fakeCli(), finals: FINALS });

  it("passes a measured floor, a floor-less module V0 accepts and a waiting >=unreleased", async () => {
    writeModule("exact", { needs: "0.82.0", floor: ">=0.82.0" });
    writeModule("none");
    writeModule("waiting", { needs: "unreleased", floor: ">=unreleased" });
    const result = await check();
    expect(result.failures).toEqual([]);
    expect(result.checks.map((c) => [c.floor, c.modules])).toEqual([
      ["(none)", ["modules/none"]],
      [">=0.82.0", ["modules/exact"]],
      [">=unreleased", ["modules/waiting"]],
    ]);
  });

  it("costs two runs per distinct floor, however many modules declare it", async () => {
    writeModule("a", { needs: "0.82.0", floor: ">=0.82.0" });
    writeModule("b", { needs: "0.82.0", floor: ">=0.82.0" });
    await check();
    expect(calls.map((c) => [c.version, c.paths.length])).toEqual([
      ["0.82.0", 2],
      ["0.81.0", 2],
    ]);
  });

  it("fails a floor below the measured one, naming what the CLI at it reports and the measured value", async () => {
    writeModule("low", { needs: "0.85.0", floor: ">=0.80.0" });
    const [failure] = (await check()).failures;
    expect(failure).toMatchObject({ module: "modules/low", code: "REQUIRES_FLOOR_TOO_LOW", measured: ">=0.85.0" });
    expect(failure!.message).toBe(
      "requires.telo is '>=0.80.0'; telo 0.80.0 reports SPAN_ATTRIBUTE_MISPLACED at telo.yaml:25, " +
        "and the lowest published telo that accepts this module is 0.85.0. " +
        "Run `telo release floor --module modules/low`.",
    );
  });

  it("fails a missing floor when the oldest telo that reads requires: rejects the module", async () => {
    writeModule("missing", { needs: "0.79.0" });
    const [failure] = (await check()).failures;
    expect(failure!.code).toBe("REQUIRES_FLOOR_TOO_LOW");
    expect(failure!.message).toMatch(/^requires\.telo is missing; telo 0\.77\.0 reports SPAN_ATTRIBUTE_MISPLACED/);
  });

  it("fails a floor raised by hand, a floor at or below the oldest telo that reads requires:, and an unpublished number", async () => {
    writeModule("raised", { needs: "0.85.0", floor: ">=0.88.0" });
    writeModule("ancient", { floor: ">=0.70.0" });
    writeModule("future", { floor: ">=0.95.0" });
    const failures = (await check()).failures;
    expect(failures.map((f) => [f.module, f.code, f.measured])).toEqual([
      ["modules/ancient", "REQUIRES_FLOOR_TOO_HIGH", "(none)"],
      ["modules/raised", "REQUIRES_FLOOR_TOO_HIGH", ">=0.85.0"],
      ["modules/future", "REQUIRES_FLOOR_TOO_HIGH", "(none)"],
    ]);
    expect(failures.find((f) => f.module === "modules/future")!.message).toContain(
      "no published telo is 0.95.0 (the latest is 0.90.0)",
    );
  });

  it("fails a >=unreleased a published release now accepts, naming that release", async () => {
    writeModule("stale", { needs: "0.85.0", floor: ">=unreleased" });
    const [failure] = (await check()).failures;
    expect(failure!.message).toBe(
      "requires.telo is '>=unreleased'; published telo 0.85.0 accepts this module. " +
        "Run `telo release floor --module modules/stale`.",
    );
  });

  it("keeps a >=unreleased only a release newer than the line version accepts, until the tree records it", async () => {
    writeModule("waiting", { needs: "0.90.0", floor: ">=unreleased" });
    expect((await check("0.89.0")).failures).toEqual([]);
    expect(calls.map((c) => c.version)).toEqual(["0.89.0"]);
    expect((await check("0.90.0")).failures.map((f) => [f.module, f.code, f.measured])).toEqual([
      ["modules/waiting", "REQUIRES_FLOOR_TOO_HIGH", ">=0.90.0"],
    ]);
  });

  it("proves nothing about a >=unreleased when no published release is at or below the line version", async () => {
    writeModule("waiting", { needs: "unreleased", floor: ">=unreleased" });
    const result = await check("0.76.0");
    expect(result.checks.map((c) => c.status)).toEqual(["unavailable"]);
    expect(result.errors).toEqual(["telo >=unreleased: no published telo is at or below 0.76.0, so nothing can be proven"]);
    expect(calls).toEqual([]);
  });

  it("accepts the line version the version step just wrote, though npm does not have it yet", async () => {
    writeModule("fresh", { needs: "0.91.0", floor: ">=0.91.0" });
    expect((await check("0.91.0")).failures).toEqual([]);
  });
});

describe("telo publish — the floor preflight", () => {
  const text = (floor: string): string => `kind: Telo.Library\nmetadata:\n  name: A\n  version: 1.0.0\nrequires:\n  telo: "${floor}"\n`;

  it("waits on a floor newer than anything published, fails a false one and passes a true one", async () => {
    const file = path.join(root, "telo.yaml");
    fs.writeFileSync(file, "");
    const runner: CliRunner = async (version) =>
      semver.lt(version, "0.85.0")
        ? { status: "failed", output: `${file.replace("telo.yaml", ".telo-floor-measure.yaml")}:5:3  error  x  SCHEMA_VIOLATION` }
        : { status: "passed" };
    const verify = (floor: string) =>
      verifyFloor(file, text(floor), { currentVersion: "0.90.0", publishedVersions: FINALS, runner });
    // A violated rule's own name stands before the code on the line.
    const ruled: CliRunner = async () => ({ status: "failed", output: `${file.replace("telo.yaml", ".telo-floor-measure.yaml")}:5:3  error  x  ACME_COLUMN_UNKNOWN  RESOURCE_RULE_VIOLATED` });
    expect(await verifyFloor(file, text(">=0.80.0"), { currentVersion: "0.90.0", publishedVersions: FINALS, runner: ruled })).toMatchObject({
      reading: "0.80.0 reports RESOURCE_RULE_VIOLATED at telo.yaml:5",
    });

    expect(await verify(">=0.95.0")).toMatchObject({ status: "pending", latestPublished: "0.90.0" });
    expect(await verify(">=0.80.0")).toMatchObject({ status: "failed", reading: "0.80.0 reports SCHEMA_VIOLATION at telo.yaml:5" });
    expect(await verify(">=0.86.0")).toMatchObject({ status: "passed" });
  });

  it("measures a floor at the line's surface with the newest published candidate CLI, and refuses when none exists", async () => {
    const file = path.join(root, "telo.yaml");
    fs.writeFileSync(file, "");
    const ran: string[] = [];
    const runner: CliRunner = async (version) => {
      ran.push(version);
      return { status: "passed" };
    };
    const verify = (published: string[]) =>
      verifyFloor(file, text(">=0.95.0"), { currentVersion: "0.90.0", publishedVersions: published, runner });

    expect(await verify([...FINALS, "0.95.0-rc.1", "0.95.0-rc.10", "0.95.0-rc.2", "0.96.0-rc.1"])).toMatchObject({
      status: "passed",
      checkedWith: "0.95.0-rc.10",
    });
    expect(ran).toEqual(["0.95.0-rc.10"]);
    expect(await verify([...FINALS, "0.96.0-rc.1"])).toMatchObject({
      status: "pending",
      latestPublished: "0.90.0",
    });
  });
});

describe("naming a measurement copy in a run's output", () => {
  it("does not mistake a module whose directory ends in another's name for it", () => {
    const output = "/w/modules/media-type/.telo-floor-measure.yaml:5:1  error  nope  SCHEMA_VIOLATION";
    expect(mentions(output, "/w/modules/type/.telo-floor-measure.yaml")).toBe(false);
    expect(mentions(output, "/w/modules/media-type/.telo-floor-measure.yaml")).toBe(true);
  });

  it("does not reject a module a failed batch names only in a warning", async () => {
    writeModule("base", { needs: "0.80.0" });
    writeModule("user", { needs: "0.85.0" });
    const workspace = loadWorkspace(root);
    const copyOf = (name: string) => path.join(root, "modules", name, ".telo-floor-measure.yaml");
    const inner = fakeCli();
    const runner: CliRunner = async (version, paths) => {
      const result = await inner(version, paths);
      if (result.status !== "failed" || !paths.includes(copyOf("base"))) return result;
      return { status: "failed", output: `${copyOf("base")}:31:17  warning  stale  DEPRECATION_REPLACEMENT_UNRESOLVED\n${result.output}` };
    };
    const results = await measureAndWriteFloors(workspace, workspace.modules, { runner, finals: FINALS });
    const floorOf = (key: string) => results.find((r) => r.module.key === key)!.to;
    expect(floorOf("modules/base")).toEqual({ kind: "version", version: "0.80.0" });
    expect(floorOf("modules/user")).toEqual({ kind: "version", version: "0.85.0" });
  });
});

describe("attributing a rejection to the import closure", () => {
  const cachedDiagnostic =
    "../x/.telo/cache/manifests/oci/ghcr.io/telorun/http-server/0.43.0/telo.yaml:137:7  error  Telo.Definition/Server: nope  SCHEMA_VIOLATION";

  it("counts a diagnostic located at a cached dependency as a rejection, rendered as the dependency", async () => {
    const file = writeModule("app");
    const probe = new FloorProbe(async () => ({ status: "failed", output: cachedDiagnostic }));
    const verdict = (await probe.probe("0.90.0", null, [{ key: "modules/app", manifestPath: file, text: fs.readFileSync(file, "utf8") }])).get("modules/app");
    expect(verdict).toEqual({
      accepted: false,
      reading: { version: "0.90.0", code: "SCHEMA_VIOLATION", location: "http-server@0.43.0 telo.yaml:137" },
    });
  });

  it("counts a diagnostic located at a relatively imported module as a rejection", async () => {
    writeModule("dep");
    const file = writeModule("app", { imports: "dep" });
    const dep = path.join(root, "modules", "dep", "telo.yaml");
    const probe = new FloorProbe(async () => ({
      status: "failed",
      output: `${dep}:9:1  error  nope  SCHEMA_VIOLATION`,
    }));
    const verdict = (await probe.probe("0.90.0", null, [{ key: "modules/app", manifestPath: file, text: fs.readFileSync(file, "utf8") }])).get("modules/app");
    expect(verdict).toEqual({
      accepted: false,
      reading: { version: "0.90.0", code: "SCHEMA_VIOLATION", location: path.join("..", "dep", "telo.yaml") + ":9" },
    });
  });

  it("still aborts on output naming no file of the closure", async () => {
    const file = writeModule("app");
    const probe = new FloorProbe(async () => ({
      status: "failed",
      output: "/elsewhere/other.yaml:3:1  error  nope  SCHEMA_VIOLATION",
    }));
    await expect(
      probe.probe("0.90.0", null, [{ key: "modules/app", manifestPath: file, text: fs.readFileSync(file, "utf8") }]),
    ).rejects.toThrow(FloorMeasurementError);
  });
});

describe("floors follow the siblings a module imports", () => {
  it("writes a dependent's floor as the highest of its measurement and its siblings', transitively", async () => {
    writeModule("base", { needs: "unreleased" });
    writeModule("middle", { imports: "base" });
    writeModule("top", { imports: "middle" });
    writeModule("versioned", { needs: "0.85.0" });
    writeModule("user", { needs: "0.82.0", imports: "versioned" });
    const workspace = loadWorkspace(root);

    const results = await measureAndWriteFloors(workspace, workspace.modules, {
      runner: fakeCli(),
      finals: FINALS,
    });

    const line = (key: string) => floorLine(results.find((r) => r.module.key === key)!);
    expect(line("modules/middle")).toBe("modules/middle: (none) → >=unreleased (imports modules/base at >=unreleased)");
    expect(line("modules/top")).toBe("modules/top: (none) → >=unreleased (imports modules/middle at >=unreleased)");
    expect(line("modules/user")).toBe("modules/user: (none) → >=0.85.0 (imports modules/versioned at >=0.85.0)");
    expect(floorIn(manifest("top"))).toBe("unreleased");
  });

  it("raises through a sibling that is not being measured, from its declared floor", async () => {
    writeModule("base", { floor: ">=0.88.0" });
    writeModule("user", { imports: "base" });
    const workspace = loadWorkspace(root);
    const results = await measureAndWriteFloors(
      workspace,
      workspace.modules.filter((m) => m.key === "modules/user"),
      { runner: fakeCli(), finals: FINALS },
    );
    expect(results[0]!.to).toEqual({ kind: "version", version: "0.88.0" });
  });

  it("raises a dependent to a sibling's covering restriction, never a module to its own", async () => {
    writeModule("base", { needs: "0.80.0", restricted: ">=0.85.0" });
    writeModule("user", { imports: "base" });
    writeModule("waiting", { restricted: ">=unreleased" });
    writeModule("after", { imports: "waiting" });
    writeModule("earlier", { needs: "0.80.0", restricted: ">=0.85.0", restrictedVersions: "<1.0.0" });
    writeModule("unheld", { imports: "earlier" });
    const workspace = loadWorkspace(root);

    const results = await measureAndWriteFloors(workspace, workspace.modules, {
      runner: fakeCli(),
      finals: FINALS,
    });

    const result = (key: string) => results.find((r) => r.module.key === key)!;
    const line = (key: string) => floorLine(result(key));
    expect(result("modules/base").to).toEqual({ kind: "version", version: "0.80.0" });
    expect(result("modules/waiting").to).toEqual({ kind: "none" });
    expect(line("modules/user")).toBe(
      "modules/user: (none) → >=0.85.0 (imports modules/base, restricted to >=0.85.0)",
    );
    expect(line("modules/after")).toBe(
      "modules/after: (none) → >=unreleased (imports modules/waiting, restricted to >=unreleased)",
    );
    expect(line("modules/unheld")).toBe("modules/unheld: (none) → >=0.80.0 (imports modules/earlier at >=0.80.0)");
  });

  const check = () =>
    checkWorkspaceRequires(loadWorkspace(root), { currentVersion: "0.90.0", runner: fakeCli(), finals: FINALS });

  it("holds a dependent at a sibling's restriction and fails one below it", async () => {
    writeModule("base", { needs: "0.80.0", floor: ">=0.80.0", restricted: ">=0.85.0" });
    writeModule("user", { floor: ">=0.85.0", imports: "base" });
    writeModule("low", { floor: ">=0.80.0", imports: "base" });
    const failures = (await check()).failures;
    expect(failures.map((f) => [f.module, f.code, f.measured])).toEqual([
      ["modules/low", "REQUIRES_FLOOR_TOO_LOW", ">=0.85.0"],
    ]);
    expect(failures[0]!.message).toBe(
      "requires.telo is '>=0.80.0'; imports modules/base, restricted to >=0.85.0, and the lowest published telo " +
        "that accepts this module is 0.85.0 (imports modules/base, restricted to >=0.85.0). " +
        "Run `telo release floor --module modules/low`.",
    );
  });

  it("holds a floor equal to a sibling's correct though the release below accepts the module", async () => {
    writeModule("base", { needs: "0.85.0", floor: ">=0.85.0" });
    writeModule("user", { floor: ">=0.85.0", imports: "base" });
    writeModule("waiting", { needs: "unreleased", floor: ">=unreleased" });
    writeModule("after", { floor: ">=unreleased", imports: "waiting" });
    expect((await check()).failures).toEqual([]);
  });

  it("fails a floor below a sibling's, naming the sibling and the raised measured value", async () => {
    writeModule("base", { needs: "0.85.0", floor: ">=0.85.0" });
    writeModule("low", { floor: ">=0.80.0", imports: "base" });
    writeModule("missing", { imports: "base" });
    const failures = (await check()).failures;
    expect(failures.map((f) => [f.module, f.code, f.measured]).sort()).toEqual([
      ["modules/low", "REQUIRES_FLOOR_TOO_LOW", ">=0.85.0"],
      ["modules/missing", "REQUIRES_FLOOR_TOO_LOW", ">=0.85.0"],
    ]);
    expect(failures.find((f) => f.module === "modules/low")!.message).toBe(
      "requires.telo is '>=0.80.0'; imports modules/base at >=0.85.0, and the lowest published telo that " +
        "accepts this module is 0.85.0 (imports modules/base at >=0.85.0). Run `telo release floor --module modules/low`.",
    );
  });
});

describe("what is not attributable fails", () => {
  it("keeps the cause when the measured floor of a failing module cannot be determined", async () => {
    writeModule("low", { needs: "0.85.0", floor: ">=0.80.0" });
    const inner = fakeCli();
    // The check runs pass through; the full measurement (V0 over the unfloored copy) breaks.
    const runner: CliRunner = async (version, paths) =>
      version === "0.77.0" ? { status: "failed", output: "the registry hiccuped" } : inner(version, paths);
    const [failure] = (
      await checkWorkspaceRequires(loadWorkspace(root), { currentVersion: "0.90.0", runner, finals: FINALS })
    ).failures;
    expect(failure!.message).toContain("the measured floor could not be determined (telo 0.77.0 exited without reporting on modules/low");
    expect(failure!.message).toContain("the registry hiccuped");
  });

  it("reports a floor it could not prove as an error, not a warning", async () => {
    writeModule("exact", { needs: "0.82.0", floor: ">=0.82.0" });
    const runner: CliRunner = async () => ({ status: "failed", output: "boom" });
    const result = await checkWorkspaceRequires(loadWorkspace(root), { currentVersion: "0.90.0", runner, finals: FINALS });
    expect(result.checks[0]).toMatchObject({ status: "unavailable" });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^telo >=0\.82\.0: telo 0\.82\.0 exited without reporting on modules\/exact/);
  });

  it("treats an import that could not be obtained as unmeasured, at the copy and in the closure", async () => {
    const file = writeModule("app");
    const modules = [{ key: "modules/app", manifestPath: file, text: fs.readFileSync(file, "utf8") }];
    const atCopy = new FloorProbe(async (_v, paths) => ({
      status: "failed",
      output: `${paths[0]}:3:1  error  could not fetch  IMPORT_UNRESOLVED`,
    }));
    await expect(atCopy.probe("0.90.0", null, modules)).rejects.toThrow(/could not obtain an import \(IMPORT_UNRESOLVED\)/);

    const cached =
      "../x/.telo/cache/manifests/oci/ghcr.io/telorun/http-server/0.43.0/telo.yaml:1:1  error  could not fetch  IMPORT_UNRESOLVED";
    const inClosure = new FloorProbe(async () => ({ status: "failed", output: cached }));
    await expect(inClosure.probe("0.90.0", null, modules)).rejects.toThrow(FloorMeasurementError);

    const authors = new FloorProbe(async (_v, paths) => ({
      status: "failed",
      output: `${paths[0]}:3:1  error  not a source  INVALID_IMPORT_SOURCE`,
    }));
    expect((await authors.probe("0.90.0", null, modules)).get("modules/app")).toMatchObject({ accepted: false });
  });
});

describe("measurement mirror", () => {
  it("blanks an authoring-input block of a relatively imported sibling in the measured tree and leaves the real file untouched", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-"));
    try {
      const sibling = path.join(root, "sib", "telo.yaml");
      const entry = path.join(root, "app", "telo.yaml");
      fs.mkdirSync(path.dirname(sibling));
      fs.mkdirSync(path.dirname(entry));
      const siblingText =
        "kind: Telo.Library\nmetadata: { name: Sib, version: 1.0.0 }\nsources:\n  a: { newKey: 1 }\nexports: { kinds: [] }\n";
      fs.writeFileSync(sibling, siblingText);
      fs.writeFileSync(path.join(root, "sib", "extra.txt"), "x");
      const entryText =
        "kind: Telo.Library\nmetadata: { name: App, version: 1.0.0 }\nimports:\n  Sib: ../sib\nexports: { kinds: [] }\n";
      fs.writeFileSync(entry, entryText);

      let seen: { sibling: string; extra: boolean; copy: string } | undefined;
      const probe = new FloorProbe(async (_v, paths) => {
        const dir = path.dirname(paths[0]!);
        const sib = path.join(dir, "..", "sib");
        seen = {
          sibling: fs.readFileSync(path.join(sib, "telo.yaml"), "utf8"),
          extra: fs.existsSync(path.join(sib, "extra.txt")),
          copy: path.basename(paths[0]!),
        };
        return { status: "passed" };
      });
      await probe.probe("0.100.0", "0.100.0", [{ key: "app", manifestPath: entry, text: entryText }]);

      expect(seen!.sibling).not.toContain("newKey");
      expect(seen!.sibling.split("\n").length).toBe(siblingText.split("\n").length);
      expect(seen!.extra).toBe(true);
      expect(fs.readFileSync(sibling, "utf8")).toBe(siblingText);
      expect(fs.readdirSync(path.join(root, "app"))).toEqual(["telo.yaml"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("holds a placeholder for every path a blanked sources block stages, and the real file where there is one, never writing the real tree", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-"));
    try {
      const entry = path.join(root, "mod", "telo.yaml");
      fs.mkdirSync(path.join(root, "mod", "present"), { recursive: true });
      fs.writeFileSync(path.join(root, "mod", "present", "real.bin"), "real");
      const text =
        "kind: Telo.Library\nmetadata: { name: Mod, version: 1.0.0 }\nsources:\n  s:\n    version: 1.0.0\n    entries:\n" +
        "      ./absent-dir/a.bin: { upstream: a }\n      ./present/missing.bin: { upstream: b }\n      ./present/real.bin: { upstream: c }\n" +
        "---\nkind: Acme.Thing\nmetadata: { name: t }\ndata: !module-path ./absent-dir/a.bin\n";
      fs.writeFileSync(entry, text);

      let seen: { absent: string; missing: string; real: string } | undefined;
      const probe = new FloorProbe(async (_v, paths) => {
        const dir = path.dirname(paths[0]!);
        seen = {
          absent: fs.readFileSync(path.join(dir, "absent-dir", "a.bin"), "utf8"),
          missing: fs.readFileSync(path.join(dir, "present", "missing.bin"), "utf8"),
          real: fs.readFileSync(path.join(dir, "present", "real.bin"), "utf8"),
        };
        return { status: "passed" };
      });
      await probe.probe("0.100.0", "0.100.0", [{ key: "mod", manifestPath: entry, text }]);

      expect(seen).toEqual({ absent: "", missing: "", real: "real" });
      expect(fs.readdirSync(path.join(root, "mod")).sort()).toEqual(["present", "telo.yaml"]);
      expect(fs.readdirSync(path.join(root, "mod", "present"))).toEqual(["real.bin"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("hands the run the real cache root, links no cache directory, and recreates a dangling link", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-"));
    try {
      const sibling = path.join(root, "sib", "telo.yaml");
      const entry = path.join(root, "app", "telo.yaml");
      fs.mkdirSync(path.join(root, "sib", ".telo"), { recursive: true });
      fs.mkdirSync(path.join(root, "app", ".telo", "cache", "manifests"), { recursive: true });
      fs.writeFileSync(sibling, "kind: Telo.Library\nmetadata: { name: Sib, version: 1.0.0 }\nsources:\n  a: { newKey: 1 }\n");
      fs.symlinkSync("./nowhere", path.join(root, "sib", "dangling"));
      const entryText = "kind: Telo.Library\nmetadata: { name: App, version: 1.0.0 }\nimports:\n  Sib: ../sib\n";
      fs.writeFileSync(entry, entryText);

      let seen: { env?: Readonly<Record<string, string>>; caches: boolean[]; dangling: string } | undefined;
      const probe = new FloorProbe(async (_v, paths, env) => {
        const dir = path.dirname(paths[0]!);
        seen = {
          env,
          caches: [fs.existsSync(path.join(dir, ".telo")), fs.existsSync(path.join(dir, "..", "sib", ".telo"))],
          dangling: fs.readlinkSync(path.join(dir, "..", "sib", "dangling")),
        };
        return { status: "passed" };
      });
      await probe.probe("0.100.0", "0.100.0", [{ key: "app", manifestPath: entry, text: entryText }]);

      expect(seen!.env).toEqual({ TELO_CACHE_DIR: resolveCacheRoot(entry) });
      expect(seen!.env!.TELO_CACHE_DIR).toMatch(/app[\\/]\.telo[\\/]cache$/);
      expect(seen!.caches).toEqual([false, false]);
      // Recreated with the target the real link holds, as the platform stores it.
      expect(seen!.dangling).toBe(fs.readlinkSync(path.join(root, "sib", "dangling")));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("lays a file link it may not create as the file it names, and leaves a dangling one out", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-"));
    try {
      fs.mkdirSync(path.join(root, "real"));
      fs.mkdirSync(path.join(root, "mirror"));
      fs.writeFileSync(path.join(root, "real", "notice.txt"), "notice");
      fs.symlinkSync("./notice.txt", path.join(root, "real", "linked.txt"));
      fs.symlinkSync("./nowhere", path.join(root, "real", "dangling"));
      const unprivileged: typeof fs.symlinkSync = () => {
        throw Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" });
      };

      mirrorEntry(path.join(root, "real", "linked.txt"), path.join(root, "mirror", "linked.txt"), unprivileged);
      mirrorEntry(path.join(root, "real", "dangling"), path.join(root, "mirror", "dangling"), unprivileged);

      expect(fs.lstatSync(path.join(root, "mirror", "linked.txt")).isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(path.join(root, "mirror", "linked.txt"), "utf8")).toBe("notice");
      expect(fs.readdirSync(path.join(root, "mirror"))).toEqual(["linked.txt"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
