//! A rule's pointers. A PARTIAL twin of `../../nodejs/src/resource-rule.ts`: the JSON Pointer
//! segments a `resolve:` / `resolveInputs:` pointer names (`pointerSegments`) and their concrete
//! path (`pointerToPath`), and the steps of an `in:` pointer with its `*` and repeated groups
//! (`parseRulePointer`). The rules themselves, their reading and their evaluation have no twin here.

use telorun_sdk_core::manifest_path::{concrete_path_of, ConcretePathKey};

/// The deepest a group nests in an `in:` pointer this reader follows; a deeper one is read as no
/// pointer rather than recursed into without bound.
const MAX_GROUP_NESTING: usize = 64;

/// The segments of a JSON Pointer, unescaped; `""` and `"/"` name the root. `None` for text that
/// is no pointer.
pub fn pointer_segments(pointer: &str) -> Option<Vec<String>> {
    if pointer.is_empty() || pointer == "/" {
        return Some(Vec::new());
    }
    let rest = pointer.strip_prefix('/')?;
    Some(rest.split('/').map(|segment| segment.replace("~1", "/").replace("~0", "~")).collect())
}

/// A JSON Pointer as the concrete path diagnostics use: a numeric segment an index (`a[0]`).
pub fn pointer_to_path(pointer: &str) -> String {
    let index = |segment: &str| segment.bytes().all(|b| b.is_ascii_digit()).then(|| segment.parse().ok()).flatten();
    let key = |segment: String| index(&segment).map_or_else(|| ConcretePathKey::Key(segment), ConcretePathKey::Index);
    concrete_path_of(&pointer_segments(pointer).unwrap_or_default().into_iter().map(key).collect::<Vec<_>>())
}

/// One step of a rule's `in:` pointer: a key, `*` (every item of a list or value of a map), or a
/// group of steps repeated zero or more times, with `|` between alternatives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RulePointerStep {
    Key(String),
    Any,
    Repeat(Vec<Vec<RulePointerStep>>),
}

/// A rule's `in:` pointer as steps; `None` when it is not one. A key cannot hold `(`, `)` or `|`,
/// which the grammar reads; a group repeats a non-empty list of steps, and groups nest.
pub fn parse_rule_pointer(pointer: &str) -> Option<Vec<RulePointerStep>> {
    if pointer.is_empty() || pointer == "/" {
        return Some(Vec::new());
    }
    let mut at = 0;
    let parsed = steps(pointer, &mut at, false, 0)?;
    (at == pointer.len()).then_some(parsed)
}

fn steps(pointer: &str, at: &mut usize, closing: bool, nesting: usize) -> Option<Vec<RulePointerStep>> {
    let bytes = pointer.as_bytes();
    let mut out = Vec::new();
    while *at < bytes.len() {
        let c = bytes[*at];
        if c == b')' || c == b'|' {
            return closing.then_some(out);
        }
        if c == b'(' {
            if nesting >= MAX_GROUP_NESTING {
                return None;
            }
            *at += 1;
            let mut alternatives = Vec::new();
            loop {
                let alternative = steps(pointer, at, true, nesting + 1)?;
                if alternative.is_empty() {
                    return None;
                }
                alternatives.push(alternative);
                if bytes.get(*at) == Some(&b'|') {
                    *at += 1;
                    continue;
                }
                if pointer[*at..].starts_with(")*") {
                    *at += 2;
                    break;
                }
                return None;
            }
            out.push(RulePointerStep::Repeat(alternatives));
            continue;
        }
        if c != b'/' {
            return None;
        }
        *at += 1;
        let mut end = *at;
        while end < bytes.len() && !b"/()|".contains(&bytes[end]) {
            end += 1;
        }
        let raw = &pointer[*at..end];
        *at = end;
        out.push(if raw == "*" { RulePointerStep::Any } else { RulePointerStep::Key(raw.replace("~1", "/").replace("~0", "~")) });
    }
    if closing {
        None
    } else {
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use RulePointerStep::{Any, Key, Repeat};

    #[test]
    fn reads_keys_stars_and_repeated_groups() {
        assert_eq!(parse_rule_pointer("/columns"), Some(vec![Key("columns".into())]));
        assert_eq!(
            parse_rule_pointer("/items(/*/children|/a~1b)*"),
            Some(vec![Key("items".into()), Repeat(vec![vec![Any, Key("children".into())], vec![Key("a/b".into())]])])
        );
        for refused in ["columns", "/a(", "/a()*", "/a(/b)", "/a)", "/a(/b)*x"] {
            assert_eq!(parse_rule_pointer(refused), None, "{refused}");
        }
        assert_eq!(pointer_segments("/a~0/b~1c"), Some(vec!["a~".to_string(), "b/c".to_string()]));
        assert_eq!(pointer_segments("model"), None);
    }

    #[test]
    fn a_pointer_quotes_a_key_a_path_would_read_otherwise() {
        let paths = ["/a/x.y/0", "//[z", "/a//b", "/9a/007", "/"].map(pointer_to_path);
        assert_eq!(paths, [r#"a["x.y"][0]"#, r#"[""]["[z"]"#, r#"a[""].b"#, "9a[7]", ""]);
    }
}
