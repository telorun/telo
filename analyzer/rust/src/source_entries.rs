//! A module's **sources** — the `sources:` block on a `Telo.Library` or
//! `Telo.Application` doc, saying where every staged file comes from. Mirrors
//! `../../nodejs/src/source-entries.ts`, and is kept rule for rule with it: a
//! kernel refuses to read a staged file whenever the block has a problem, so a
//! rule one reader applies and the other does not is a file one kernel reads and
//! the other refuses.
//!
//! One part of the Node reader has no counterpart: `ignorePins` serves the one
//! writer of pins, `telo release stage --pin`, which this runtime does not carry. One part is
//! added: the identity formats (`purl`, `cpe`, `vcs`) the Node half leaves to the owner doc's
//! JSON Schema are checked here too, each marked `owner_schema`, since a kernel refuses a
//! staged file whenever the block has a problem and has no schema pass of its own.

use std::collections::HashMap;

use serde_json::{Map, Value};
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::native_entries::{
    lies_beneath, native_directories_of, native_directory_holding, normalize_native_path, PathVerdict,
};
use crate::telo_format::{describe_failure, format_failure};

const SOURCE_KEYS: [&str; 10] =
    ["version", "purl", "cpe", "vcs", "contains", "url", "archive", "notices", "entries", "build"];
const CONTAINED_KEYS: [&str; 4] = ["purl", "version", "cpe", "vcs"];
const VCS_KEYS: [&str; 2] = ["url", "revision"];
const BUILD_KEYS: [&str; 2] = ["cargo", "inputs"];
const URL_PLACEHOLDERS: [&str; 2] = ["version", "upstream"];
const FILE_KEYS: [&str; 4] = ["upstream", "member", "sha256", "executable"];

/// The archive formats an upstream may be.
pub const SOURCE_ARCHIVE_FORMATS: [&str; 1] = ["tar.gz"];

/// What a file entry is pinned by.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourcePin {
    /// Lowercase hex digest of the file's bytes.
    pub sha256: String,
    pub executable: bool,
}

/// What a directory entry is pinned by.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceDirectoryPin {
    /// Lowercase hex digest over the directory's sorted entry lines.
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SourceEntry {
    File {
        /// The key as written, for diagnostic paths.
        key: String,
        /// Module-root-relative POSIX path, normalized.
        path: String,
        upstream: String,
        /// Path of the file inside the archive.
        member: String,
        /// Absent until `telo release stage --pin` writes it.
        pin: Option<SourcePin>,
    },
    /// An entry whose path is a `native:` directory (`entry: directory`).
    Directory {
        key: String,
        path: String,
        upstream: String,
        /// Path of the directory inside the archive.
        member: String,
        /// Whether its digest tells an executable file apart.
        execute_bits: bool,
        /// Absent until `telo release stage --pin` writes it.
        pin: Option<SourceDirectoryPin>,
    },
    Link {
        key: String,
        path: String,
        /// The link target, exactly as the link stores it.
        target: String,
        /// The module-relative path the target resolves to.
        resolved: String,
    },
}

impl SourceEntry {
    pub fn key(&self) -> &str {
        match self {
            SourceEntry::File { key, .. } | SourceEntry::Directory { key, .. } | SourceEntry::Link { key, .. } => key,
        }
    }

    pub fn path(&self) -> &str {
        match self {
            SourceEntry::File { path, .. } | SourceEntry::Directory { path, .. } | SourceEntry::Link { path, .. } => path,
        }
    }
}

/// How a source's files are built in this repository, keyed by build system.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceBuild {
    /// Module-root-relative directory of the Cargo crate, normalized.
    pub cargo: String,
    pub inputs: Option<String>,
}

/// The repository and commit a component is built from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceVcs {
    /// `git+https://<host>/<path>`, no revision.
    pub url: String,
    /// The full commit id.
    pub revision: String,
}

/// Code linked or bundled into a source's staged files, as its author declares it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceContained {
    pub purl: String,
    pub version: String,
    pub cpe: Option<String>,
    pub vcs: Option<SourceVcs>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModuleSource {
    pub name: String,
    pub version: String,
    /// Versionless package URL; absent only on a source built from a crate.
    pub purl: Option<String>,
    pub cpe: Option<String>,
    pub vcs: Option<SourceVcs>,
    pub contains: Vec<SourceContained>,
    pub url: String,
    pub archive: String,
    pub notices: Vec<String>,
    pub entries: Vec<SourceEntry>,
    pub build: Option<SourceBuild>,
}

