//! `analyzer/version-reconciliation-conformance/`: which modules an application that reaches a
//! module at several versions loads, held to the case's literals and to a check of the same files
//! with every replaced reference rewritten.

mod in_memory_manifest_source;

use std::collections::BTreeMap;
use std::path::Path;

use in_memory_manifest_source::load_in_memory;
use serde::Deserialize;
use serde_json::Value;
use telo_analyzer::{analyze_loaded_graph, locate_diagnostic, DependencyAnalysisOptions, HostRefusal, LoadedGraph};

type Files = BTreeMap<String, Vec<String>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Case {
    id: String,
    #[serde(rename = "about")]
    _about: String,
    entry: String,
    files: Files,
    loaded: Vec<String>,
    overrides: BTreeMap<String, String>,
    version_findings: Vec<Value>,
    rewrite: Option<BTreeMap<String, String>>,
}

#[derive(Deserialize)]
struct Vectors {
    cases: Vec<Case>,
}

fn map_lines(files: &Files, change: impl Fn(&[String]) -> Vec<String>) -> Files {
    files.iter().map(|(source, lines)| (source.clone(), change(lines))).collect()
}

/// Every `imports:` map written in the opposite order.
fn reversed_imports(lines: &[String]) -> Vec<String> {
    let mut out = lines.to_vec();
    if let Some(start) = lines.iter().position(|line| line == "imports:") {
        let entries = lines[start + 1..].iter().take_while(|line| line.starts_with("  ")).count();
        out[start + 1..start + 1 + entries].reverse();
    }
    out
}

fn load(files: &Files, entry: &str) -> LoadedGraph {
    load_in_memory(files.iter().map(|(source, lines)| (source.as_str(), format!("{}\n", lines.join("\n")))), entry)
}

/// Everything `telo check` reports, each at the range it is shown at, and everything this build
/// refuses to read, in a canonical order.
fn checked(graph: &LoadedGraph) -> Vec<String> {
    let analysis = analyze_loaded_graph(graph, &DependencyAnalysisOptions { memo: None, store: None });
    let findings = analysis.diagnostics.iter().map(|diagnostic| {
        let range = locate_diagnostic(graph, diagnostic).map(|located| located.range);
        let mut finding = serde_json::to_value(diagnostic).expect("a diagnostic serializes");
        finding["range"] = serde_json::to_value(range).expect("a range serializes");
        finding.to_string()
    });
    let refusals = analysis.host_refusals.iter().map(|refusal: &HostRefusal| refusal.message(str::to_string));
    let mut out: Vec<String> = findings.chain(refusals).collect();
    out.sort();
    out
}

fn sources(graph: &LoadedGraph) -> Vec<&String> {
    graph.modules.keys().collect()
}

/// What `graph` differs from `case`'s literals in, its modules in order where `in_order`.
fn literal_failures(case: &Case, graph: &LoadedGraph, in_order: bool) -> Vec<String> {
    let mut failures = Vec::new();
    let (mut loaded, mut expected) = (sources(graph), case.loaded.iter().collect::<Vec<_>>());
    if !in_order {
        loaded.sort();
        expected.sort();
    }
    if loaded != expected {
        failures.push(format!("loads {loaded:?}, not {expected:?}"));
    }
    let overrides: BTreeMap<String, String> = graph.overrides.clone().into_iter().collect();
    if overrides != case.overrides {
        failures.push(format!("redirects {overrides:?}, not {:?}", case.overrides));
    }
    let findings: Vec<Value> =
        graph.version_diagnostics.iter().map(|finding| serde_json::to_value(finding).expect("a diagnostic serializes")).collect();
    if findings != case.version_findings {
        failures.push(format!("finds {findings:?}, not {:?}", case.version_findings));
    }
    failures
}

/// What `graph` differs in from `plain`, the load of its rewritten form.
fn rewrite_failures(graph: &LoadedGraph, plain: &LoadedGraph) -> Vec<String> {
    let mut failures = Vec::new();
    if sources(graph) != sources(plain) {
        failures.push(format!("loads {:?}, rewritten {:?}", sources(graph), sources(plain)));
    }
    let (identities, rewritten): (Vec<_>, Vec<_>) =
        (graph.module_identities.entries().collect(), plain.module_identities.entries().collect());
    if identities != rewritten {
        failures.push(format!("names {identities:?}, rewritten {rewritten:?}"));
    }
    let (found, expected) = (checked(graph), checked(plain));
    if found != expected {
        failures.push(format!("reports\n    {}\n  rewritten\n    {}", found.join("\n    "), expected.join("\n    ")));
    }
    failures
}

#[test]
fn loads_and_checks_an_application_as_if_every_reference_named_the_version_loaded() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../version-reconciliation-conformance/vectors.json");
    let text = std::fs::read_to_string(&path).expect("read the vectors");
    let Vectors { cases } = serde_json::from_str(&text).expect("the vectors parse");
    assert!(!cases.is_empty(), "no cases");
    let mut failures = Vec::new();
    for case in &cases {
        for (order, files) in [("written", case.files.clone()), ("reversed", map_lines(&case.files, reversed_imports))] {
            let graph = load(&files, &case.entry);
            let mut found = literal_failures(case, &graph, order == "written");
            if let Some(rewrite) = &case.rewrite {
                let rewritten = map_lines(&files, |lines| {
                    lines.iter().map(|line| rewrite.iter().fold(line.clone(), |text, (older, newer)| text.replace(older, newer))).collect()
                });
                found.extend(rewrite_failures(&graph, &load(&rewritten, &case.entry)));
            }
            failures.extend(found.into_iter().map(|failure| format!("{}, imports {order}: {failure}", case.id)));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
