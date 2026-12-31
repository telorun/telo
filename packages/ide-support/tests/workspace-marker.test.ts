import { lastMatchIndex } from "@telorun/glob";
import { describe, expect, it } from "vitest";
import { workspaceCompletions, workspaceDiagnostics } from "../src/workspace/workspace-marker.js";

const env = (over: Partial<Parameters<typeof workspaceDiagnostics>[1]> = {}) => ({
  match: lastMatchIndex,
  ...over,
});

describe("marker diagnostics", () => {
  it("anchors each one on its own key", () => {
    const text = ["release:", "  units: [{ path: m, ecosystem: { telo: { '.': { registry: 7 } } } }]", "  nope: 1", ""].join("\n");
    const found = workspaceDiagnostics(text);

    expect(found.map((d) => [d.code, d.range.start.line])).toEqual([
      ["WORKSPACE_UNKNOWN_KEY", 2],
      ["WORKSPACE_INVALID_VALUE", 1],
    ]);
  });

  it("reports the moved key once, not a cascade of unknown ones", () => {
    const found = workspaceDiagnostics("modules:\n  - modules/*\n");
    expect(found).toHaveLength(1);
    expect(found[0].code).toBe("WORKSPACE_MODULES_MOVED");
    expect(found[0].range.start.line).toBe(0);
  });

  it("says nothing about a marker that is all comments", () => {
    expect(workspaceDiagnostics("# just an anchor\n")).toEqual([]);
  });

  it("names an entry that names no unit", () => {
    const text = "release:\n  units:\n    - { path: modules/*, ecosystem: telo }\n    - { path: tooling/*, ecosystem: telo }\n";
    const found = workspaceDiagnostics(
      text,
      env({ directories: () => ["modules", "modules/sql", "modules/ai"] }),
    );

    expect(found.map((d) => d.code)).toEqual(["WORKSPACE_ENTRY_MATCHES_NOTHING"]);
    expect(found[0].range.start.line).toBe(3);
  });

  it("distinguishes an entry a later one shadows from one that matches nothing", () => {
    // Last-match-wins makes the first entry inert rather than absent, and the
    // two want different fixes, so they are different diagnostics.
    const text = "release:\n  units:\n    - { path: modules/*, ecosystem: telo }\n    - { path: modules/**, ecosystem: telo }\n";
    const found = workspaceDiagnostics(
      text,
      env({ directories: () => ["modules", "modules/sql"] }),
    );

    expect(found.map((d) => d.code)).toEqual(["WORKSPACE_ENTRY_SHADOWED"]);
    expect(found[0].message).toContain("modules/**");
  });

  it("reports a marker nested under another", () => {
    const found = workspaceDiagnostics(
      "release:\n  units:\n    - { path: apps/*, ecosystem: telo }\n",
      env({ directories: () => ["apps", "apps/one"], enclosingMarkers: () => ["/repo"] }),
    );
    expect(found.map((d) => d.code)).toEqual(["WORKSPACE_MARKER_SHADOWED"]);
  });

  it("skips the repo-shaped checks with no environment", () => {
    expect(workspaceDiagnostics("release:\n  units:\n    - { path: tooling/*, ecosystem: telo }\n")).toEqual([]);
  });
});

