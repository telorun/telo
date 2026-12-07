//! What a desktop workspace's folder says to git: its commit, its remote and whether it is clean.
//! Deploying records the commit only from a clean folder. Read-only: the index is never written
//! (`GIT_OPTIONAL_LOCKS=0`), no repository setting may run a program (`core.fsmonitor` is off), and
//! the variables that would point git at another repository are removed.

use std::path::Path;
use std::process::Stdio;

use serde::Serialize;
use tokio::io::AsyncWriteExt;

use crate::background_command::background_command;

/// How many dirty paths are named; the rest are only counted.
const NAMED_DIRTY: usize = 20;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitState {
    /// The folder lies in a git work tree with a commit.
    pub repository: bool,
    pub commit: Option<String>,
    /// `origin`'s address with any credential removed.
    pub remote: Option<String>,
    /// The first dirty paths, relative to the folder.
    pub dirty: Vec<String>,
    pub dirty_total: usize,
    /// How many of the asked files git ignores.
    pub ignored_files: usize,
}

/// What a git run answered: its exit code and both streams.
struct GitRun {
    code: Option<i32>,
    stdout: Vec<u8>,
    stderr: String,
}

impl GitRun {
    /// The words of a failure, git's own.
    fn refusal(&self, what: &str) -> String {
        let said = self.stderr.trim();
        match (said.is_empty(), self.code) {
            (false, _) => format!("git {what} failed: {said}"),
            (true, Some(code)) => format!("git {what} failed with exit code {code}."),
            (true, None) => format!("git {what} was ended by a signal."),
        }
    }
}

/// Runs git with the whole of `stdin` written while its output is read, since `check-ignore --stdin`
/// answers as it reads and both pipes would otherwise fill. Only a failure to run is an `Err`; the
/// caller decides which exit codes are answers.
async fn git(root: &Path, args: &[&str], stdin: Option<Vec<u8>>) -> Result<GitRun, String> {
    let mut command = background_command("git");
    command
        .args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=off"])
        .args(args)
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_OBJECT_DIRECTORY")
        .env_remove("GIT_COMMON_DIR")
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| format!("git could not be started: {error}"))?;
    let pipe = child.stdin.take();
    let writer = async move {
        if let (Some(bytes), Some(mut pipe)) = (stdin, pipe) {
            pipe.write_all(&bytes).await?;
            pipe.shutdown().await?;
        }
        Ok::<(), std::io::Error>(())
    };
    let (written, output) = tokio::join!(writer, child.wait_with_output());
    let output = output.map_err(|error| format!("git did not finish: {error}"))?;
    let run = GitRun { code: output.status.code(), stdout: output.stdout, stderr: String::from_utf8_lossy(&output.stderr).into_owned() };
    // A git that failed says why on its own; a write that failed beside a success is the only other cause.
    if run.code == Some(0) {
        written.map_err(|error| format!("git {} did not take its input: {error}", args[0]))?;
    }
    Ok(run)
}

/// Runs git and takes exit code 0 (and `also`) as answers; anything else is git's own refusal.
async fn git_answer(root: &Path, args: &[&str], stdin: Option<Vec<u8>>, also: &[i32]) -> Result<GitRun, String> {
    let run = git(root, args, stdin).await?;
    match run.code {
        Some(code) if code == 0 || also.contains(&code) => Ok(run),
        _ => Err(run.refusal(args[0])),
    }
}

/// Whether `folder` or a parent holds a `.git` entry (a directory, or the file a worktree or submodule has).
fn inside_git_folder(folder: &Path) -> bool {
    folder.ancestors().any(|dir| dir.join(".git").exists())
}

/// The paths of `git status --porcelain=v1 -z`: `XY path`, a rename or copy followed by its origin.
pub fn parse_status(output: &[u8]) -> Vec<String> {
    let mut paths = Vec::new();
    let mut entries = output.split(|byte| *byte == 0).filter(|entry| !entry.is_empty());
    while let Some(entry) = entries.next() {
        if entry.len() < 4 {
            continue;
        }
        let renamed = matches!(entry[0], b'R' | b'C') || matches!(entry[1], b'R' | b'C');
        paths.push(String::from_utf8_lossy(&entry[3..]).into_owned());
        if renamed {
            entries.next();
        }
    }
    paths
}

/// A remote address without the credential it may carry (`https://user:token@host/…`).
pub fn without_credential(remote: &str) -> String {
    let Some(scheme_end) = remote.find("://") else {
        return remote.to_string();
    };
    let rest = &remote[scheme_end + 3..];
    let authority_end = rest.find('/').unwrap_or(rest.len());
    match rest[..authority_end].rfind('@') {
        Some(at) => format!("{}{}", &remote[..scheme_end + 3], &rest[at + 1..]),
        None => remote.to_string(),
    }
}

