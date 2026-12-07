//! The `helm` ecosystem's evidence half.
//!
//! Its layer is the chart `helm package` builds — the file set the chart's
//! `.helmignore` admits, with the `Chart.yaml` helm writes — unpacked and
//! digested, so the number is the one a chart pulled back from its OCI
//! registry gives, the planner's own bookkeeping (`.changes/`) left out of
//! both. It publishes to `<registry>/<Chart.yaml name>`. Import edges are
//! `file://` dependencies leading to another helm anchor's directory; when that
//! chart moves, each such dependency's plain `version` moves with it.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::Value;

use crate::adapters::helm::{count_dependencies, read_file_dependencies, stamp_file_dependency_versions, CHART_YAML};
use crate::fragment::UnitKey;
use crate::ledger::AnchorDigest;
use crate::release_plan::ReleasePlan;
use crate::ReleaseError;

use super::super::evidence::{AnchorEvidence, AnchorRef, EvidenceAdapter, EvidenceSession, ReadBack, SessionOptions};
use super::super::files_digest::{digest_file_set, without_bookkeeping, FileSetEntry};
use super::super::tar::{read_tar_gz, scratch_dir, strip_prefix};
use super::super::workspace::ReleaseWorkspace;

fn helm(args: &[String], what: &str) -> Result<(bool, String), ReleaseError> {
    let run = Command::new("helm")
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|err| ReleaseError::new(format!("{what}: helm could not start ({err}). Install Helm 3.8 or later.")))?;
    let stderr = String::from_utf8_lossy(&run.stderr).into_owned();
    let detail = if stderr.is_empty() { String::from_utf8_lossy(&run.stdout).into_owned() } else { stderr };
    Ok((run.status.success(), detail.trim().to_string()))
}

/// A scratch directory for one helm command, removed after `body`.
fn with_scratch<T>(body: impl FnOnce(&Path) -> Result<T, ReleaseError>) -> Result<T, ReleaseError> {
    let dir = scratch_dir("telorun-release-helm-")?;
    let result = body(&dir);
    let removed = fs::remove_dir_all(&dir);
    match removed {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound && result.is_ok() => {
            Err(ReleaseError::new(format!("{}: {err}", dir.display())))
        }
        _ => result,
    }
}

fn chart_files(dir: &Path, chart: &str, at: &str) -> Result<Vec<FileSetEntry>, ReleaseError> {
    let mut tarballs: Vec<String> = fs::read_dir(dir)
        .map_err(|err| ReleaseError::new(format!("{}: {err}", dir.display())))?
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".tgz"))
        .collect();
    tarballs.sort();
    if tarballs.len() != 1 {
        return Err(ReleaseError::new(format!("{at}: helm wrote {} charts, expected one.", tarballs.len())));
    }
    let bytes = fs::read(dir.join(&tarballs[0])).map_err(|err| ReleaseError::new(format!("{at}: {err}")))?;
    strip_prefix(read_tar_gz(&bytes, at)?, chart, at)
}

/// Copies `from` to `to`, leaving out a top-level `charts/` and `Chart.lock` of the chart itself.
fn copy_chart(from: &Path, to: &Path) -> Result<(), ReleaseError> {
    fn copy(from: &Path, to: &Path, top: bool) -> Result<(), ReleaseError> {
        let fail = |err: std::io::Error| ReleaseError::new(format!("{}: {err}", from.display()));
        fs::create_dir_all(to).map_err(fail)?;
        for entry in fs::read_dir(from).map_err(fail)? {
            let entry = entry.map_err(fail)?;
            let name = entry.file_name();
            if top && (name == "charts" || name == "Chart.lock") {
                continue;
            }
            let target = to.join(&name);
            if entry.file_type().map_err(fail)?.is_dir() {
                copy(&entry.path(), &target, false)?;
            } else {
                fs::copy(entry.path(), &target).map_err(fail)?;
            }
        }
        Ok(())
    }
    copy(from, to, true)
}

