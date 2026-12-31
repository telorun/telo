//! The `helm` ecosystem's pure half: an anchor holding a `Chart.yaml` with a
//! name and a version is one chart. Its version is the chart's `version`; a
//! chart anchored in a unit deploys that unit, so its `appVersion` carries the
//! same version and is written with it. A `file://` dependency leading to
//! another chart's directory is an import edge, and its plain `version` follows
//! that chart's own, as a cargo path dependency's does.

use std::sync::{Arc, LazyLock};

use serde_json::Value;

use crate::adapters::cargo::{normalized_path, plain_requirement};
use crate::adapter::{AnchorProbe, EcosystemAdapter, RecognizedPackage, VersionFileHandler, VersionLocationSpec};
use crate::marker_schema::{KeySchemas, KeyType, WorkspaceKeySchema};
use crate::version_files::{document_scalar, splice_scalar, splice_text};
use crate::yaml::{json_string, parse_json};
use crate::ReleaseError;

pub const CHART_YAML: &str = "Chart.yaml";

/// `version` and `appVersion` of a `Chart.yaml`, rewritten in place; an absent
/// `appVersion` is added on the line after `version`.
pub fn stamp_chart_version(text: &str, version: &str, at: &str) -> Result<Option<String>, ReleaseError> {
    let Some(node) = document_scalar(text, &["version".into()], at)?.filter(|n| n.string_value().is_some()) else {
        return Ok(None);
    };
    if let Some(app) = document_scalar(text, &["appVersion".into()], at)? {
        let (first, second) = if app.range.0 > node.range.0 { (&app, &node) } else { (&node, &app) };
        let once = splice_scalar(text, first, version, at)?;
        return splice_scalar(&once, second, version, at).map(Some);
    }
    let written = splice_scalar(text, &node, version, at)?;
    let line = format!("appVersion: {}\n", json_string(version));
    Ok(Some(match written[node.range.0..].find('\n') {
        Some(offset) => {
            let at_line = node.range.0 + offset + 1;
            splice_text(&written, at_line, at_line, &line)
        }
        None => format!("{written}\n{line}"),
    }))
}

const FILE_SCHEME: &str = "file://";

/// How many `dependencies[]` entries a chart declares, however they are fetched.
pub fn count_dependencies(text: &str) -> usize {
    match parse_json(text) {
        Ok(Value::Object(chart)) => match chart.get("dependencies") {
            Some(Value::Array(dependencies)) => dependencies.len(),
            _ => 0,
        },
        _ => 0,
    }
}

/// Each `dependencies[]` entry of a chart whose `repository` is `file://<relative
/// dir>`, with that directory resolved against `chart_dir` and normalized
/// (workspace-relative, `/`-separated). An absolute `file://` path leads out of
/// the workspace and is not listed.
pub fn read_file_dependencies(text: &str, chart_dir: &str) -> Vec<(usize, String)> {
    let Ok(Value::Object(chart)) = parse_json(text) else { return Vec::new() };
    let Some(Value::Array(dependencies)) = chart.get("dependencies") else { return Vec::new() };
    dependencies
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| {
            let relative = entry.get("repository").and_then(Value::as_str)?.strip_prefix(FILE_SCHEME)?;
            if relative.is_empty() || relative.starts_with('/') {
                return None;
            }
            Some((index, normalized_path(chart_dir, relative)))
        })
        .collect()
}

/// A `Chart.yaml` with the `version` of every `file://` dependency on the chart
/// at `target_dir` rewritten to `version`, keeping its operator. A requirement
/// that is not one plain version (`>=1.0.0 <2.0.0`, `1.x`) is left as written.
pub fn stamp_file_dependency_versions(text: &str, chart_dir: &str, target_dir: &str, version: &str, at: &str) -> Result<String, ReleaseError> {
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for (index, dir) in read_file_dependencies(text, chart_dir) {
        if dir != target_dir {
            continue;
        }
        let tokens = ["dependencies".to_string(), index.to_string(), "version".to_string()];
        let Some(node) = document_scalar(text, &tokens, at)? else { continue };
        let Some(current) = node.string_value() else { continue };
        let Some(operator) = plain_requirement(current) else { continue };
        let next = format!("{operator}{version}");
        let (start, end) = node.range;
        let plain_safe = next.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
            && next.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'));
        let written = match text.as_bytes()[start] {
            b'\'' => format!("'{next}'"),
            b'"' => json_string(&next),
            _ if plain_safe => next,
            _ => json_string(&next),
        };
        if written != text[start..end] {
            edits.push((start, end, written));
        }
    }
    edits.sort_by(|a, b| b.0.cmp(&a.0));
    let mut out = text.to_string();
    for (start, end, written) in edits {
        out = splice_text(&out, start, end, &written);
    }
    Ok(out)
}

struct ChartHandler;

impl VersionFileHandler for ChartHandler {
    fn file_name(&self) -> &'static str {
        CHART_YAML
    }

    fn read(&self, text: &str, at: &str) -> Result<Option<String>, ReleaseError> {
        Ok(document_scalar(text, &["version".into()], at)?.and_then(|node| node.string_value().map(str::to_string)))
    }

    fn write(&self, text: &str, version: &str, at: &str) -> Result<Option<String>, ReleaseError> {
        stamp_chart_version(text, version, at)
    }
}

pub struct HelmAdapter {
    handlers: Vec<Arc<dyn VersionFileHandler>>,
}

impl EcosystemAdapter for HelmAdapter {
    fn ecosystem(&self) -> &'static str {
        "helm"
    }

    fn anchor_description(&self) -> &'static str {
        "a directory holding a Chart.yaml with a name and a version"
    }

    fn keys(&self) -> KeySchemas {
        vec![(
            "registry",
            WorkspaceKeySchema {
                ty: KeyType::String,
                description: "OCI chart registry base the chart is pushed under, as `<registry>/<chart name>`.",
                examples: &["oci://ghcr.io/acme/charts"],
                entry: None,
                item_refusal: None,
            },
        )]
    }

    fn version_file(&self) -> Option<VersionLocationSpec> {
        Some(VersionLocationSpec { file: CHART_YAML.into(), pointer: None })
    }

    fn recognize(&self, probe: &AnchorProbe<'_>) -> Option<RecognizedPackage> {
        let Ok(Value::Object(chart)) = parse_json(&probe.read_file(CHART_YAML)?) else { return None };
        let name = chart.get("name").and_then(Value::as_str)?;
        chart.get("version").and_then(Value::as_str)?;
        Some(RecognizedPackage { name: Some(name.to_string()), contributes_layer: true, no_layer_reason: None, no_static_version: None, version_files: Vec::new() })
    }

    fn version_file_handlers(&self) -> Vec<Arc<dyn VersionFileHandler>> {
        self.handlers.clone()
    }
}

pub static HELM_ADAPTER: LazyLock<Arc<HelmAdapter>> =
    LazyLock::new(|| Arc::new(HelmAdapter { handlers: vec![Arc::new(ChartHandler)] }));
