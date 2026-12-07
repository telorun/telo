//! The helm evidence of a chart with `file://` dependencies — the Rust half of
//! `tests/node/evidence.test.ts`'s "helm evidence with file:// dependencies".

use std::fs;
use std::path::Path;
use std::process::Command;

use serde_json::Map;

use telorun_release::ledger::Ledger;
use telorun_release::node::adapters::helm_evidence::HelmEvidence;
use telorun_release::node::evidence::{AnchorRef, EvidenceAdapter, SessionOptions};
use telorun_release::node::workspace::{load_release_workspace, LoadOptions};
use telorun_release::release_settings::ReadReleaseOptions;
use telorun_release::shipped_adapters;

fn helm_at_hand() -> bool {
    Command::new("helm").args(["version", "--short"]).output().map(|run| run.status.success()).unwrap_or(false)
}

fn chart_repo(dependency_value: &str, extra: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("a temp dir");
    let mut files: Vec<(&str, String)> = vec![
        ("telo-workspace.yaml", "release:\n  ecosystems: { helm: { registry: oci://registry.example/charts } }\n  units:\n    - { path: dep, ecosystem: { helm: chart } }\n    - { path: app, ecosystem: { helm: chart } }\n".into()),
        ("dep/chart/Chart.yaml", "apiVersion: v2\nname: dep\nversion: 1.0.0\nappVersion: 1.0.0\n".into()),
        ("dep/chart/values.yaml", format!("a: {dependency_value}\n")),
        ("app/chart/Chart.yaml", "apiVersion: v2\nname: app\nversion: 1.0.0\nappVersion: 1.0.0\ndependencies:\n  - { name: dep, version: 1.0.0, repository: file://../../dep/chart }\n".into()),
    ];
    files.extend(extra.iter().map(|(path, text)| (*path, text.to_string())));
    for (path, text) in files {
        let file = dir.path().join(path);
        fs::create_dir_all(file.parent().expect("a parent")).expect("a directory");
        fs::write(file, text).expect("a file");
    }
    dir
}

fn collect_app(root: &Path) -> (String, Vec<String>) {
    let adapters = shipped_adapters();
    let ws = load_release_workspace(root, &LoadOptions { adapters: &adapters, ecosystem_hosts: &ReadReleaseOptions::default(), read_marker: None, command: "telo-release" })
        .expect("the workspace loads");
    let ledger = Ledger::default();
    let session = HelmEvidence.open(&ws, &SessionOptions { ledger: &ledger, argv: &Map::new() }).expect("opens");
    let unit = ws.units.iter().find(|u| u.key == "app").expect("the unit");
    let found = session.collect(AnchorRef { unit, anchor: &unit.anchors[0] }).expect("collected");
    (format!("{:?}", found.layer), found.files)
}

#[test]
fn vendors_the_dependency_ignoring_a_stale_lock_and_charts_dir_and_digests_deterministically() {
    if !helm_at_hand() {
        return;
    }
    let (clean, files) = collect_app(chart_repo("1", &[]).path());
    assert!(files.contains(&"app/chart/charts/dep/values.yaml".to_string()), "{files:?}");
    assert!(!files.contains(&"app/chart/Chart.lock".to_string()));
    assert_eq!(collect_app(chart_repo("1", &[]).path()).0, clean);
    let stale = chart_repo("1", &[("app/chart/Chart.lock", "dependencies: []\ndigest: stale\ngenerated: \"2000-01-01T00:00:00Z\"\n"), ("app/chart/charts/old.tgz", "x")]);
    assert_eq!(collect_app(stale.path()).0, clean);
    assert_ne!(collect_app(chart_repo("2", &[]).path()).0, clean);
}
