//! `SCHEMA_NESTING_EXCEEDED` at each position of a document of a built-in kind that holds a JSON
//! Schema nested past the depth a validation follows, counted from the document's root.
//! Mirrors `../../nodejs/src/document-schema-depth-refusal.ts`: the positions are the ones the
//! built-in entries declare ([`builtin_schema_positions`]), and each is read as the empty schema,
//! the rest of the document kept, so no reader recurses over it and the module still identifies
//! itself. A shape of a module's own kind is `shape_schema_depth_refusal`'s: its kind is unknown
//! here.

use std::collections::BTreeMap;

use serde_json::Value;
use telo_templating::expansion_tag_of;
use telorun_sdk_core::manifest_path::{concrete_path_of, ConcretePathKey};

use crate::loaded_types::{ParseError, ParseErrorOrigin};
use crate::manifest_schemas::builtin_schema_positions;
use crate::own_value_positions::input_entry_own_values;
use crate::position_metadata::DocumentPosition;
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::types::{kind_of, name_of, Position, Range, ResourceManifest};
use crate::value_depth::{
    held_level, held_values, landing_options, option_level, past_value_depth, schema_nests_past_value_depth, HeldKey, WrittenLevel,
};

type Keys = Vec<ConcretePathKey>;

pub fn document_schema_depth_refusals(manifests: &mut [Option<ResourceManifest>], positions: &[DocumentPosition]) -> Vec<ParseError> {
    let mut errors = Vec::new();
    for (document_index, slot) in manifests.iter_mut().enumerate() {
        let Some(manifest) = slot.as_mut() else { continue };
        let documents = match written_documents(manifest) {
            Ok(documents) => documents,
            Err(PastDepth { label }) => {
                let line = positions.get(document_index).map(|position| Position { line: position.source_line, character: 0 });
                errors.push(ParseError {
                    document_index,
                    origin: ParseErrorOrigin::Loader {
                        code: SCHEMA_NESTING_EXCEEDED,
                        message: schema_nesting_exceeded_message(&label, "the document", ValidationUnfinished::ValueDepth),
                        path: None,
                    },
                    range: line.map(|line| Range { start: line, end: line }),
                });
                *slot = None;
                continue;
            }
        };
        let mut deep: Vec<Keys> = Vec::new();
        for document in &documents {
            for keys in deep_schemas_of(document, builtin_schema_positions(document.kind)) {
                errors.push(deep_schema_error(document_index, &document.label(document.kind), &keys, positions.get(document_index)));
                deep.push(keys);
            }
        }
        empty_schemas(manifest, &deep);
    }
    errors
}

/// The refusal of the schema at `keys` of the document at `document_index`.
pub fn deep_schema_error(document_index: usize, label: &str, keys: &[ConcretePathKey], position: Option<&DocumentPosition>) -> ParseError {
    let path = concrete_path_of(keys);
    ParseError {
        document_index,
        range: position.and_then(|position| position.position_index.get(&path)).copied(),
        origin: ParseErrorOrigin::Loader {
            code: SCHEMA_NESTING_EXCEEDED,
            message: schema_nesting_exceeded_message(label, &format!("'{path}'"), ValidationUnfinished::ValueDepth),
            path: Some(path),
        },
    }
}

/// One document a written one may be: itself, or an option of the expansion tag it stands behind, at
/// `keys` and `level` of it.
pub struct WrittenDocument<'v> {
    pub value: &'v Value,
    pub kind: &'v str,
    /// Its name — the tag's `metadata.name` for an option.
    pub name: Option<&'v str>,
    pub keys: Keys,
    pub level: WrittenLevel,
}

impl WrittenDocument<'_> {
    /// `<kind>/<name>`, the kind as `printed`.
    pub fn label(&self, printed: &str) -> String {
        self.name.map_or_else(|| printed.to_string(), |name| format!("{printed}/{name}"))
    }
}

