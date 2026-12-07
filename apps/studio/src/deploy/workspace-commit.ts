import type { ProvenanceChoice } from "@telorun/deploy-protocol";

/** What the shell's `workspace_git_state` answers. */
export interface GitState {
  repository: boolean;
  commit: string | null;
  remote: string | null;
  dirty: string[];
  dirtyTotal: number;
  ignoredFiles: number;
}

/**
 * Where a deployment's source comes from, as the person is told it:
 * - `browser`: a browser-stored workspace or a Cloud working copy, deployed by its content digest and
 *   shown as not from git;
 * - `no-repository`: a folder outside git, deployed by its digest with no commit;
 * - `clean`: a folder at a commit with nothing changed;
 * - `dirty`: a folder with changes, which a deploy refuses.
 */
export type WorkspaceCommit =
  | { state: "browser" }
  | { state: "no-repository" }
  | { state: "clean"; commit: string; remote: string | null; ignoredFiles: number }
  | { state: "dirty"; commit: string; dirty: string[]; dirtyTotal: number };

export function commitOf(git: GitState | null): WorkspaceCommit {
  if (git === null) return { state: "browser" };
  if (!git.repository || git.commit === null) return { state: "no-repository" };
  if (git.dirtyTotal > 0) return { state: "dirty", commit: git.commit, dirty: git.dirty, dirtyTotal: git.dirtyTotal };
  return { state: "clean", commit: git.commit, remote: git.remote, ignoredFiles: git.ignoredFiles };
}

/** The refusal a dirty folder gets, naming why and which files. */
export function dirtyWords(commit: Extract<WorkspaceCommit, { state: "dirty" }>): string {
  const shown = commit.dirty.map((path) => `  ${path}`);
  if (commit.dirtyTotal > shown.length) shown.push(`  and ${commit.dirtyTotal - shown.length} more`);
  const many = commit.dirtyTotal === 1 ? "1 file is" : `${commit.dirtyTotal} files are`;
  return `${many} not fixed by the commit, so the deployment would not be what the commit says. Commit or discard the changes, then deploy again.\n${shown.join("\n")}`;
}

/** What a deployment records of its source. */
export function provenanceOf(commit: WorkspaceCommit, path: string | null): ProvenanceChoice | undefined {
  if (commit.state !== "clean") return path === null ? undefined : { path };
  return {
    ...(commit.remote !== null ? { repository: commit.remote } : {}),
    commit: commit.commit,
    gitIgnoredFiles: commit.ignoredFiles,
    ...(path !== null ? { path } : {}),
  };
}

/** Asks the shell about a desktop folder; only the desktop build has one. */
export async function readGitState(root: string, files: readonly string[]): Promise<GitState> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<GitState>("workspace_git_state", { root, files });
}
