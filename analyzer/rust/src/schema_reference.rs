//! What a schema `$ref` names. A PARTIAL twin of `../../nodejs/src/schema-reference.ts`: the
//! split of a reference at its fragment; resolving one to the node it names is
//! `schema_compat` / `manifest_navigation`'s here.

/// A reference split at its fragment: the named shape it crosses into (none for a
/// document-local pointer) and the pointer, `#`-prefixed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SchemaReferenceParts<'a> {
    pub shape: Option<&'a str>,
    pub pointer: &'a str,
}

pub fn schema_reference_parts(reference: &str) -> SchemaReferenceParts<'_> {
    match reference.find('#') {
        Some(0) => SchemaReferenceParts { shape: None, pointer: reference },
        None => SchemaReferenceParts { shape: Some(reference), pointer: "#" },
        Some(hash) => SchemaReferenceParts { shape: Some(&reference[..hash]), pointer: &reference[hash..] },
    }
}
