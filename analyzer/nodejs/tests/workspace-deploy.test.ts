import { describe, expect, it } from "vitest";
import { readWorkspaceConfig } from "../src/release/workspace-config.js";
import {
  checkOverridePaths,
  editDeployMarker,
  resolveDeployTarget,
  teloVersionFor,
} from "../src/release/workspace-deploy.js";

const read = (text: string) => readWorkspaceConfig(text, "telo-workspace.yaml");
const messages = (text: string) => read(text).diagnostics.map((d) => `${d.code} ${d.path.join(".")}`);

const FULL = `
telo:
  version: 0.150.0
  overrides:
    apps/worker: 0.149.2
    "oci://ghcr.io/acme/status": 0.149.2
deploy:
  controlPlane: https://telo.apps.example.com
  project: prj_7Qk2
  stages:
    production:
      controlPlane: https://console.telo.cloud/acme/
      project: prj_9aB4
    staging:
      project: prj_3xY8
`;

describe("telo: and deploy: blocks", () => {
  it("reads the plan's full marker and resolves it", () => {
    const { config, diagnostics } = read(FULL);
    expect(diagnostics).toEqual([]);
    expect(teloVersionFor(config.telo, "./apps/worker/")).toEqual({ version: "0.149.2", source: "telo.overrides" });
    expect(teloVersionFor(config.telo, "oci://ghcr.io/acme/status@sha256:abc")).toEqual({ version: "0.149.2", source: "telo.overrides" });
    expect(teloVersionFor(config.telo, "oci://ghcr.io/acme/status:1.2")?.source).toBe("telo.overrides");
    expect(teloVersionFor(config.telo, "apps/shop")).toEqual({ version: "0.150.0", source: "telo.version" });

    expect(resolveDeployTarget(config.deploy)).toEqual({ controlPlane: "https://telo.apps.example.com", project: "prj_7Qk2", stageMapped: false });
    expect(resolveDeployTarget(config.deploy, "production")).toEqual({ controlPlane: "https://console.telo.cloud/acme", project: "prj_9aB4", stageMapped: true });
    expect(resolveDeployTarget(config.deploy, "staging")).toEqual({ controlPlane: "https://telo.apps.example.com", project: "prj_3xY8", stageMapped: true });
    expect(resolveDeployTarget(config.deploy, "other")?.stageMapped).toBe(false);
  });

  it("reads the short forms: a bare version, a block before the first deploy completes", () => {
    const { config, diagnostics } = read("telo: 0.150.0-rc.1\ndeploy:\n  controlPlane: http://localhost:8080\n");
    expect(diagnostics).toEqual([]);
    expect(teloVersionFor(config.telo, "x")?.version).toBe("0.150.0-rc.1");
    expect(resolveDeployTarget(config.deploy)).toEqual({ controlPlane: "http://localhost:8080", project: null, stageMapped: false });
  });

  it("accepts plain http on any *.localhost host", () => {
    const { config, diagnostics } = read("deploy:\n  controlPlane: http://telo.deploy.localhost:8070\n");
    expect(diagnostics).toEqual([]);
    expect(resolveDeployTarget(config.deploy)?.controlPlane).toBe("http://telo.deploy.localhost:8070");
  });

  it("a stage's controlPlane alone never inherits the block's project", () => {
    const { config } = read("deploy:\n  controlPlane: https://a.example.com\n  project: prj_1\n  stages:\n    p:\n      controlPlane: https://b.example.com\n");
    expect(resolveDeployTarget(config.deploy, "p")).toEqual({ controlPlane: "https://b.example.com", project: null, stageMapped: true });
  });

  it.each([
    ["a range", "telo: ^0.150.0\n", ["WORKSPACE_INVALID_VALUE telo"]],
    ["an empty long form", "telo: {}\n", ["WORKSPACE_INVALID_VALUE telo"]],
    ["a typo in the long form", "telo:\n  versoin: 0.150.0\n", ["WORKSPACE_UNKNOWN_KEY telo.versoin", "WORKSPACE_INVALID_VALUE telo"]],
    ["an escaping path", "telo:\n  overrides:\n    ../x: 0.1.0\n", ["WORKSPACE_INVALID_VALUE telo.overrides.../x"]],
    ["a repository with a tag", 'telo:\n  overrides:\n    "oci://ghcr.io/acme/a:1": 0.1.0\n', ["WORKSPACE_INVALID_VALUE telo.overrides.oci://ghcr.io/acme/a:1"]],
    ["one path twice", "telo:\n  overrides:\n    apps/a: 0.1.0\n    ./apps/a/: 0.1.1\n", ["WORKSPACE_INVALID_VALUE telo.overrides../apps/a/"]],
    ["http off loopback", "deploy:\n  controlPlane: http://example.com\n", ["WORKSPACE_INVALID_VALUE deploy.controlPlane"]],
    ["a query", "deploy:\n  controlPlane: https://example.com/?a=1\n", ["WORKSPACE_INVALID_VALUE deploy.controlPlane"]],
    ["a project without a control plane", "deploy:\n  project: prj_1\n", ["WORKSPACE_INVALID_VALUE deploy.project"]],
    ["a project name", "deploy:\n  controlPlane: https://a.example.com\n  project: shop\n", ["WORKSPACE_INVALID_VALUE deploy.project"]],
    ["an empty stage", "deploy:\n  controlPlane: https://a.example.com\n  stages:\n    prod: {}\n", ["WORKSPACE_INVALID_VALUE deploy.stages.prod"]],
    ["a bad stage name", "deploy:\n  controlPlane: https://a.example.com\n  stages:\n    Prod:\n      project: prj_1\n", ["WORKSPACE_INVALID_VALUE deploy.stages.Prod"]],
    ["a near-miss key", "deploy:\n  controlPlane: https://a.example.com\n  projct: prj_1\n", ["WORKSPACE_UNKNOWN_KEY deploy.projct"]],
  ])("refuses %s", (_name, text, expected) => {
    expect(messages(text)).toEqual(expected);
  });

  it("suggests the near-miss", () => {
    const [d] = read("deploy:\n  controlPlane: https://a.example.com\n  projct: prj_1\n").diagnostics;
    expect(d!.message).toContain("Did you mean 'project'?");
  });

  it("refuses an override path naming no application through the injected reader", () => {
    const { config } = read("telo:\n  overrides:\n    apps/worker: 0.1.0\n    apps/lib: 0.1.0\n    apps/gone: 0.1.0\n");
    const found = checkOverridePaths(config.telo, (p) => (p === "apps/worker" ? "application" : p === "apps/lib" ? "other" : "missing"));
    expect(found.map((d) => d.path.join("."))).toEqual(["telo.overrides.apps/lib", "telo.overrides.apps/gone"]);
  });

  it("writes the blocks into an existing marker, keeping comments, and reads back", () => {
    const text = "# anchor\nenv:\n  files: [.env]   # keep\n";
    const out = editDeployMarker(text, {
      telo: "0.150.0",
      deploy: { controlPlane: "https://telo.apps.example.com/", project: "prj_7Qk2" },
    });
    expect(out).toContain("# anchor");
    expect(out).toContain("  files: [.env]   # keep");
    expect(out.indexOf("telo:")).toBeLessThan(out.indexOf("env:"));
    const back = read(out);
    expect(back.diagnostics).toEqual([]);
    expect(back.config.deploy?.project).toBe("prj_7Qk2");

    const again = editDeployMarker(out, { deploy: { stage: "production", project: "prj_9aB4" } });
    expect(read(again).config.deploy?.stages.production).toEqual({ project: "prj_9aB4" });
    expect(editDeployMarker("", { telo: "0.150.0" })).toBe("telo: 0.150.0\n");
  });

  it("updates a long-form telo in place", () => {
    const out = editDeployMarker("telo:\n  version: 0.149.0 # old\n  overrides:\n    a: 0.1.0\n", { telo: "0.150.0" });
    expect(out).toContain("version: 0.150.0 # old");
    expect(out).toContain("overrides:");
  });
});
