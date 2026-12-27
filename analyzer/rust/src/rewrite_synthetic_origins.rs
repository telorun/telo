//! Where a finding about an extracted declaration is written. Mirrors
//! `../../nodejs/src/rewrite-synthetic-origins.ts`: a finding names an extraction by its
//! generated name, which has no source, so the index walks up `metadata.xTeloOrigin` to the
//! declaration the chain starts at, prepending each hop's place to the finding's path, and
//! unfolds every scope-array index an extraction placed there into the place it was written at.

use std::collections::HashMap;

use serde_json::Value;
use telorun_sdk_core::manifest_path::join_concrete_path;

use crate::kind_spelling::printed_kind_in;
use crate::placement::{ExtractionPlace, FindingPlace, OriginIndex, WrittenInside};
use crate::types::{kind_of, DiagnosticResource};

/// One segment of a place: a key or an index.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Segment {
    Key(String),
    Index(usize),
}

/// Where an extraction was written, as `metadata.xTeloOrigin` records it.
struct Origin<'a> {
    parent_kind: &'a str,
    parent_name: &'a str,
    path_from_parent: &'a str,
    keys_from_parent: Option<&'a Vec<Value>>,
}

fn read_origin(manifest: &Value) -> Option<Origin<'_>> {
    let origin = manifest.get("metadata")?.get("xTeloOrigin")?;
    Some(Origin {
        parent_kind: origin.get("parentKind")?.as_str()?,
        parent_name: origin.get("parentName")?.as_str()?,
        path_from_parent: origin.get("pathFromParent")?.as_str()?,
        keys_from_parent: origin.get("keysFromParent").and_then(Value::as_array),
    })
}

/// The index over the top-level declarations of one world.
pub struct SyntheticOrigins<'a> {
    roots: &'a [Value],
    named: HashMap<&'a str, Vec<usize>>,
}

impl<'a> SyntheticOrigins<'a> {
    pub fn new(roots: &'a [Value]) -> Self {
        let mut named = HashMap::new();
        for (index, manifest) in roots.iter().enumerate() {
            if let Some(name) = manifest.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str) {
                named.entry(name).or_insert_with(Vec::new).push(index);
            }
        }
        SyntheticOrigins { roots, named }
    }

    fn named(&self, name: &str) -> Vec<&'a Value> {
        self.named.get(name).into_iter().flatten().map(|index| &self.roots[*index]).collect()
    }

    /// The declaration a finding is about. Two of one name collide, and only a document's
    /// finding names a file.
    fn about(&self, resource: &DiagnosticResource, file: Option<&str>) -> Option<&'a Value> {
        let named = self.named(&resource.name);
        if named.len() < 2 {
            return named.first().copied();
        }
        let source_of = |m: &'a Value| m.get("metadata").and_then(|metadata| metadata.get("source")).and_then(Value::as_str);
        let same_kind: Vec<&Value> = named.iter().copied().filter(|m| kind_of(m) == Some(resource.kind.as_str())).collect();
        same_kind.iter().rfind(|m| source_of(m) == file).or(same_kind.last()).or(named.last()).copied()
    }

    /// The declaration of `kind` named `name` that `drawn` was written in: of the same instance
    /// of its module where several modules declare one of that kind and name.
    fn holder(&self, kind: &str, name: &str, drawn: Option<&Value>) -> Option<&'a Value> {
        let instance_of = |m: Option<&Value>| {
            let metadata = m.and_then(|m| m.get("metadata"));
            let member = |key| metadata.and_then(|metadata| metadata.get(key)).cloned();
            (member("module"), member("importPath"))
        };
        let named = self.named(name);
        let same_kind: Vec<&Value> = named.iter().copied().filter(|m| kind_of(m) == Some(kind)).collect();
        let instance = instance_of(drawn);
        same_kind.iter().rfind(|m| instance_of(Some(m)) == instance).or(same_kind.last()).or(named.last()).copied()
    }
}

impl OriginIndex for SyntheticOrigins<'_> {
    fn extraction_place(&self, at: &FindingPlace) -> Option<ExtractionPlace> {
        let resource = at.resource?;
        let path = at.path.unwrap_or_default();
        let mut current = self.about(resource, at.file_path);
        let mut origin = current.and_then(read_origin);
        let mut accumulated = path.to_string();
        let mut root = resource.clone();
        let mut rerouted = false;
        while let Some(hop) = origin {
            accumulated = join_concrete_path(hop.path_from_parent, &accumulated);
            root = DiagnosticResource { kind: hop.parent_kind.to_string(), name: hop.parent_name.to_string() };
            rerouted = true;
            current = self.holder(hop.parent_kind, hop.parent_name, current);
            origin = current.and_then(read_origin);
        }
        let unfolded = match current {
            Some(current) => unfold_scoped_origins(current, &accumulated),
            None => accumulated,
        };
        if !rerouted && unfolded == path {
            return None;
        }
        let file_path = if rerouted {
            current
                .and_then(|current| current.get("metadata")?.get("source")?.as_str().map(str::to_string))
                .or_else(|| at.file_path.map(str::to_string))
        } else {
            at.file_path.map(str::to_string)
        };
        let kind_label = rerouted
            .then_some(current)
            .flatten()
            .map(|current| {
                let kind = current.get("kind").and_then(Value::as_str).unwrap_or_default();
                let module = current.get("metadata").and_then(|metadata| metadata.get("module")).and_then(Value::as_str);
                printed_kind_in(kind, module)
            });
        Some(ExtractionPlace { inside: WrittenInside { resource: root, file_path, path: unfolded }, rerouted, kind_label })
    }
}