describe("marker completion", () => {
  it("offers the blocks at the top level", () => {
    const items = workspaceCompletions("", { line: 0, character: 0 });
    expect(items.map((i) => i.label)).toEqual(["release", "env", "audit", "telo", "deploy"]);
  });

  it("offers a block's own keys inside it", () => {
    const text = "release:\n  \n";
    const items = workspaceCompletions(text, { line: 1, character: 2 });
    expect(items.map((i) => i.label)).toEqual(["units", "ecosystems", "groups", "ignore", "maxBump", "tagFormat"]);
  });

  it("offers directories under release.units", () => {
    const text = "release:\n  units:\n    - \n";
    const items = workspaceCompletions(
      text,
      { line: 2, character: 6 },
      env({ directories: () => ["modules/sql", "apps/hub"] }),
    );
    expect(items.map((i) => i.label)).toEqual(["modules/sql", "apps/hub"]);
  });

  it("offers the ledger's recorded base at the telo ecosystem's registry", () => {
    const text = "release:\n  ecosystems:\n    telo:\n      registry: \n";
    const items = workspaceCompletions(
      text,
      { line: 3, character: 16 },
      env({ recordedRegistries: () => ["oci://ghcr.io/telorun"] }),
    );
    expect(items.map((i) => i.label)).toEqual(["oci://ghcr.io/telorun"]);
  });

  it("keeps the key completions when no directory listing is supplied", () => {
    const items = workspaceCompletions("env:\n  \n", { line: 1, character: 2 });
    expect(items.map((i) => i.label)).toEqual(["roots", "files"]);
  });

  it("reads a flow mapping, which a line scanner cannot see", () => {
    const text = "release: {maxBump: minor, units: [a]}\n";
    const items = workspaceCompletions(
      text,
      // Inside the flow sequence at `[a]`.
      { line: 0, character: 34 },
      env({ directories: () => ["modules/sql"] }),
    );
    expect(items.map((i) => i.label)).toEqual(["modules/sql"]);
  });

  it("offers an ecosystem's own keys in its settings, never flat on an entry", () => {
    const text = "release:\n  ecosystems:\n    docker:\n      \n";
    expect(workspaceCompletions(text, { line: 3, character: 6 }).map((i) => i.label)).toEqual(["registry", "name", "context"]);
  });

  it("offers hubs and registerOnPublish, documented, in the telo ecosystem's settings, and values for each", () => {
    const keys = workspaceCompletions("release:\n  ecosystems:\n    telo:\n      \n", { line: 3, character: 6 });
    expect(keys.map((i) => i.label)).toEqual(["registry", "hubs", "registerOnPublish"]);
    expect(keys.every((i) => i.documentation)).toBe(true);

    const mark = "release:\n  ecosystems:\n    telo:\n      registerOnPublish: \n";
    expect(workspaceCompletions(mark, { line: 3, character: 25 }).map((i) => i.label)).toEqual(["true", "false"]);
    const list = "release:\n  ecosystems:\n    telo: { hubs: [] }\n";
    expect(workspaceCompletions(list, { line: 2, character: 19 }).map((i) => i.label)).toEqual(["https://telo.sh"]);
  });

  it("offers an entry's own keys inside a units entry", () => {
    const text = "release:\n  units:\n    - path: vendor/aws/*\n      \n";
    const items = workspaceCompletions(text, { line: 3, character: 6 });
    expect(items.map((i) => i.label)).toEqual([
      "path",
      "name",
      "ecosystem",
      "version",
      "payload",
      "metafile",
      "versionFiles",
      "ignore",
      "maxBump",
      "tagFormat",
    ]);
  });

  it("offers name and sensitive inside an env.files entry, and true / false for the mark", () => {
    const text = "env:\n  files:\n    - name: .secrets\n      \n";
    expect(workspaceCompletions(text, { line: 3, character: 6 }).map((i) => i.label)).toEqual([
      "name",
      "sensitive",
    ]);
    const mark = "env:\n  files:\n    - name: .secrets\n      sensitive: \n";
    expect(workspaceCompletions(mark, { line: 3, character: 17 }).map((i) => i.label)).toEqual(["true", "false"]);
  });
});

describe("an env.files entry", () => {
  it("anchors a misspelled key at the key inside the entry", () => {
    const text = "env:\n  files:\n    - .env\n    - { name: .env.local, sensitve: true }\n";
    const [found] = workspaceDiagnostics(text);
    expect([found.code, found.range.start]).toEqual(["WORKSPACE_UNKNOWN_KEY", { line: 3, character: 26 }]);
  });
});

describe("an entry that claims nothing", () => {
  it("says so differently when a later negation is what emptied it", () => {
    // "matches no directory holding a telo.yaml" would be factually wrong here
    // and would send the author hunting for a typo in a correct pattern.
    const text = "release:\n  units:\n    - { path: modules/*, ecosystem: telo }\n    - '!modules/**'\n";
    const found = workspaceDiagnostics(
      text,
      env({ directories: () => ["modules/sql"] }),
    );
    expect(found.map((d) => d.code)).toEqual(["WORKSPACE_ENTRY_SHADOWED"]);
    expect(found[0].message).toContain("excluded by");
  });
});

describe("telo: and deploy: in the marker", () => {
  it("diagnoses both blocks from the text alone, anchored on the key", () => {
    const found = workspaceDiagnostics("telo: ^1.0.0\ndeploy:\n  controlPlane: https://a.example.com\n  projct: prj_1\n");
    expect(found.map((d) => [d.code, d.range.start.line])).toEqual([
      ["WORKSPACE_INVALID_VALUE", 0],
      ["WORKSPACE_UNKNOWN_KEY", 3],
    ]);
  });

  it("flags an override naming no application when the host can look", () => {
    const text = "telo:\n  overrides:\n    apps/gone: 0.1.0\n";
    expect(workspaceDiagnostics(text)).toEqual([]);
    const found = workspaceDiagnostics(text, env({ applicationAt: () => "missing" }));
    expect(found.map((d) => [d.code, d.range.start.line])).toEqual([["WORKSPACE_INVALID_VALUE", 2]]);
  });

  it("offers the deploy block's keys and a stage's keys", () => {
    const stage = "deploy:\n  stages:\n    prod:\n      \n";
    expect(workspaceCompletions(stage, { line: 3, character: 6 }).map((c) => c.label)).toEqual(["controlPlane", "project"]);
    expect(workspaceCompletions("deploy:\n  \n", { line: 1, character: 2 }).map((c) => c.label)).toEqual(["controlPlane", "project", "stages"]);
  });
});
