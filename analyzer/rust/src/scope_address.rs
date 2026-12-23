//! Where a declaration lives: its module, the chain of `x-telo-scope` arrays enclosing it, and its
//! own identity inside the innermost one. Mirrors `../../nodejs/src/scope-address.ts`.
//!
//! Node stores an address's canonical `key`; here it is computed ([`ScopeAddress::key`]), so an
//! address read back from a reference binding carries the same key as one built here.

use serde::{Deserialize, Serialize};

/// A declaration's place: its module, the scope declaring it when it is a scope member, and its
/// identity inside that scope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScopeAddress {
    /// The module that declared it (`metadata.module`); none for a set nothing stamped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
    /// The scope declaring it, or none for a module-level declaration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<ScopeSite>,
    /// The text a reference to it resolves by.
    pub member: String,
}

/// One scope: the array a holder declares at its `x-telo-scope` field.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScopeSite {
    pub holder: Box<ScopeAddress>,
    pub field: String,
}

impl ScopeAddress {
    /// Canonical text: two addresses are the same address exactly when their keys are equal.
    pub fn key(&self) -> String {
        match &self.scope {
            None => format!("{}\0{}", self.module.as_deref().unwrap_or(""), self.member),
            Some(site) => format!("{}\0{}", scope_site_key(site), self.member),
        }
    }
}

/// What an address is declared in: a module (none for a set nothing stamped) or a scope.
#[derive(Debug, Clone, Copy)]
pub enum AddressWithin<'a> {
    Module(Option<&'a str>),
    Scope(&'a ScopeSite),
}

impl<'a> From<Option<&'a str>> for AddressWithin<'a> {
    fn from(module: Option<&'a str>) -> Self {
        AddressWithin::Module(module)
    }
}

impl<'a> From<&'a ScopeSite> for AddressWithin<'a> {
    fn from(site: &'a ScopeSite) -> Self {
        AddressWithin::Scope(site)
    }
}

/// The address of `member`, declared at module level in a module or inside a scope.
pub fn scope_address<'a>(within: impl Into<AddressWithin<'a>>, member: &str) -> ScopeAddress {
    match within.into() {
        AddressWithin::Module(module) => ScopeAddress { module: module.map(str::to_string), scope: None, member: member.to_string() },
        AddressWithin::Scope(site) => ScopeAddress {
            module: site.holder.module.clone(),
            scope: Some(site.clone()),
            member: member.to_string(),
        },
    }
}

/// Canonical text of a scope: its holder's address and the field. Never equal to an address's key
/// — an address's key has an even number of `\0`-separated segments, a scope's an odd one.
pub fn scope_site_key(site: &ScopeSite) -> String {
    format!("{}\0{}", site.holder.key(), site.field)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_of(holder: ScopeAddress) -> ScopeSite {
        ScopeSite { holder: Box::new(holder), field: "with".to_string() }
    }

    #[test]
    fn tells_a_member_from_a_module_level_declaration_of_the_same_name_and_from_a_member_of_another_scope() {
        let sequence = scope_address(Some("app"), "sequence");
        let member = scope_address(&with_of(sequence), "db");
        assert_eq!(member.key(), scope_address(&with_of(scope_address(Some("app"), "sequence")), "db").key());
        assert_eq!(member.module.as_deref(), Some("app"));
        assert_ne!(member.key(), scope_address(Some("app"), "db").key());
        assert_ne!(member.key(), scope_address(&with_of(scope_address(Some("app"), "other")), "db").key());
    }
}