/// A document whose own tags nest past the limit, by the label of the whole.
pub struct PastDepth {
    pub label: String,
}

/// Every document `manifest` may be whose kind is written as text.
pub fn written_documents(manifest: &Value) -> Result<Vec<WrittenDocument<'_>>, PastDepth> {
    let mut documents = Vec::new();
    let tag_name = name_of(manifest);
    let mut pending: Vec<(&Value, Keys, WrittenLevel)> = vec![(manifest, Vec::new(), WrittenLevel { landed: 1, written: 0 })];
    while let Some((value, keys, level)) = pending.pop() {
        if expansion_tag_of(value).is_some() {
            if past_value_depth(level) {
                let tag = format!("!{}", expansion_tag_of(manifest).unwrap_or_default());
                return Err(PastDepth { label: tag_name.map_or_else(|| tag.clone(), |name| format!("{tag}/{name}")) });
            }
            let from = pending.len();
            landing_options(value, &mut |below, option| pending.push((option, joined(&keys, below), option_level(level, below.len()))));
            pending[from..].reverse();
        } else if let Some(kind) = kind_of(value) {
            documents.push(WrittenDocument { value, kind, name: if level.written > 0 { tag_name } else { name_of(value) }, keys, level });
        }
    }
    Ok(documents)
}

/// The keys, in the written document, of every place one of `patterns` names in `document` (`[*]` any
/// list index, `*` any key of a map) that holds a schema nested past the limit, sorted by path. An
/// expansion tag above a place is stepped through, each option read as what it would leave there; one
/// whose tags nest past the limit is itself the place.
pub fn deep_schemas_of(document: &WrittenDocument, patterns: &[Vec<String>]) -> Vec<Keys> {
    let mut deep: BTreeMap<String, Keys> = BTreeMap::new();
    for pattern in patterns {
        let own_values = input_entry_own_values(document.kind, pattern);
        // The value, its keys, its level, the pattern's next segment and the outermost tag above it.
        let mut pending: Vec<(&Value, Keys, WrittenLevel, usize, Option<Keys>)> =
            vec![(document.value, document.keys.clone(), document.level, 0, None)];
        while let Some((value, keys, level, at, tag)) = pending.pop() {
            let Some(segment) = pattern.get(at) else {
                if schema_nests_past_value_depth(value, level, &own_values) {
                    deep.insert(concrete_path_of(&keys), keys);
                }
                continue;
            };
            if expansion_tag_of(value).is_some() {
                let outermost = tag.unwrap_or_else(|| keys.clone());
                if past_value_depth(level) {
                    deep.insert(concrete_path_of(&outermost), outermost);
                    continue;
                }
                landing_options(value, &mut |below, option| {
                    pending.push((option, joined(&keys, below), option_level(level, below.len()), at, Some(outermost.clone())));
                });
                continue;
            }
            if value.is_array() != (segment == "[*]") {
                continue;
            }
            held_values(value, &mut |below, item| {
                let named = matches!(segment.as_str(), "[*]" | "*") || matches!(below[0], HeldKey::Key(key) if key == segment);
                if named {
                    pending.push((item, joined(&keys, below), held_level(level, below.len()), at + 1, tag.clone()));
                }
            });
        }
    }
    deep.into_values().collect()
}

fn joined(keys: &[ConcretePathKey], below: &[HeldKey]) -> Keys {
    keys.iter().cloned().chain(below.iter().map(|key| ConcretePathKey::from(*key))).collect()
}