/// Scratch copy of the chart at workspace-relative `dir` with its `file://`
/// dependencies vendored into `charts/`, offline and without the working copy's
/// own `charts/` or `Chart.lock` (gitignored, stale after a version rewrite).
/// `None` when a chart in the closure has a dependency that is not `file://`:
/// that chart is packaged as it stands.
fn vendored(root: &Path, dir: &str, scratch: &Path, what: &str) -> Result<Option<PathBuf>, ReleaseError> {
    fn visit(root: &Path, relative: &str, scratch: &Path, what: &str, done: &mut BTreeSet<String>) -> Result<bool, ReleaseError> {
        if !done.insert(relative.to_string()) {
            return Ok(true);
        }
        let source = root.join(relative);
        let target = scratch.join(relative);
        copy_chart(&source, &target)?;
        let file = source.join(CHART_YAML);
        let text = fs::read_to_string(&file).map_err(|err| ReleaseError::new(format!("{}: {err}", file.display())))?;
        let dependencies = read_file_dependencies(&text, relative);
        if dependencies.len() != count_dependencies(&text) {
            return Ok(false);
        }
        for (_, dependency) in &dependencies {
            if !visit(root, dependency, scratch, what, done)? {
                return Ok(false);
            }
        }
        if !dependencies.is_empty() {
            let args = vec!["dependency".to_string(), "update".to_string(), "--skip-refresh".to_string(), target.display().to_string()];
            let (ok, detail) = helm(&args, what)?;
            if !ok {
                return Err(ReleaseError::new(format!("{what}: `helm dependency update` failed: {detail}")));
            }
            // Its `generated` stamp is the clock's; the chart's own bytes are what is digested.
            let lock = target.join("Chart.lock");
            match fs::remove_file(&lock) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
                    return Err(ReleaseError::new(format!("{}: {err}", lock.display())));
                }
                _ => {}
            }
        }
        Ok(true)
    }
    let mut done = BTreeSet::new();
    Ok(if visit(root, dir, scratch, what, &mut done)? { Some(scratch.join(dir)) } else { None })
}

pub struct HelmEvidence;

struct HelmSession<'a> {
    workspace: &'a ReleaseWorkspace,
    owners: HashMap<String, UnitKey>,
}

fn joined(dir: &str, relative: &str) -> String {
    if dir.is_empty() { relative.to_string() } else { format!("{dir}/{relative}") }
}

impl EvidenceAdapter for HelmEvidence {
    fn ecosystem(&self) -> &'static str {
        "helm"
    }

    fn needs_destination(&self) -> bool {
        true
    }

    fn open<'a>(&self, workspace: &'a ReleaseWorkspace, _options: &SessionOptions<'_>) -> Result<Box<dyn EvidenceSession + 'a>, ReleaseError> {
        let mut owners = HashMap::new();
        for unit in &workspace.units {
            for anchor in unit.anchors.iter().filter(|anchor| anchor.ecosystem == "helm") {
                owners.insert(anchor.dir.clone(), unit.key.clone());
            }
        }
        Ok(Box::new(HelmSession { workspace, owners }))
    }
}

fn not_found(detail: &str) -> bool {
    let lower = detail.to_lowercase();
    lower.contains("not found") || lower.contains("404") || lower.contains("manifest unknown")
}

impl HelmSession<'_> {
    fn imports_of(&self, reference: AnchorRef<'_>) -> Result<Vec<UnitKey>, ReleaseError> {
        let file = self.workspace.root.join(joined(&reference.anchor.dir, CHART_YAML));
        let text = fs::read_to_string(&file).map_err(|err| ReleaseError::new(format!("{}: {err}", file.display())))?;
        let mut found = BTreeSet::new();
        for (_, dir) in read_file_dependencies(&text, &reference.anchor.dir) {
            if let Some(owner) = self.owners.get(&dir) {
                if *owner != reference.unit.key {
                    found.insert(owner.clone());
                }
            }
        }
        Ok(found.into_iter().collect())
    }
}