/// A folder outside git, or in a repository with no commit yet, has no commit to record: it deploys
/// by its digest alone, with nothing to be dirty against. Every other failure of git is an error
/// carrying git's own words, so a repository git refuses to read never deploys unchecked.
pub async fn git_state(folder: &Path, files: &[String]) -> Result<WorkspaceGitState, String> {
    let none = WorkspaceGitState { repository: false, commit: None, remote: None, dirty: vec![], dirty_total: 0, ignored_files: 0 };
    // Git answers "not a repository" in the user's language, so the question is asked of the disk.
    if !inside_git_folder(folder) {
        return Ok(none);
    }
    let head = git_answer(folder, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], None, &[1]).await?;
    let commit = String::from_utf8_lossy(&head.stdout).trim().to_string();
    if head.code == Some(1) || commit.is_empty() {
        return Ok(none);
    }
    let status = git_answer(folder, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."], None, &[]).await?;
    let dirty = parse_status(&status.stdout);
    // Exit 1 is "no such key".
    let remote = git_answer(folder, &["config", "--get", "remote.origin.url"], None, &[1])
        .await?
        .stdout;
    let remote = Some(String::from_utf8_lossy(&remote).trim().to_string())
        .filter(|text| !text.is_empty())
        .map(|text| without_credential(&text));
    let ignored_files = if files.is_empty() {
        0
    } else {
        let mut input = Vec::new();
        for file in files {
            input.extend_from_slice(file.as_bytes());
            input.push(0);
        }
        // Exit 1 is "none ignored".
        let ignored = git_answer(folder, &["check-ignore", "-z", "--stdin"], Some(input), &[1]).await?;
        ignored.stdout.split(|byte| *byte == 0).filter(|entry| !entry.is_empty()).count()
    };
    Ok(WorkspaceGitState {
        repository: true,
        commit: Some(commit),
        remote,
        dirty_total: dirty.len(),
        dirty: dirty.into_iter().take(NAMED_DIRTY).collect(),
        ignored_files,
    })
}

#[tauri::command]
pub async fn workspace_git_state(root: String, files: Vec<String>) -> Result<WorkspaceGitState, String> {
    let folder = Path::new(&root);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(format!("{root} is no absolute folder."));
    }
    git_state(folder, &files).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_names_each_path_and_skips_a_rename_origin() {
        let output = b" M src/a.yaml\0?? new file.txt\0R  moved.yaml\0old.yaml\0";
        assert_eq!(parse_status(output), vec!["src/a.yaml", "new file.txt", "moved.yaml"]);
    }

    #[test]
    fn a_remote_loses_its_credential() {
        assert_eq!(without_credential("https://user:tok@example.com/acme/app.git"), "https://example.com/acme/app.git");
        assert_eq!(without_credential("git@example.com:acme/app.git"), "git@example.com:acme/app.git");
        assert_eq!(without_credential("https://example.com/a@b"), "https://example.com/a@b");
    }

    use std::process::Command as Sync;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn folder() -> std::path::PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!("telo-workspace-git-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn run(dir: &Path, args: &[&str]) {
        let status = Sync::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(args)
            .current_dir(dir)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    #[tokio::test]
    async fn a_folder_outside_git_has_no_repository() {
        let dir = folder();
        assert!(!git_state(&dir, &[]).await.unwrap().repository);
    }

    #[tokio::test]
    async fn a_repository_with_no_commit_deploys_as_no_repository() {
        let dir = folder();
        run(&dir, &["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        let state = git_state(&dir, &[]).await.unwrap();
        assert!(!state.repository && state.commit.is_none());
    }

    #[tokio::test]
    async fn a_repository_git_refuses_to_read_is_an_error_naming_git() {
        let dir = folder();
        run(&dir, &["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        run(&dir, &["add", "."]);
        run(&dir, &["commit", "-qm", "one"]);
        std::fs::write(dir.join(".git").join("index"), "not an index").unwrap();
        let error = git_state(&dir, &[]).await.unwrap_err();
        assert!(error.starts_with("git status failed: "), "{error}");
    }

    #[tokio::test]
    async fn a_corrupt_head_is_an_error_not_no_repository() {
        let dir = folder();
        run(&dir, &["init", "-q"]);
        std::fs::write(dir.join(".git").join("HEAD"), "garbage").unwrap();
        assert!(git_state(&dir, &[]).await.is_err());
    }

    #[tokio::test]
    async fn a_clean_repository_names_its_commit_and_counts_dirty_paths() {
        let dir = folder();
        run(&dir, &["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        run(&dir, &["add", "."]);
        run(&dir, &["commit", "-qm", "one"]);
        let clean = git_state(&dir, &[]).await.unwrap();
        assert!(clean.repository && clean.commit.is_some() && clean.dirty_total == 0);
        std::fs::write(dir.join("b.txt"), "b").unwrap();
        assert_eq!(git_state(&dir, &[]).await.unwrap().dirty, vec!["b.txt"]);
    }

    #[tokio::test]
    async fn thousands_of_ignored_files_neither_block_git_nor_go_uncounted() {
        let dir = folder();
        run(&dir, &["init", "-q"]);
        std::fs::write(dir.join(".gitignore"), "dist/\n").unwrap();
        std::fs::create_dir(dir.join("dist")).unwrap();
        let files: Vec<String> = (0..20_000).map(|n| format!("dist/a-long-generated-file-name-{n}.js")).collect();
        for file in &files {
            std::fs::write(dir.join(file), "x").unwrap();
        }
        run(&dir, &["add", ".gitignore"]);
        run(&dir, &["commit", "-qm", "one"]);
        let state = tokio::time::timeout(std::time::Duration::from_secs(60), git_state(&dir, &files)).await.expect("git deadlocked").unwrap();
        assert_eq!(state.ignored_files, 20_000);
    }
}
