import { beforeEach, describe, expect, it, vi } from "vitest";

import { LOCAL_KEYS, LOCAL_PREFIXES } from "../../storage-keys";
import { migrateRunnerStorage, type RunnerMigrationContext } from "../session-entry-migration";

const PAGE = "https://cp.page.test";

beforeEach(() => localStorage.clear());

function v1(workspaceKey: string, entry: Record<string, unknown>): void {
  localStorage.setItem(`${LOCAL_PREFIXES.sessionV1}${workspaceKey}`, JSON.stringify(entry));
}

function v2(workspaceKey: string): unknown {
  const raw = localStorage.getItem(`${LOCAL_PREFIXES.session}${workspaceKey}`);
  return raw === null ? null : JSON.parse(raw);
}

async function migrate(change: Partial<RunnerMigrationContext> = {}): Promise<string[]> {
  const deleted: string[] = [];
  await migrateRunnerStorage({
    storage: localStorage,
    desktop: true,
    pageAddress: null,
    defaultBinding: { local: true },
    deleteDatabase: (name) => deleted.push(name),
    forgetResumeSecret: async () => undefined,
    ...change,
  });
  return deleted;
}

describe("what an earlier Studio kept per runner", () => {
  it("is rewritten per runner it named, keeping mode, workspace and resume, and the v1 entry is deleted", async () => {
    v1("/local", { mode: "manual", workspace: "w1", runner: "local-cli", sessionId: "s1", owner: "identity", resume: "manual" });
    v1("/cloud", { mode: "agent", workspace: "w2", runner: "telo-cloud", sessionId: "s2", resumeSecret: "sek" });
    v1("/mine", { mode: "manual", workspace: "w3", runner: "my-runner", sessionId: "s3" });
    v1("/device", { mode: "device", workspace: "w4", runner: "telo-cloud" });
    await migrate();
    expect(v2("/local")).toEqual({ mode: "manual", workspace: "w1", controlPlane: { local: true }, sessionId: "s1", resume: "manual" });
    expect(v2("/cloud")).toEqual({ mode: "agent", workspace: "w2", controlPlane: { local: true } });
    expect(v2("/mine")).toEqual({ mode: "manual", workspace: "w3", controlPlane: { local: true } });
    expect(v2("/device")).toEqual({ mode: "device", workspace: "w4" });
    expect(Object.keys(localStorage).filter((key) => key.startsWith(LOCAL_PREFIXES.sessionV1))).toEqual([]);
  });

  it("puts the page's runner on the page's address on the web, and anything else on the build's default", async () => {
    v1("/page", { mode: "agent", workspace: "w1", runner: "page-control-plane", sessionId: "s1" });
    v1("/local", { mode: "agent", workspace: "w2", runner: "local-cli", sessionId: "s2" });
    v1("/cloud", { mode: "manual", workspace: "w3", runner: "telo-cloud", sessionId: "s3" });
    await migrate({ desktop: false, pageAddress: PAGE, defaultBinding: { address: PAGE } });
    expect(v2("/page")).toEqual({ mode: "agent", workspace: "w1", controlPlane: { address: PAGE }, sessionId: "s1" });
    expect(v2("/local")).toEqual({ mode: "agent", workspace: "w2", controlPlane: { address: PAGE } });
    expect(v2("/cloud")).toEqual({ mode: "manual", workspace: "w3", controlPlane: { address: PAGE } });
  });

  it("is Edit only where the build has no default, and leaves an entry already rewritten alone", async () => {
    v1("/cloud", { mode: "agent", workspace: "w1", runner: "telo-cloud" });
    v1("/kept", { mode: "agent", workspace: "old", runner: "local-cli" });
    localStorage.setItem(`${LOCAL_PREFIXES.session}/kept`, JSON.stringify({ mode: "device", workspace: "new" }));
    await migrate({ desktop: false, pageAddress: null, defaultBinding: null });
    expect(v2("/cloud")).toEqual({ mode: "device", workspace: "w1" });
    expect(v2("/kept")).toEqual({ mode: "device", workspace: "new" });
  });

  it("keeps accepted terms for the binding that replaced their runner, deletes the runner keys' database, and changes nothing the second time", async () => {
    localStorage.setItem(LOCAL_KEYS.acceptedTerms, JSON.stringify({ "local-cli": "1", "telo-cloud": "2", "page-control-plane": "3" }));
    expect(await migrate({ pageAddress: PAGE })).toEqual(["telo-studio"]);
    const terms = localStorage.getItem(LOCAL_KEYS.acceptedTerms);
    expect(JSON.parse(terms!)).toEqual({ local: "1", [PAGE]: "3" });
    await migrate({ pageAddress: PAGE });
    expect(localStorage.getItem(LOCAL_KEYS.acceptedTerms)).toBe(terms);
  });

  it("on the desktop deletes the resume secret each v1 entry named before the entry goes, and keeps the entry when that fails", async () => {
    v1("/a", { mode: "agent", workspace: "w1", runner: "local-cli", sessionId: "s1" });
    v1("/b", { mode: "manual", workspace: "w2", runner: "my-runner" });
    v1("/c", { mode: "device", workspace: "w3" });
    const forget = vi.fn(async (runner: string) => {
      if (runner === "my-runner") throw new Error("locked");
    });
    await expect(migrate({ forgetResumeSecret: forget })).rejects.toThrow(/locked/);
    expect(forget.mock.calls).toEqual([
      ["local-cli", "/a"],
      ["my-runner", "/b"],
    ]);
    expect(localStorage.getItem(`${LOCAL_PREFIXES.sessionV1}/a`)).toBeNull();
    expect(localStorage.getItem(`${LOCAL_PREFIXES.sessionV1}/b`)).not.toBeNull();
    expect(localStorage.getItem(`${LOCAL_PREFIXES.sessionV1}/c`)).toBeNull();
    expect(v2("/b")).toEqual({ mode: "manual", workspace: "w2", controlPlane: { local: true } });

    const again = vi.fn(async () => undefined);
    await migrate({ forgetResumeSecret: again });
    expect(again.mock.calls).toEqual([["my-runner", "/b"]]);
    expect(localStorage.getItem(`${LOCAL_PREFIXES.sessionV1}/b`)).toBeNull();
  });

  it("on the web asks the shell for nothing", async () => {
    v1("/a", { mode: "agent", workspace: "w1", runner: "page-control-plane" });
    const forget = vi.fn(async () => undefined);
    await migrate({ desktop: false, pageAddress: PAGE, forgetResumeSecret: forget });
    expect(forget).not.toHaveBeenCalled();
    expect(localStorage.getItem(`${LOCAL_PREFIXES.sessionV1}/a`)).toBeNull();
  });
});