impl EvidenceSession for HelmSession<'_> {
    fn collect(&self, reference: AnchorRef<'_>) -> Result<AnchorEvidence, ReleaseError> {
        let chart = reference.anchor.package.name.clone().unwrap_or_default();
        let entries = with_scratch(|dir| {
            let source = match vendored(&self.workspace.root, &reference.anchor.dir, &dir.join("src"), &reference.unit.key)? {
                Some(vendored) => vendored,
                None => self.workspace.root.join(&reference.anchor.dir),
            };
            let args = vec![
                "package".to_string(),
                source.display().to_string(),
                "--destination".to_string(),
                dir.display().to_string(),
            ];
            let (ok, detail) = helm(&args, &reference.unit.key)?;
            if !ok {
                return Err(ReleaseError::new(format!("{}: `helm package` failed: {detail}", reference.unit.key)));
            }
            chart_files(dir, &chart, &format!("{}'s packaged chart", reference.unit.key))
        })?;
        let entries = without_bookkeeping(entries, &reference.anchor.dir);
        let files = entries
            .iter()
            .map(|entry| if reference.anchor.dir.is_empty() { entry.path().to_string() } else { format!("{}/{}", reference.anchor.dir, entry.path()) })
            .collect();
        Ok(AnchorEvidence { layer: Some(AnchorDigest::One(digest_file_set(&entries)?)), files, imports: self.imports_of(reference)?, ..AnchorEvidence::default() })
    }

    fn imports(&self, reference: AnchorRef<'_>) -> Result<Vec<UnitKey>, ReleaseError> {
        self.imports_of(reference)
    }

    fn after_stamp(&self, reference: AnchorRef<'_>, version: &str, _plan: &ReleasePlan, _journal: &mut dyn FnMut(&str) -> Result<(), ReleaseError>) -> Result<Vec<String>, ReleaseError> {
        let mut written = Vec::new();
        for unit in &self.workspace.units {
            for anchor in &unit.anchors {
                if anchor.ecosystem != "helm" || anchor.dir == reference.anchor.dir {
                    continue;
                }
                let relative = joined(&anchor.dir, CHART_YAML);
                let file = self.workspace.root.join(&relative);
                let before = fs::read_to_string(&file).map_err(|err| ReleaseError::new(format!("{}: {err}", file.display())))?;
                let after = stamp_file_dependency_versions(&before, &anchor.dir, &reference.anchor.dir, version, &relative)?;
                if after == before {
                    continue;
                }
                fs::write(&file, &after).map_err(|err| ReleaseError::new(format!("{}: {err}", file.display())))?;
                written.push(relative);
            }
        }
        Ok(written)
    }

    fn destination(&self, reference: AnchorRef<'_>) -> Option<String> {
        let Some(Value::String(registry)) = reference.anchor.settings.get("registry") else { return None };
        let name = reference.anchor.package.name.as_ref().filter(|n| !n.is_empty())?;
        Some(format!("{}/{name}", registry.trim_end_matches('/')))
    }

    fn read_back(&self, reference: AnchorRef<'_>, version: &str, recorded: Option<&AnchorDigest>) -> Option<Result<ReadBack, ReleaseError>> {
        let Some(chart_ref) = self.destination(reference) else {
            return Some(Ok(ReadBack::Unverifiable { reason: "no registry names where the chart is published".into() }));
        };
        Some(with_scratch(|dir| {
            let args = vec![
                "pull".to_string(),
                chart_ref.clone(),
                "--version".to_string(),
                version.to_string(),
                "--destination".to_string(),
                dir.display().to_string(),
            ];
            let (ok, detail) = helm(&args, &reference.unit.key)?;
            if !ok {
                if not_found(&detail) {
                    return Ok(ReadBack::Absent);
                }
                return Err(ReleaseError::new(format!(
                    "{}: `helm pull {chart_ref} --version {version}` failed: {detail}",
                    reference.unit.key
                )));
            }
            let chart = reference.anchor.package.name.clone().unwrap_or_default();
            let layer = digest_file_set(&without_bookkeeping(chart_files(dir, &chart, &format!("{chart_ref}:{version}"))?, &reference.anchor.dir))?;
            let drift = match recorded {
                Some(AnchorDigest::One(was)) if *was == layer => Vec::new(),
                Some(_) => vec![format!("helm/{}", reference.anchor.anchor)],
                None => Vec::new(),
            };
            Ok(ReadBack::Published { layer: AnchorDigest::One(layer), drift })
        }))
    }
}