/// Why part of the block could not be read. `code` is the Node reader's:
/// `SHAPE`, or the diagnostic `telo check` reports.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceProblem {
    pub code: &'static str,
    pub path: String,
    pub message: String,
    /// A rule the Node reader leaves to the owner doc's JSON Schema (an identity's format), which
    /// this reader checks itself because a kernel refuses the block whole. `validate_source_entries`
    /// leaves it to the schema's own report, as Node's does.
    pub owner_schema: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModuleSources {
    pub sources: Vec<ModuleSource>,
    pub problems: Vec<SourceProblem>,
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_inputs_digest(value: &str) -> bool {
    value.strip_prefix("sha256-").is_some_and(|rest| {
        rest.len() == 43 && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

fn is_source_name(name: &str) -> bool {
    name.bytes().next().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'.' | b'-'))
}

fn is_loopback_host(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") || host == "[::1]" {
        return true;
    }
    let octets: Vec<&str> = host.split('.').collect();
    octets.len() == 4
        && octets[0] == "127"
        && octets
            .iter()
            .all(|o| !o.is_empty() && o.len() <= 3 && o.bytes().all(|b| b.is_ascii_digit()))
}

/// The URL an entry is fetched from: substitution only.
pub fn resolve_source_url(source: &ModuleSource, upstream: &str) -> String {
    source.url.replace("{version}", &source.version).replace("{upstream}", upstream)
}

/// Why a url may not be fetched from, or `None` when it may: https, or plain
/// http to a loopback host.
pub fn source_url_problem(url: &str) -> Option<(&'static str, String)> {
    let Some((scheme, rest)) = url.split_once("://") else {
        return Some((
            "SOURCE_INVALID",
            format!("url '{url}' is not an absolute URL. Write an https:// URL template."),
        ));
    };
    let valid_scheme = scheme.bytes().next().is_some_and(|b| b.is_ascii_alphabetic())
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'));
    if !valid_scheme {
        return Some((
            "SOURCE_INVALID",
            format!("url '{url}' is not an absolute URL. Write an https:// URL template."),
        ));
    }
    let scheme = scheme.to_ascii_lowercase();
    if scheme == "https" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let host = if host_port.starts_with('[') {
        host_port.find(']').map_or(host_port, |end| &host_port[..=end])
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if scheme == "http" && is_loopback_host(host) {
        return None;
    }
    Some((
        "SOURCE_URL_INSECURE",
        format!(
            "url '{url}' is fetched over {scheme}, where the archive could be altered on the way. \
             Use https; plain http is accepted only for a loopback host (localhost, 127.0.0.0/8, [::1])."
        ),
    ))
}

fn normalized(raw: &str) -> Option<String> {
    match normalize_native_path(raw) {
        PathVerdict::Path(path) => Some(path),
        _ => None,
    }
}

/// Resolve a link target against the link's own directory, confined to the module.
fn resolve_link_target(link_path: &str, target: &str) -> Option<String> {
    if target.starts_with('/') || target.starts_with('\\') {
        return None;
    }
    let dir = link_path.rfind('/').map_or("", |slash| &link_path[..slash]);
    if dir.is_empty() {
        normalized(target)
    } else {
        normalized(&format!("{dir}/{target}"))
    }
}

fn vcs_shape_ok(value: Option<&Value>) -> bool {
    match value {
        None => true,
        Some(Value::Object(vcs)) => {
            vcs.get("url").is_some_and(Value::is_string)
                && vcs.get("revision").is_some_and(Value::is_string)
                && vcs.keys().all(|key| VCS_KEYS.contains(&key.as_str()))
        }
        Some(_) => false,
    }
}

fn read_vcs(value: Option<&Value>) -> Option<SourceVcs> {
    let vcs = value?.as_object()?;
    Some(SourceVcs {
        url: vcs.get("url")?.as_str()?.to_string(),
        revision: vcs.get("revision")?.as_str()?.to_string(),
    })
}

fn shape_ok(raw: &Map<String, Value>) -> bool {
    let build_ok = match raw.get("build") {
        None => true,
        Some(Value::Object(build)) => {
            build.get("cargo").is_some_and(Value::is_string)
                && build.get("inputs").map_or(true, Value::is_string)
                && build.keys().all(|key| BUILD_KEYS.contains(&key.as_str()))
        }
        Some(_) => false,
    };
    let identity_ok = raw.get("purl").map_or(true, Value::is_string)
        && raw.get("cpe").map_or(true, Value::is_string)
        && vcs_shape_ok(raw.get("vcs"))
        && match raw.get("contains") {
            None => true,
            Some(Value::Array(items)) => items.iter().all(|item| {
                item.as_object().is_some_and(|item| {
                    item.get("purl").is_some_and(Value::is_string)
                        && item.get("version").is_some_and(Value::is_string)
                        && item.get("cpe").map_or(true, Value::is_string)
                        && vcs_shape_ok(item.get("vcs"))
                        && item.keys().all(|key| CONTAINED_KEYS.contains(&key.as_str()))
                })
            }),
            Some(_) => false,
        };
    raw.get("version").is_some_and(Value::is_string)
        && identity_ok
        && raw.get("url").is_some_and(Value::is_string)
        && raw
            .get("archive")
            .and_then(Value::as_str)
            .is_some_and(|archive| SOURCE_ARCHIVE_FORMATS.contains(&archive))
        && raw
            .get("notices")
            .and_then(Value::as_array)
            .is_some_and(|notices| !notices.is_empty() && notices.iter().all(Value::is_string))
        && raw.get("entries").is_some_and(Value::is_object)
        && build_ok
        && raw.keys().all(|key| SOURCE_KEYS.contains(&key.as_str()))
}

/// Read the `sources:` block off an owner document. A source or entry with any
/// problem is left out, never read partially.
pub fn read_module_sources(owner: &Value) -> ModuleSources {
    let mut out = ModuleSources::default();
    let Some(declared) = owner.get("sources") else {
        return out;
    };
    let schema_rule = std::cell::Cell::new(false);
    let mut problem = |code: &'static str, path: String, message: String| {
        out.problems.push(SourceProblem { code, path, message, owner_schema: schema_rule.get() })
    };
    let Some(declared) = declared.as_object() else {
        problem("SHAPE", "sources".into(), "sources: expected a map of source name to source.".into());
        return out;
    };

    let directories = native_directories_of(owner);
    let mut sources = Vec::new();
    let mut producers: Vec<(String, String, String)> = Vec::new();
    for (name, raw) in declared {
        let at = append_concrete_key("sources", name);
        let label = format!("source '{name}'");
        let Some(raw) = raw.as_object() else {
            problem("SHAPE", at, format!("{label}: expected an object."));
            continue;
        };
        if !shape_ok(raw) {
            problem(
                "SHAPE",
                at,
                format!(
                    "{label}: a source is {{ version, purl?, cpe?, vcs? {{ url, revision }}, contains? [{{ purl, version, cpe?, vcs? }}], url, archive ({}), notices (non-empty list), entries, build? {{ cargo, inputs? }} }} and nothing else.",
                    SOURCE_ARCHIVE_FORMATS.join(" | ")
                ),
            );
            continue;
        }

        let mut valid = true;
        if !is_source_name(name) {
            problem(
                "SOURCE_INVALID",
                at.clone(),
                format!(
                    "{label}: the name is not a canonical token. Use lowercase letters, digits, '.', '-' or '_', starting with a letter or digit."
                ),
            );
            valid = false;
        }
        let version = raw["version"].as_str().unwrap_or_default();
        let url = raw["url"].as_str().unwrap_or_default();
        for (key, value) in [("version", version), ("url", url)] {
            if value.trim().is_empty() {
                problem("SOURCE_INVALID", append_concrete_key(&at, key), format!("{label}: '{key}' must not be empty."));
                valid = false;
            }
        }
        let purl = raw.get("purl").and_then(Value::as_str);
        if purl.is_none() && !raw.contains_key("build") {
            problem(
                "SCHEMA_VIOLATION",
                at.clone(),
                format!(
                    "{at} is fetched from a url and names no purl. Add the package URL its files are a release of, e.g. purl: pkg:npm/%40scope/name"
                ),
            );
            valid = false;
        }
        // The owner doc's JSON Schema checks the formats on the Node side; this crate has none.
        let mut identities: Vec<(String, &str, &str)> = Vec::new();
        if let Some(purl) = purl {
            identities.push((format!("{at}.purl"), "package-url", purl));
        }
        let cpe = raw.get("cpe").and_then(Value::as_str);
        if let Some(cpe) = cpe {
            identities.push((format!("{at}.cpe"), "cpe", cpe));
        }
        let vcs = read_vcs(raw.get("vcs"));
        if let Some(vcs) = raw.get("vcs") {
            identities.push((format!("{at}.vcs.url"), "vcs-url", vcs["url"].as_str().unwrap_or_default()));
            identities.push((format!("{at}.vcs.revision"), "vcs-revision", vcs["revision"].as_str().unwrap_or_default()));
        }
        let contains: Vec<SourceContained> = raw
            .get("contains")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .enumerate()
                    .map(|(index, item)| {
                        let purl = item["purl"].as_str().unwrap_or_default();
                        let version = item["version"].as_str().unwrap_or_default();
                        let cpe = item.get("cpe").and_then(Value::as_str);
                        identities.push((format!("{at}.contains[{index}].purl"), "package-url", purl));
                        if let Some(cpe) = cpe {
                            identities.push((format!("{at}.contains[{index}].cpe"), "cpe", cpe));
                        }
                        if let Some(vcs) = item.get("vcs") {
                            identities.push((format!("{at}.contains[{index}].vcs.url"), "vcs-url", vcs["url"].as_str().unwrap_or_default()));
                            identities.push((
                                format!("{at}.contains[{index}].vcs.revision"),
                                "vcs-revision",
                                vcs["revision"].as_str().unwrap_or_default(),
                            ));
                        }
                        if version.trim().is_empty() {
                            problem(
                                "SCHEMA_VIOLATION",
                                format!("{at}.contains[{index}].version"),
                                format!(
                                    "{at}.contains[{index}].version must not be empty. Name the version of {purl} the staged files carry."
                                ),
                            );
                            valid = false;
                        }
                        SourceContained {
                            purl: purl.to_string(),
                            version: version.to_string(),
                            cpe: cpe.map(str::to_string),
                            vcs: read_vcs(item.get("vcs")),
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        schema_rule.set(true);
        for (path, format, value) in identities {
            if let Some(failure) = format_failure(format, value) {
                problem("SCHEMA_VIOLATION", path.clone(), format!("{path} {}", describe_failure(format, value, &failure)));
                valid = false;
            }
        }
        schema_rule.set(false);
        let mut rest = url;
        while let Some(open) = rest.find('{') {
            let after = &rest[open + 1..];
            let Some(close) = after.find('}') else { break };
            let placeholder = &after[..close];
            if placeholder.contains('{') {
                rest = &after[placeholder.rfind('{').unwrap_or(0)..];
                continue;
            }
            if !URL_PLACEHOLDERS.contains(&placeholder) {
                problem(
                    "SOURCE_URL_PLACEHOLDER_UNKNOWN",
                    format!("{at}.url"),
                    format!(
                        "{label}: the url placeholder '{{{placeholder}}}' is not recognized. A url template may use only {{version}} (the source's version) and {{upstream}} (each entry's upstream)."
                    ),
                );
                valid = false;
            }
            rest = &after[close + 1..];
        }
        if !url.trim().is_empty() {
            if let Some((code, detail)) = source_url_problem(url) {
                problem(code, format!("{at}.url"), format!("{label}: {detail}"));
                valid = false;
            }
        }
        let mut notices = Vec::new();
        for (index, notice) in raw["notices"].as_array().into_iter().flatten().enumerate() {
            match normalize_native_path(notice.as_str().unwrap_or_default().trim()) {
                PathVerdict::Path(path) => {
                    let holder = directories
                        .iter()
                        .find(|directory| directory.path == path)
                        .or_else(|| native_directory_holding(&directories, &path));
                    match holder {
                        None => notices.push(path),
                        Some(holder) => {
                            problem(
                                "SOURCE_INVALID",
                                format!("{at}.notices[{index}]"),
                                format!(
                                    "{label}: notice '{}' lies in the native directory '{}', which ships only to its platform. A notice ships to every consumer — keep it outside that directory.",
                                    notice.as_str().unwrap_or_default(),
                                    holder.path
                                ),
                            );
                            valid = false;
                        }
                    }
                }
                PathVerdict::Invalid(detail) | PathVerdict::Escape(detail) => {
                    problem("SOURCE_INVALID", format!("{at}.notices[{index}]"), format!("{label}: notice {detail}"));
                    valid = false;
                }
            }
        }

        let mut build = None;
        if let Some(Value::Object(raw_build)) = raw.get("build") {
            let written = raw_build["cargo"].as_str().unwrap_or_default().trim();
            let inputs = raw_build.get("inputs").and_then(Value::as_str);
            let verdict = if matches!(written, "" | "." | "./" | "/") {
                PathVerdict::Path(String::new())
            } else {
                normalize_native_path(written)
            };
            match verdict {
                PathVerdict::Path(cargo) => {
                    if inputs.is_some_and(|inputs| !is_inputs_digest(inputs)) {
                        problem(
                            "SOURCE_INVALID",
                            format!("{at}.build.inputs"),
                            format!(
                                "{label}: build.inputs must be a digest of the form sha256-<43 base64url characters> — run `telo release stage --pin` to write it."
                            ),
                        );
                        valid = false;
                    } else {
                        build = Some(SourceBuild { cargo, inputs: inputs.map(str::to_string) });
                    }
                }
                PathVerdict::Escape(_) => {
                    problem(
                        "SOURCE_INVALID",
                        format!("{at}.build.cargo"),
                        format!(
                            "{label}: build.cargo '{written}' is not a directory inside the module. Name the crate relative to the directory holding telo.yaml; code outside the module reaches its digest as a path dependency of that crate."
                        ),
                    );
                    valid = false;
                }
                PathVerdict::Invalid(_) => {
                    problem(
                        "SOURCE_INVALID",
                        format!("{at}.build.cargo"),
                        format!("{label}: build.cargo '{written}' does not name one module-relative directory."),
                    );
                    valid = false;
                }
            }
        }

        let raw_entries = raw["entries"].as_object().cloned().unwrap_or_default();
        let mut entry_paths: HashMap<String, String> = HashMap::new();
        let mut path_of_key: HashMap<String, String> = HashMap::new();
        for key in raw_entries.keys() {
            let entry_at = append_concrete_key(&format!("{at}.entries"), key);
            match normalize_native_path(key.trim()) {
                PathVerdict::Path(path) => {
                    if let Some(other) = entry_paths.get(&path) {
                        problem(
                            "SOURCE_ENTRY_DUPLICATE",
                            entry_at,
                            format!("{label} entry '{key}': path '{path}' is also produced by entry '{other}'."),
                        );
                        valid = false;
                        continue;
                    }
                    entry_paths.insert(path.clone(), key.clone());
                    path_of_key.insert(key.clone(), path);
                }
                PathVerdict::Invalid(detail) | PathVerdict::Escape(detail) => {
                    problem("SOURCE_ENTRY_INVALID", entry_at, format!("{label} entry '{key}': {detail}"));
                    valid = false;
                }
            }
        }

        let mut entries = Vec::new();
        let mut links: Vec<(String, String, String)> = Vec::new();
        for (key, value) in &raw_entries {
            let Some(path) = path_of_key.get(key).cloned() else { continue };
            let entry_at = append_concrete_key(&format!("{at}.entries"), key);
            let entry_label = format!("{label} entry '{key}'");
            let Some(value) = value.as_object() else {
                problem("SHAPE", entry_at, format!("{entry_label}: expected an object."));
                valid = false;
                continue;
            };
            let file_keys: Vec<&str> = FILE_KEYS.iter().copied().filter(|k| value.contains_key(*k)).collect();
            let is_link = value.contains_key("target");
            let directory = directories.iter().find(|directory| directory.path == path);
            if directory.is_some() && (is_link || value.contains_key("executable")) {
                let (key, why) = if is_link {
                    ("target", "")
                } else {
                    ("executable", " The pin covers each file's own execute bit.")
                };
                problem(
                    "SOURCE_ENTRY_INVALID",
                    entry_at,
                    format!(
                        "{entry_label}: native: names '{path}' as a directory, so the entry is upstream, member and sha256 — remove '{key}'.{why}"
                    ),
                );
                valid = false;
                continue;
            }
            if is_link && !file_keys.is_empty() {
                let listed: Vec<String> = file_keys.iter().map(|k| format!("'{k}'")).collect();
                problem(
                    "SOURCE_ENTRY_INVALID",
                    entry_at,
                    format!(
                        "{entry_label}: an entry is either a link (target) or a file (upstream, member, sha256, executable) — remove {} or 'target'.",
                        listed.join(", ")
                    ),
                );
                valid = false;
                continue;
            }
            let strings: &[&str] = if is_link { &["target"] } else { &["upstream", "member"] };
            if strings.iter().any(|k| !value.get(*k).is_some_and(Value::is_string))
                || value.get("sha256").is_some_and(|v| !v.is_string())
                || value.get("executable").is_some_and(|v| !v.is_boolean())
            {
                problem("SHAPE", entry_at, format!("{entry_label}: expected a file or a link entry."));
                valid = false;
                continue;
            }
            let blank: Vec<&str> = strings
                .iter()
                .copied()
                .filter(|k| value[*k].as_str().unwrap_or_default().trim().is_empty())
                .collect();
            if !blank.is_empty() {
                for k in blank {
                    problem("SOURCE_ENTRY_INVALID", append_concrete_key(&entry_at, k), format!("{entry_label}: '{k}' must not be empty."));
                }
                valid = false;
                continue;
            }
            if is_link {
                links.push((key.clone(), path, value["target"].as_str().unwrap_or_default().to_string()));
                continue;
            }
            let sha256 = value.get("sha256").and_then(Value::as_str);
            let executable = value.get("executable").and_then(Value::as_bool);
            if sha256.is_some_and(|sha| !is_sha256_hex(sha)) {
                problem(
                    "SOURCE_ENTRY_INVALID",
                    format!("{entry_at}.sha256"),
                    format!("{entry_label}: sha256 must be 64 lowercase hex characters — run `telo release stage --pin` to write it."),
                );
                valid = false;
                continue;
            }
            if let Some(directory) = directory {
                entries.push(SourceEntry::Directory {
                    key: key.clone(),
                    path,
                    upstream: value["upstream"].as_str().unwrap_or_default().to_string(),
                    member: value["member"].as_str().unwrap_or_default().to_string(),
                    execute_bits: directory.execute_bits,
                    pin: sha256.map(|sha256| SourceDirectoryPin { sha256: sha256.to_string() }),
                });
                continue;
            }
            if sha256.is_some() != executable.is_some() {
                problem(
                    "SOURCE_ENTRY_INVALID",
                    entry_at,
                    format!("{entry_label}: a pin is sha256 and executable together — run `telo release stage --pin` to write both."),
                );
                valid = false;
                continue;
            }
            entries.push(SourceEntry::File {
                key: key.clone(),
                path,
                upstream: value["upstream"].as_str().unwrap_or_default().to_string(),
                member: value["member"].as_str().unwrap_or_default().to_string(),
                pin: sha256.zip(executable).map(|(sha256, executable)| SourcePin {
                    sha256: sha256.to_string(),
                    executable,
                }),
            });
        }

        let mut link_targets: HashMap<String, String> = HashMap::new();
        for (key, path, target) in &links {
            let target_at = format!("{}.target", append_concrete_key(&format!("{at}.entries"), key));
            let resolved = resolve_link_target(path, target);
            if resolved.as_deref() == Some(path.as_str()) {
                problem(
                    "SOURCE_LINK_CYCLE",
                    target_at,
                    format!("{label} entry '{key}': link target '{target}' resolves to the link itself."),
                );
                valid = false;
                continue;
            }
            let Some(resolved) = resolved.filter(|resolved| entry_paths.contains_key(resolved)) else {
                let described = resolve_link_target(path, target)
                    .map_or("a path outside the module".to_string(), |r| format!("'{r}'"));
                problem(
                    "SOURCE_LINK_TARGET_UNRESOLVED",
                    target_at,
                    format!(
                        "{label} entry '{key}': link target '{target}' resolves, relative to the link's directory, to {described}, which is not another entry of this source."
                    ),
                );
                valid = false;
                continue;
            };
            if directories.iter().any(|directory| directory.path == resolved) {
                problem(
                    "SOURCE_LINK_TARGET_UNRESOLVED",
                    target_at,
                    format!(
                        "{label} entry '{key}': link target '{target}' resolves to the native directory '{resolved}'. A link names a file."
                    ),
                );
                valid = false;
                continue;
            }
            link_targets.insert(path.clone(), resolved.clone());
            entries.push(SourceEntry::Link {
                key: key.clone(),
                path: path.clone(),
                target: target.clone(),
                resolved,
            });
        }
        for (key, path, _) in &links {
            let Some(first) = link_targets.get(path) else { continue };
            let mut chain = vec![path.clone()];
            let mut next = Some(first.clone());
            while let Some(current) = next {
                if chain.contains(&current) {
                    let rendered: Vec<String> = chain.iter().map(|p| format!("'{p}'")).collect();
                    problem(
                        "SOURCE_LINK_CYCLE",
                        format!("{}.target", append_concrete_key(&format!("{at}.entries"), key)),
                        format!(
                            "{label} entry '{key}': the link never reaches a file — it cycles through {} → '{current}'. A link chain must end at a file entry.",
                            rendered.join(" → ")
                        ),
                    );
                    valid = false;
                    break;
                }
                next = link_targets.get(&current).cloned();
                chain.push(current);
            }
        }

        for entry in &entries {
            let entry_at = append_concrete_key(&format!("{at}.entries"), entry.key());
            if let Some((_, other_source, _)) = producers.iter().find(|(path, _, _)| path == entry.path()) {
                problem(
                    "SOURCE_ENTRY_DUPLICATE",
                    entry_at,
                    format!(
                        "{label} entry '{}': path '{}' is also produced by source '{other_source}'. Each staged file has exactly one source.",
                        entry.key(),
                        entry.path()
                    ),
                );
                valid = false;
                continue;
            }
            let nested = producers.iter().find_map(|(path, source, key)| {
                if lies_beneath(entry.path(), path) {
                    Some((format!("runs through '{path}' as a directory"), path, source, key))
                } else if lies_beneath(path, entry.path()) {
                    Some((format!("is a directory that '{path}' runs through"), path, source, key))
                } else {
                    None
                }
            });
            if let Some((relation, path, source, key)) = nested {
                let outer = if path.len() < entry.path().len() { path } else { entry.path() };
                let why = if directories.iter().any(|directory| directory.path == *outer) {
                    format!("The native directory '{outer}' is staged whole from one archive, so no other entry may lie in it — give each entry its own path.")
                } else {
                    "A staged path cannot be both a file and a directory — give each entry its own path.".to_string()
                };
                problem(
                    "SOURCE_ENTRY_NESTED",
                    entry_at,
                    format!(
                        "{label} entry '{}': path '{}' {relation}, and source '{source}' entry '{key}' produces '{path}'. {why}",
                        entry.key(),
                        entry.path()
                    ),
                );
                valid = false;
                continue;
            }
            producers.push((entry.path().to_string(), name.clone(), entry.key().to_string()));
        }

        if !valid {
            continue;
        }
        sources.push(ModuleSource {
            name: name.clone(),
            version: version.to_string(),
            purl: purl.map(str::to_string),
            cpe: cpe.map(str::to_string),
            vcs,
            contains,
            url: url.to_string(),
            archive: raw["archive"].as_str().unwrap_or_default().to_string(),
            notices,
            entries,
            build,
        });
    }
    drop(problem);
    out.sources = sources;
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SHA: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn owner(url: &str, entries: Value) -> Value {
        json!({ "sources": { "addon": {
            "version": "1.0.0", "purl": "pkg:generic/addon", "url": url, "archive": "tar.gz", "notices": ["./LICENSE"], "entries": entries,
        } } })
    }

    fn codes(owner: &Value) -> Vec<&'static str> {
        read_module_sources(owner).problems.iter().map(|p| p.code).collect()
    }

    #[test]
    fn reads_a_valid_block() {
        let read = read_module_sources(&owner(
            "https://example.test/{version}/{upstream}.tar.gz",
            json!({
                "./native/libx.so.1": { "upstream": "x", "member": "libx.so.1", "sha256": SHA, "executable": false },
                "./native/libx.so": { "target": "libx.so.1" },
            }),
        ));
        assert_eq!(read.problems, []);
        let entries = &read.sources[0].entries;
        assert!(entries.iter().any(|e| matches!(e, SourceEntry::Link { resolved, .. } if resolved == "native/libx.so.1")));
    }

    #[test]
    fn reports_what_the_node_reader_reports() {
        let file = json!({ "upstream": "x", "member": "m", "sha256": SHA, "executable": false });
        assert_eq!(codes(&owner("http://example.test/x.tgz", json!({ "a": file }))), ["SOURCE_URL_INSECURE"]);
        assert_eq!(codes(&owner("http://127.0.0.1:8080/x.tgz", json!({ "a": file }))), Vec::<&str>::new());
        assert_eq!(codes(&owner("https://e.test/{os}.tgz", json!({ "a": file }))), ["SOURCE_URL_PLACEHOLDER_UNKNOWN"]);
        assert_eq!(
            codes(&owner("https://e.test/x.tgz", json!({ "a": { "target": "b" }, "b": { "target": "a" } }))),
            ["SOURCE_LINK_CYCLE", "SOURCE_LINK_CYCLE"]
        );
        assert_eq!(codes(&owner("https://e.test/x.tgz", json!({ "a": file, "a/b": file }))), ["SOURCE_ENTRY_NESTED"]);
        assert_eq!(
            codes(&owner("https://e.test/x.tgz", json!({ "a": { "upstream": "x", "member": "m", "sha256": "ABC", "executable": false } }))),
            ["SOURCE_ENTRY_INVALID"]
        );
        assert_eq!(codes(&json!({ "sources": { "addon": { "version": "1", "url": "https://e.test", "notices": ["L"], "entries": {} } } })), ["SHAPE"]);
    }

    #[test]
    fn requires_a_purl_unless_the_source_is_built_and_checks_the_identity_formats() {
        let source = |extra: Value| {
            let mut source = json!({ "version": "1", "url": "https://e.test/x.tgz", "archive": "tar.gz", "notices": ["L"], "entries": {} });
            source.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            json!({ "sources": { "addon": source } })
        };
        assert_eq!(codes(&source(json!({}))), ["SCHEMA_VIOLATION"]);
        assert_eq!(codes(&source(json!({ "build": { "cargo": "rust" } }))), Vec::<&str>::new());
        assert_eq!(codes(&source(json!({ "purl": "pkg:npm/better-sqlite3@12.8.0" }))), ["SCHEMA_VIOLATION"]);
        assert_eq!(
            codes(&source(json!({ "purl": "pkg:npm/addon", "contains": [{ "purl": "pkg:generic/sqlite", "version": "3.51.3", "cpe": "cpe:2.3:a:sqlite:sqlite:3.51.3" }] }))),
            ["SCHEMA_VIOLATION"]
        );
        let read = read_module_sources(&source(json!({ "purl": "pkg:npm/addon", "contains": [{ "purl": "pkg:generic/sqlite", "version": "3.51.3" }] })));
        assert_eq!(read.problems, []);
        assert_eq!(read.sources[0].contains[0].version, "3.51.3");
    }

    #[test]
    fn checks_the_repository_and_commit_a_component_is_built_from() {
        let source = |vcs: Value| {
            json!({ "sources": { "addon": {
                "version": "1", "purl": "pkg:npm/addon", "url": "https://e.test/x.tgz", "archive": "tar.gz", "notices": ["L"], "entries": {},
                "contains": [{ "purl": "pkg:generic/sqlite", "version": "3.51.3", "vcs": vcs }],
            } } })
        };
        let revision = "a5333afb9ad1aa473f8963b92caeaa955f47dc74";
        let read = read_module_sources(&source(json!({ "url": "git+https://github.com/sqlite/sqlite", "revision": revision })));
        assert_eq!(read.problems, []);
        assert_eq!(read.sources[0].contains[0].vcs.as_ref().unwrap().revision, revision);
        for (vcs, path) in [
            (json!({ "url": "git+https://github.com/sqlite/sqlite", "revision": "version-3.51.3" }), "sources.addon.contains[0].vcs.revision"),
            (json!({ "url": "git+https://github.com/sqlite/sqlite", "revision": "a5333af" }), "sources.addon.contains[0].vcs.revision"),
            (json!({ "url": "https://github.com/sqlite/sqlite", "revision": revision }), "sources.addon.contains[0].vcs.url"),
            (json!({ "url": "git+https://user@github.com/x/y", "revision": revision }), "sources.addon.contains[0].vcs.url"),
        ] {
            let problems = read_module_sources(&source(vcs)).problems;
            assert_eq!(problems.iter().map(|p| (p.code, p.path.as_str())).collect::<Vec<_>>(), [("SCHEMA_VIOLATION", path)]);
        }
        assert_eq!(codes(&source(json!({ "url": "git+https://github.com/sqlite/sqlite" }))), ["SHAPE"]);
    }
}
