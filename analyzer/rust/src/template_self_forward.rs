//! The one CEL form that carries a reference: a bare `self.<path>`. A PARTIAL twin of
//! `../../nodejs/src/template-self-forward.ts`: `isSelfForward` alone. The path a forward reads and
//! a loop binding's own forward are owed to 3d-18, with the template bodies navigating them.

/// Whether a CEL source is a bare `self.<path>`: member segments, and an index by an enclosing
/// loop's binding (`[<binding>.key]`, `[<binding>.index]`).
pub fn is_self_forward(source: &str) -> bool {
    let Some(mut rest) = source.trim().strip_prefix("self").filter(|rest| rest.starts_with(['.', '['])) else { return false };
    while !rest.is_empty() {
        let Some(after) = after_member(rest).or_else(|| after_index(rest)) else { return false };
        rest = after;
    }
    true
}

/// What follows a `.name` segment.
fn after_member(text: &str) -> Option<&str> {
    let member = text.strip_prefix('.')?;
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';
    member.starts_with(|c: char| word(c) && !c.is_ascii_digit()).then(|| member.trim_start_matches(word))
}

/// What follows a `[<binding>.key]` or `[<binding>.index]` segment.
fn after_index(text: &str) -> Option<&str> {
    let (index, rest) = text.strip_prefix('[')?.split_once(']')?;
    let (binding, by) = index.split_once('.')?;
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let named = binding.starts_with(|c: char| word(c) && !c.is_ascii_digit()) && binding.chars().all(word);
    (named && matches!(by, "key" | "index")).then_some(rest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_bare_forward_and_nothing_else() {
        for forward in ["self.store", " self.stores.main ", "self.stores[each.key]", "self.a[each.index].b", "self.$x"] {
            assert!(is_self_forward(forward), "{forward}");
        }
        for other in ["self", "self.", "selfish.store", "self.store.name()", "self.a + self.b", "self[0]", "self.a[each.value]", "each.value.x", "self.1"] {
            assert!(!is_self_forward(other), "{other}");
        }
    }
}
