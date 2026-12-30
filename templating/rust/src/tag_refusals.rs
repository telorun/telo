//! The tags a loader refuses — mirroring `../../nodejs/src/tag-refusals.ts`.

use crate::builtins::default_registry;
use crate::expansion_tags::{expansion_tag_misuse_of, is_expansion_tag, ExpansionTagMisuse, EXPANSION_TAGS};
use crate::yaml_composer::{NodeId, ScalarValue, YamlDocument, YamlEntry, YamlNode, YamlNodeKind, YamlTag};

/// The tags of YAML's core schema a manifest may write, as written, sorted.
pub const YAML_TAGS: &[&str] = &["!!bool", "!!float", "!!int", "!!map", "!!null", "!!seq", "!!str"];

/// Telo's own tags as written — every registered engine's and the expansion tags' — sorted.
pub fn telo_tags() -> Vec<String> {
    let mut names: Vec<&str> = default_registry().list().iter().map(|engine| engine.name()).collect();
    names.extend_from_slice(EXPANSION_TAGS);
    names.sort_unstable();
    names.into_iter().map(|name| format!("!{name}")).collect()
}

/// Why a tag is refused: one no loader reads, or one it reads written where it cannot stand.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TagProblem {
    Unknown,
    OnList,
    OnMapping,
    OnKey,
    Unfit,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TagFinding {
    /// The tag as written: `!x`, `!!x` or `!<uri>`.
    pub tag: String,
    pub problem: TagProblem,
    /// The tagged value's or key's `[start, valueEnd]`, in UTF-16 code units.
    pub range: [usize; 2],
}

/// What one document's tags are refused for, in the document's order.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct DocumentTagFindings {
    pub refusals: Vec<TagFinding>,
    pub expansion: Vec<ExpansionTagMisuse>,
}

/// Every tag of one composed document that a loader refuses — what no loaded tree can
/// show, since a refused tag loads as the bare value. Reported at load by every loader.
pub fn document_tag_findings(document: &YamlDocument) -> DocumentTagFindings {
    let mut found = DocumentTagFindings::default();
    let mut stack: Vec<(NodeId, bool)> = document.root.map(|root| (root, false)).into_iter().collect();
    while let Some((id, is_key)) = stack.pop() {
        let node = &document.nodes[id];
        found.expansion.extend(expansion_tag_misuse_of(document, node));
        if let Some(tag) = &node.tag {
            if let Some(problem) = tag_problem(node, tag, is_key) {
                found.refusals.push(TagFinding { tag: written(tag), problem, range: node.range });
            }
        }
        match &node.kind {
            YamlNodeKind::Sequence { items, pairs: false, .. } => stack.extend(items.iter().rev().map(|item| (*item, false))),
            YamlNodeKind::Sequence { items, pairs: true, .. } => {
                for item in items.iter().rev() {
                    let (key, value) = pair_of(document, *item);
                    stack.extend(value.map(|value| (value, false)));
                    stack.extend(key.map(|key| (key, true)));
                }
            }
            YamlNodeKind::Mapping { entries, .. } => {
                for entry in entries.iter().rev() {
                    stack.extend(entry.value.map(|value| (value, false)));
                    stack.push((entry.key, true));
                }
            }
            _ => {}
        }
    }
    found
}

/// The key and value an item of a `!!omap` / `!!pairs` list makes, as `yaml` pairs it: a
/// mapping's first entry, anything else a key with no value.
pub(crate) fn pair_of(document: &YamlDocument, item: NodeId) -> (Option<NodeId>, Option<NodeId>) {
    match &document.nodes[item].kind {
        YamlNodeKind::Mapping { entries, .. } => match entries.first() {
            Some(YamlEntry { key, value }) => (Some(*key), *value),
            None => (None, None),
        },
        _ => (Some(item), None),
    }
}

fn tag_problem(node: &YamlNode, tag: &YamlTag, is_key: bool) -> Option<TagProblem> {
    let scalar = match &node.kind {
        YamlNodeKind::Scalar(scalar) => Some(&scalar.value),
        _ => None,
    };
    match tag {
        YamlTag::Core(name) => {
            let fits = match name.as_str() {
                "map" => matches!(node.kind, YamlNodeKind::Mapping { .. }),
                "seq" => matches!(node.kind, YamlNodeKind::Sequence { .. }),
                "str" => scalar.is_some(),
                "bool" => matches!(scalar, Some(ScalarValue::Bool(_))),
                "int" | "float" => matches!(scalar, Some(ScalarValue::Number(_))),
                "null" => matches!(scalar, Some(ScalarValue::Null)),
                _ => return Some(TagProblem::Unknown),
            };
            (!fits).then_some(TagProblem::Unfit)
        }
        // `!` alone is YAML's non-specific tag.
        YamlTag::Local(name) if name.is_empty() || is_expansion_tag(name) => None,
        YamlTag::Local(name) if default_registry().has(name) => match node.kind {
            _ if is_key => Some(TagProblem::OnKey),
            YamlNodeKind::Sequence { .. } => Some(TagProblem::OnList),
            YamlNodeKind::Mapping { .. } => Some(TagProblem::OnMapping),
            _ => None,
        },
        YamlTag::Local(_) | YamlTag::Other(_) => Some(TagProblem::Unknown),
    }
}

fn written(tag: &YamlTag) -> String {
    match tag {
        YamlTag::Other(uri) => format!("!<{uri}>"),
        other => other.written(),
    }
}