/// Every scope-array index that holds an extraction replaced with the place the extraction was
/// written at, until none is left.
fn unfold_scoped_origins(root: &Value, path: &str) -> String {
    let mut segments = parse_segments(path);
    let mut unfolded = false;
    for _ in 0..=segments.len() + 16 {
        let Some(next) = unfold_once(root, &segments) else { break };
        segments = next;
        unfolded = true;
    }
    if unfolded { format_segments(&segments) } else { path.to_string() }
}

fn unfold_once(root: &Value, segments: &[Segment]) -> Option<Vec<Segment>> {
    let mut node = root;
    for (i, segment) in segments.iter().enumerate() {
        let container = node;
        node = match (segment, container) {
            (Segment::Index(index), Value::Array(items)) => items.get(*index),
            (Segment::Key(key), Value::Object(map)) => map.get(key),
            _ => None,
        }
        .filter(|node| !node.is_null())?;
        let Segment::Index(_) = segment else { continue };
        if i == 0 {
            continue;
        }
        let Some(origin) = read_origin(node) else { continue };
        let holder_path = &segments[..i - 1];
        let parent_path = if name_of(at(root, holder_path)) == Some(origin.parent_name) {
            holder_path.to_vec()
        } else {
            let sibling = container.as_array()?.iter().position(|member| name_of(Some(member)) == Some(origin.parent_name))?;
            segments[..i].iter().cloned().chain([Segment::Index(sibling)]).collect()
        };
        return Some(parent_path.into_iter().chain(origin_segments(&origin)).chain(segments[i + 1..].iter().cloned()).collect());
    }
    None
}

fn at<'a>(root: &'a Value, segments: &[Segment]) -> Option<&'a Value> {
    segments.iter().try_fold(root, |node, segment| match segment {
        Segment::Index(index) => node.get(*index),
        Segment::Key(key) => node.get(key),
    })
}

fn name_of(value: Option<&Value>) -> Option<&str> {
    value?.get("metadata")?.get("name")?.as_str()
}

/// Where an extraction was written in its parent: the stamped keys, or the dotted path for an
/// origin carrying none (a step's dispatch target).
fn origin_segments(origin: &Origin) -> Vec<Segment> {
    let keys = origin.keys_from_parent.filter(|keys| keys.iter().all(|key| key.is_string() || key.is_u64()));
    match keys {
        Some(keys) => keys
            .iter()
            .map(|key| match key.as_u64() {
                Some(index) => Segment::Index(index as usize),
                None => Segment::Key(key.as_str().unwrap_or_default().to_string()),
            })
            .collect(),
        None => parse_segments(origin.path_from_parent),
    }
}

/// `with[3].steps[0].invoke` → `with`, 3, `steps`, 0, `invoke`.
fn parse_segments(path: &str) -> Vec<Segment> {
    let chars: Vec<char> = path.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' {
            let digits: String = chars[i + 1..].iter().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() && chars.get(i + 1 + digits.len()) == Some(&']') {
                if let Ok(index) = digits.parse() {
                    out.push(Segment::Index(index));
                    i += digits.len() + 2;
                    continue;
                }
            }
        }
        if matches!(chars[i], '.' | '[' | ']') {
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && !matches!(chars[i], '.' | '[' | ']') {
            i += 1;
        }
        out.push(Segment::Key(chars[start..i].iter().collect()));
    }
    out
}

fn format_segments(segments: &[Segment]) -> String {
    let mut out = String::new();
    for segment in segments {
        match segment {
            Segment::Index(index) => out.push_str(&format!("[{index}]")),
            Segment::Key(key) if out.is_empty() => out.push_str(key),
            Segment::Key(key) => {
                out.push('.');
                out.push_str(key);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A finding at a key a path writes in quotes joins the place its declaration was written at
    /// with no dot between.
    #[test]
    fn a_quoted_key_follows_the_place_of_the_extraction() {
        let origin = json!({ "parentKind": "Acme.Holder", "parentName": "holder", "pathFromParent": "part", "keysFromParent": ["part"] });
        let roots = [
            json!({ "kind": "Acme.Holder", "metadata": { "name": "holder" } }),
            json!({ "kind": "Acme.Leaf", "metadata": { "name": "leaf", "xTeloOrigin": origin } }),
        ];
        let resource = DiagnosticResource { kind: "Acme.Leaf".into(), name: "leaf".into() };
        let at = FindingPlace { resource: Some(&resource), file_path: None, path: Some(r#"["x.y"]"#) };
        let place = SyntheticOrigins::new(&roots).extraction_place(&at).expect("the holder's place");
        assert_eq!((place.inside.resource.name.as_str(), place.inside.path.as_str()), ("holder", r#"part["x.y"]"#));
    }
}
