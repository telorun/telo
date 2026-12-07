import { controlPlaneAddress } from "../control-plane/address";
import { LOCAL_KEYS, LOCAL_PREFIXES } from "../storage-keys";
import {
  defaultWorkspaceSessionEntry,
  type ControlPlaneBinding,
  type WorkspaceSessionEntry,
} from "./workspace-session-entry";

/** The IndexedDB database an earlier Studio kept its runner sign-in keys in. */
export const LEGACY_RUNNER_KEY_DATABASE = "telo-studio";

/** The runner ids an earlier Studio seeded, which have a control plane now. */
const LOCAL_RUNNER = "local-cli";
const PAGE_RUNNER = "page-control-plane";

export interface RunnerMigrationContext {
  storage: Storage;
  desktop: boolean;
  /** The page's control plane (browser build); null where it has none. */
  pageAddress: string | null;
  /** Where a workspace runs when its runner has no control plane now. */
  defaultBinding: ControlPlaneBinding | null;
  deleteDatabase(name: string): void;
  /** Desktop: deletes the resume secret an earlier Studio kept in the credential
   *  store for a runner and workspace (absent is success); rejects on failure. */
  forgetResumeSecret(runner: string, workspaceKey: string): Promise<void>;
}

/**
 * Rewrites what an earlier Studio kept per runner, once per load and to the
 * same result however often it runs: each `session:v1` entry becomes a `v2`
 * one and is deleted — the local runner's on This computer and the page's
 * control plane's on its address, both keeping the session; any other runner's
 * on the build's default, its session dropped — the terms accepted per runner
 * are kept for the binding that replaced it, and the runner sign-in keys'
 * database is deleted. A `v2` entry already there is kept as it is. On the
 * desktop a `v1` entry is deleted only once the shell deleted the resume secret
 * it named; a failure keeps the entry for the next load and is thrown after the
 * rest is migrated.
 */
export async function migrateRunnerStorage(ctx: RunnerMigrationContext): Promise<void> {
  const { storage } = ctx;
  const legacyKeys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(LOCAL_PREFIXES.sessionV1)) legacyKeys.push(key);
  }
  const failures: string[] = [];
  for (const key of legacyKeys) {
    const workspaceKey = key.slice(LOCAL_PREFIXES.sessionV1.length);
    const target = `${LOCAL_PREFIXES.session}${workspaceKey}`;
    const raw = storage.getItem(key);
    if (storage.getItem(target) === null) {
      const migrated = migratedEntry(raw, ctx);
      if (migrated) storage.setItem(target, JSON.stringify(migrated));
    }
    const runner = ctx.desktop ? runnerOf(raw) : null;
    if (runner !== null) {
      try {
        await ctx.forgetResumeSecret(runner, workspaceKey);
      } catch (err) {
        failures.push(`${workspaceKey}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
    }
    storage.removeItem(key);
  }
  migrateAcceptedTerms(ctx);
  ctx.deleteDatabase(LEGACY_RUNNER_KEY_DATABASE);
  if (failures.length > 0) {
    throw new Error(`A workspace's resume secret an earlier Studio kept could not be deleted: ${failures.join("; ")}`);
  }
}

/** The runner id a `v1` entry names, which its resume secret was kept under. */
function runnerOf(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const runner = (JSON.parse(raw) as { runner?: unknown } | null)?.runner;
    return typeof runner === "string" && runner !== "" ? runner : null;
  } catch {
    return null;
  }
}

function migratedEntry(raw: string | null, ctx: RunnerMigrationContext): WorkspaceSessionEntry | null {
  let parsed: unknown;
  try {
    parsed = raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const v1 = parsed as Record<string, unknown>;
  if (typeof v1.workspace !== "string" || v1.workspace === "") return null;
  const { workspace } = v1;
  if (v1.mode === "device") return { mode: "device", workspace };
  if (v1.mode !== "agent" && v1.mode !== "manual") return null;
  const resume: { resume?: "auto" | "manual" } =
    v1.resume === "auto" || v1.resume === "manual" ? { resume: v1.resume } : {};
  const sessionId = typeof v1.sessionId === "string" && v1.sessionId !== "" ? { sessionId: v1.sessionId } : {};
  const kept: ControlPlaneBinding | null =
    v1.runner === LOCAL_RUNNER && ctx.desktop
      ? { local: true }
      : v1.runner === PAGE_RUNNER && ctx.pageAddress
        ? { address: ctx.pageAddress }
        : null;
  if (kept) return { mode: v1.mode, workspace, controlPlane: kept, ...sessionId, ...resume };
  const fallback = defaultWorkspaceSessionEntry(workspace, ctx.defaultBinding);
  return fallback.mode === "device" ? fallback : { ...fallback, mode: v1.mode, ...resume };
}

/** Terms accepted per runner id become terms accepted per binding; those of a
 *  runner with no control plane now are dropped. */
function migrateAcceptedTerms(ctx: RunnerMigrationContext): void {
  const raw = ctx.storage.getItem(LOCAL_KEYS.acceptedTerms);
  if (raw === null) return;
  let map: unknown;
  try {
    map = JSON.parse(raw);
  } catch {
    ctx.storage.removeItem(LOCAL_KEYS.acceptedTerms);
    return;
  }
  if (!map || typeof map !== "object") {
    ctx.storage.removeItem(LOCAL_KEYS.acceptedTerms);
    return;
  }
  const next: Record<string, string> = {};
  for (const [key, version] of Object.entries(map as Record<string, unknown>)) {
    if (typeof version !== "string") continue;
    const binding =
      key === "local" || controlPlaneAddress(key) === key
        ? key
        : key === LOCAL_RUNNER && ctx.desktop
          ? "local"
          : key === PAGE_RUNNER
            ? ctx.pageAddress
            : null;
    if (binding !== null && next[binding] === undefined) next[binding] = version;
  }
  const written = JSON.stringify(next);
  if (written !== raw) ctx.storage.setItem(LOCAL_KEYS.acceptedTerms, written);
}