/// `manifest` with the empty schema at each of `places` (`withEmptySchemas`, in place).
pub fn empty_schemas(manifest: &mut Value, places: &[Keys]) {
    for keys in places {
        let held = keys.iter().try_fold(&mut *manifest, |node, key| match key {
            ConcretePathKey::Key(key) => node.get_mut(key),
            ConcretePathKey::Index(index) => node.get_mut(*index),
        });
        if let Some(held) = held {
            *held = Value::Object(Default::default());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::written_documents;
    use crate::loaded_types::{LoadedFile, ParseErrorOrigin};
    use crate::parse_loaded_file::parse_loaded_file;
    use serde_json::{json, Value};

    /// A schema `levels` mappings deep.
    fn nest(levels: usize) -> String {
        (1..levels).fold("{ type: string }".to_string(), |value, _| format!("{{ if: true, then: {value} }}"))
    }

    const APPLICATION: &str = "kind: Telo.Application\nmetadata: { name: Acme, version: 1.0.0 }\n";

    fn document(text: &str) -> String {
        format!("{APPLICATION}---\n{text}\n")
    }

    fn definition(body: &str) -> String {
        document(&format!("kind: Telo.Definition\nmetadata: {{ name: Parcel }}\nextends: Telo.Operation\n{body}"))
    }

    fn shape(schema: &str) -> String {
        document(&format!("kind: Telo.JsonSchema\nmetadata: {{ name: Parcel }}\nschema: {schema}"))
    }

    fn parse(text: &str) -> LoadedFile {
        parse_loaded_file("telo.yaml", "telo.yaml", text)
    }

    /// Each finding's code, path and message.
    fn findings(file: &LoadedFile) -> Vec<(&str, Option<&str>, &str)> {
        file.parse_errors
            .iter()
            .map(|error| match &error.origin {
                ParseErrorOrigin::Loader { code, message, path } => (*code, path.as_deref(), message.as_str()),
                other => panic!("not a loader refusal: {other:?}"),
            })
            .collect()
    }

    /// Each position: its path, its document's label, the JSON Pointer of it, and the document
    /// holding the schema at it `depth` levels deep, counted from the document's root.
    type Position = (&'static str, &'static str, &'static str, fn(usize) -> String);
    const POSITIONS: [Position; 6] = [
        ("schema", "Telo.Definition/Parcel", "/schema", |depth| definition(&format!("schema: {}", nest(depth - 1)))),
        ("status", "Telo.Definition/Parcel", "/status", |depth| definition(&format!("status: {}", nest(depth - 1)))),
        ("inputType", "Telo.Definition/Parcel", "/inputType", |depth| definition(&format!("inputType: {}", nest(depth - 1)))),
        ("throws.codes.PARCEL_LOST.data", "Telo.Definition/Parcel", "/throws/codes/PARCEL_LOST/data", |depth| {
            definition(&format!("throws: {{ codes: {{ PARCEL_LOST: {{ data: {} }} }} }}", nest(depth - 4)))
        }),
        ("params[0].schema", "Telo.Function/Parcel", "/params/0/schema", |depth| {
            document(&format!("kind: Telo.Function\nmetadata: {{ name: Parcel }}\nparams:\n  - {{ name: a, schema: {} }}", nest(depth - 3)))
        }),
        ("variables.x", "Telo.Application/Acme", "/variables/x", |depth| {
            format!("{APPLICATION}variables:\n  x: {{ type: string, env: X, if: true, then: {} }}\n", nest(depth - 3))
        }),
    ];

    #[test]
    fn a_schema_of_100_levels_loads_at_every_position() {
        for (path, _, _, text) in POSITIONS {
            assert_eq!(findings(&parse(&text(100))), [], "{path}");
        }
    }

    #[test]
    fn a_schema_of_101_levels_is_one_coded_finding_at_its_position_which_reads_as_the_empty_schema() {
        for (path, label, pointer, text) in POSITIONS {
            let file = parse(&text(101));
            let message =
                format!("{label}: '{path}' cannot be validated — it is nested deeper than the 100 levels a validation follows: nest it less deeply.");
            assert_eq!(findings(&file), [("SCHEMA_NESTING_EXCEEDED", Some(path), message.as_str())]);
            assert!(file.parse_errors[0].range.is_some(), "{path}");
            let refused = file.manifests.last().and_then(Option::as_ref).expect("the document is kept");
            assert_eq!(refused.pointer(pointer), Some(&json!({})), "{path}");
            assert_eq!(format!("{}/{}", refused["kind"].as_str().unwrap(), refused["metadata"]["name"].as_str().unwrap()), label);
        }
    }

    #[test]
    fn forty_defs_siblings_of_90_levels_load() {
        let defs: String = (0..40).map(|index| format!("    D{index}: {}\n", nest(90))).collect();
        assert_eq!(findings(&parse(&definition(&format!("schema:\n  $defs:\n{defs}")))), []);
    }

    /// Each case is one of the Node twin's (`document-schema-depth-refusal.test.ts`).
    #[test]
    fn a_schema_behind_an_expansion_tag_is_measured_as_expansion_would_leave_it() {
        let behind_if = |levels: usize| shape(&format!("!if {{ if: !cel \"true\", then: {} }}", nest(levels)));
        let behind_case = |levels: usize| shape(&format!("!switch {{ switch: a, cases: {{ a: {} }} }}", nest(levels)));
        let emitted = |levels: usize| shape(&format!("{{ anyOf: [!for-each {{ in: [1], emit: [{}] }}] }}", nest(levels)));
        let spliced = |levels: usize| shape(&format!("{{ \"...\": [!for-each {{ in: [1], key: a, emit: {} }}] }}", nest(levels)));
        let whole = document(&format!("!if\nif: !cel \"true\"\nmetadata: {{ name: Parcel }}\nthen: {{ kind: Telo.JsonSchema, schema: {} }}", nest(99)));
        let cases: [(&str, String, Option<&str>); 11] = [
            ("99 levels behind !if", behind_if(99), None),
            ("100 levels behind !if", behind_if(100), Some("schema")),
            ("98 levels behind a case", behind_case(98), None),
            ("99 levels behind a case, past the tag's own mapping", behind_case(99), Some("schema")),
            ("97 levels each item a repeat emits", emitted(97), None),
            ("98 levels each item a repeat emits", emitted(98), Some("schema")),
            ("98 levels each entry a splice emits", spliced(98), None),
            ("99 levels each entry a splice emits", spliced(99), Some("schema")),
            (
                "an option of a block holding the schema",
                format!("{APPLICATION}variables: !if {{ if: !cel \"true\", then: {{ x: {} }} }}\n", nest(99)),
                Some("variables.then.x"),
            ),
            ("an option of the whole document", whole.clone(), Some("then.schema")),
            (
                "a deep default of an input's option",
                format!("{APPLICATION}variables:\n  x: !if {{ if: !cel \"true\", then: {{ type: object, default: {} }} }}\n", nest(98)),
                None,
            ),
        ];
        for (case, text, path) in cases {
            let file = parse(&text);
            let found: Vec<_> = findings(&file).into_iter().map(|(code, path, _)| (code, path)).collect();
            assert_eq!(found, path.map(|path| ("SCHEMA_NESTING_EXCEEDED", Some(path))).into_iter().collect::<Vec<_>>(), "{case}");
        }
        assert!(findings(&parse(&whole))[0].2.starts_with("Telo.JsonSchema/Parcel: 'then.schema' "));
    }

    /// Handed over as a value: the YAML reader holds no document nested this deep, and dropping one
    /// recurses, so it is leaked.
    #[test]
    fn ten_thousand_nested_tags_above_a_document_are_refused_on_the_heap() {
        let leaf = json!({ "kind": "Telo.JsonSchema", "schema": { "type": "string" } });
        let mut manifest = (0..10_000).fold(leaf, |value, _| {
            let mut tag = json!({ "__expand": "if", "if": true });
            tag["then"] = value;
            tag
        });
        manifest["metadata"] = json!({ "name": "Parcel" });
        let manifest: &'static Value = Box::leak(Box::new(manifest));
        assert_eq!(written_documents(manifest).err().map(|past| past.label).as_deref(), Some("!if/Parcel"));
    }
}
