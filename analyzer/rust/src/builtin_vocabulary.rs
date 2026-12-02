//! The `Telo.Builtins` document — the built-in vocabulary of one telo release,
//! read and never declared, run or imported. Mirrors the part of
//! `../../nodejs/src/builtin-vocabulary.ts` a kernel refuses with — the kind, and
//! the two sentences that say what such a document is — and the release an
//! archive is the vocabulary of, which a CLI prints as its identity, and the rendered schema
//! of each built-in kind (its `$roster` markers expanded), which a document of that kind is
//! held to. The archive this build embeds is [`index`]'s.

pub mod index;

pub use index::BUILTIN_VOCABULARY_ARCHIVE;

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::Value;
use telo_templating::{compose_first_yaml_document, compose_yaml, document_to_json, YamlDocument, YamlNodeKind};

use crate::parse_loaded_file::{parse_error_kind, parse_error_message};

/// The kind of the archive's root document.
pub const BUILTIN_VOCABULARY_KIND: &str = "Telo.Builtins";

/// What a `Telo.Builtins` document is, said wherever one is refused as a module.
pub const BUILTIN_VOCABULARY_NOT_A_MODULE: &str = "Telo.Builtins is the published built-in vocabulary of a telo release; it is read, never declared, run or imported.";

/// The refusal of an import whose target is the built-in vocabulary. `version`
/// is the archive's own `metadata.version`.
pub fn builtin_vocabulary_import_message(source: &str, version: Option<&str>) -> String {
    let release = match version {
        Some(version) if !version.is_empty() => format!("telo {version}"),
        _ => "a telo release".to_string(),
    };
    format!(
        "'{source}' is the built-in vocabulary of {release}; its kinds need no import — remove this `imports:` entry and write them as `Telo.<Kind>`."
    )
}

/// The release `archive` is the vocabulary of — its root's `metadata.version`,
/// `X` or `X+unreleased`. The `version` of the Node reader's
/// `readBuiltinVocabulary`, refused in its words.
pub fn builtin_vocabulary_version(archive: &str) -> Result<String, String> {
    let stream = compose_first_yaml_document(archive);
    if let Some(error) = stream.errors.first() {
        let message = parse_error_message(parse_error_kind(error.code, &error.message));
        return Err(format!("document 1 does not parse: {message}"));
    }
    let root = stream.documents.first();
    if root.and_then(|doc| text_at(doc, &["kind"])) != Some(BUILTIN_VOCABULARY_KIND) {
        return Err(format!(
            "the first document is not `kind: {BUILTIN_VOCABULARY_KIND}`."
        ));
    }
    match root.and_then(|doc| text_at(doc, &["metadata", "version"])) {
        Some(version) if !version.is_empty() => Ok(version.to_string()),
        _ => Err(
            "the root declares no `metadata.version`: an archive is the vocabulary of one release."
                .to_string(),
        ),
    }
}

/// The rendered `schema:` of the built-in kind `Telo.<name>` in the archive this build embeds,
/// as the archive writes it — what Node's built-in registry holds, with the capability roster
/// written in.
pub fn builtin_kind_schema(kind: &str) -> Option<&'static Value> {
    static SCHEMAS: OnceLock<HashMap<String, Value>> = OnceLock::new();
    SCHEMAS
        .get_or_init(|| {
            let stream = compose_yaml(BUILTIN_VOCABULARY_ARCHIVE);
            assert!(stream.errors.is_empty(), "the embedded built-in vocabulary archive parses");
            stream
                .documents
                .iter()
                .skip(1)
                .filter_map(|doc| document_to_json(doc).expect("the embedded archive holds plain documents"))
                .filter_map(|doc| {
                    let name = doc.pointer("/metadata/name")?.as_str()?.to_string();
                    Some((format!("Telo.{name}"), doc.get("schema")?.clone()))
                })
                .collect()
        })
        .get(kind)
}

/// The text of the string scalar a path of mapping keys reaches, read off the composed
/// nodes — the archive's root is read, never converted.
fn text_at<'d>(doc: &'d YamlDocument, path: &[&str]) -> Option<&'d str> {
    let mut node = doc.root?;
    for segment in path {
        let YamlNodeKind::Mapping { entries, .. } = &doc.nodes[node].kind else { return None };
        node = entries.iter().find_map(|entry| match &doc.nodes[entry.key].kind {
            YamlNodeKind::Scalar(key) if key.text == *segment => entry.value,
            _ => None,
        })?;
    }
    match &doc.nodes[node].kind {
        YamlNodeKind::Scalar(scalar) if scalar.value == telo_templating::ScalarValue::String => Some(&scalar.text),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn generated(relative: &str) -> String {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(relative);
        std::fs::read_to_string(&path).unwrap_or_else(|err| {
            panic!(
                "{} is not generated ({err}): run `node scripts/generate-telo-version.mjs && \
                 node scripts/render-builtin-vocabulary.mjs` in an installed workspace (or `pnpm install`) first.",
                path.display()
            )
        })
    }

    #[test]
    fn reads_the_rendered_archive_as_the_identity_the_node_kernel_reports() {
        let archive = generated("../nodejs/src/builtin-vocabulary/builtins.yaml");
        // `TELO_RUNTIME_VERSION`, what `Kernel.Starting` carries, written by the
        // same generator beside the archive.
        let identity = generated("../../kernel/nodejs/src/telo-runtime-version.ts");
        let expected = identity
            .lines()
            .find_map(|line| line.strip_prefix("export const TELO_RUNTIME_VERSION = \""))
            .and_then(|rest| rest.strip_suffix("\";"))
            .expect("the generated identity constant");
        assert_eq!(builtin_vocabulary_version(&archive), Ok(expected.to_string()));
    }

    #[test]
    fn refuses_a_root_that_is_not_the_vocabulary() {
        assert_eq!(
            builtin_vocabulary_version("kind: Telo.Library\nmetadata:\n  name: Telo\n  version: 1.0.0\n"),
            Err("the first document is not `kind: Telo.Builtins`.".to_string())
        );
    }

    #[test]
    fn refuses_a_root_declaring_no_version() {
        assert_eq!(
            builtin_vocabulary_version("kind: Telo.Builtins\nmetadata:\n  name: Telo\n"),
            Err(
                "the root declares no `metadata.version`: an archive is the vocabulary of one release."
                    .to_string()
            )
        );
    }
}
