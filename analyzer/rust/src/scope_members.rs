//! The members of every `x-telo-scope` array, as declarations of their holder's module. A PARTIAL
//! twin of `../../nodejs/src/scope-members.ts`: the collection — each member re-stamped with its
//! holder's module and a token naming its address as its `metadata.source` — the index that moves
//! a finding about a member to its place inside its top-level holder, and a declaration's address,
//! the scope it is declared in and the scopes it declares ([`DeclarationScopes`]). Node files a
//! member by object identity; here a member is known by the token its collection stamps on it,
//! and a top-level holder by its place in the set. The declarations placed in a member's scope
//! (`declareInScopeOf` / `declareInScope`, the forward views 3d-18), the scope-member lookup by
//! name, the names out of a declaration's reach, the scoped imports a holder holds and the walk
//! of a declaration's own expressions are owed to 3b-7b3, 3d-18 and 3b-7c.
//!
//! A holder whose reach is not read (`ReachUnread`) collects none of its members and is recorded
//! (`UnreadHolder`), so a reader answering "none" for its module answers unread
//! (`assemble_analyzed_set`).

use std::collections::HashMap;

use serde_json::Value;

use crate::assemble_analyzed_set::UnreadHolder;
use crate::definition_reference_reach::DefinitionReferenceReach;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::normalize_inline_resources::{value_at, value_at_mut, Location};
use crate::placement::{FindingPlace, ScopeMemberIndex, WrittenInside};
use crate::scope_address::{scope_address, ScopeAddress, ScopeSite};
use crate::scope_declarations::{declared_scopes, is_scope_member, DeclaredScope};
use crate::system_kinds::{is_kind_document_or_import, is_module_document};
use crate::types::DiagnosticResource;
use crate::value_schema_walk::PathSegment;

const TOKEN_PREFIX: &str = "telo-scope-member:";

/// One scope member of the analysis.
#[derive(Debug, Clone)]
pub struct ScopeMember {
    /// Where it is: its holder's scope array, at its index.
    pub at: Location,
    /// The declaration declaring the scope — a top-level declaration or a member.
    pub holder: Location,
    /// The scope slot's path on its holder (`with`).
    pub scope_path: String,
    pub index: usize,
    /// Its `metadata.source` while analysed: what a diagnostic about it carries.
    pub token: String,
    /// Whether it is checked as a resource — never a module, kind or import document.
    pub analysed: bool,
    /// The scope declaring it.
    pub site: ScopeSite,
    pub address: ScopeAddress,
}

/// The scopes one holder the collection walked declares.
#[derive(Debug, Clone)]
pub struct HeldScopes {
    pub holder: Location,
    pub scopes: Vec<DeclaredScope>,
}

/// What the collection found: every member, and the scopes each holder declares.
#[derive(Debug, Clone, Default)]
pub struct CollectedScopeMembers {
    pub members: Vec<ScopeMember>,
    pub held: Vec<HeldScopes>,
}

fn is_analysed_member(member: &Value) -> bool {
    !is_kind_document_or_import(member) && !member.get("kind").and_then(Value::as_str).is_some_and(is_module_document)
}

/// Every scope member beneath the top-level declarations of `roots`, at any depth, each
/// re-stamped as a declaration of its holder's module. A holder whose reach is not read declares
/// none here, and is recorded in `unread`.
pub fn collect_scope_members(roots: &mut [Value], reach: &DefinitionReferenceReach, unread: &mut Vec<UnreadHolder>) -> CollectedScopeMembers {
    let mut members: Vec<ScopeMember> = Vec::new();
    let mut held: Vec<HeldScopes> = Vec::new();
    let mut collected: HashMap<Location, ScopeAddress> = HashMap::new();
    let mut queue: Vec<Location> = roots
        .iter()
        .enumerate()
        .filter(|(_, m)| {
            m.get("kind").is_some_and(Value::is_string)
                && m.get("metadata").and_then(|metadata| metadata.get("name")).is_some_and(Value::is_string)
                && !is_kind_document_or_import(m)
                && !m["kind"].as_str().is_some_and(is_module_document)
        })
        .map(|(root, _)| Location { root, keys: Vec::new() })
        .collect();
    let mut i = 0;
    while i < queue.len() {
        let holder_at = queue[i].clone();
        i += 1;
        let Some(holder) = value_at(roots, &holder_at).cloned() else { continue };
        let Some(holder_name) = holder["metadata"]["name"].as_str() else { continue };
        let module = holder["metadata"].get("module").and_then(Value::as_str);
        let holder_address = collected.get(&holder_at).cloned().unwrap_or_else(|| scope_address(module, holder_name));
        let sites = match reach.reference_sites(&holder, module) {
            Ok(sites) => sites,
            Err(why) => {
                unread.push(UnreadHolder { at: holder_at, module: module.map(str::to_string), why: why.into() });
                continue;
            }
        };
        let source = holder["metadata"].get("source").and_then(Value::as_str).unwrap_or_default();
        let scopes = declared_scopes(&sites);
        for scope in &scopes {
            let site = ScopeSite { holder: Box::new(holder_address.clone()), field: scope.path.clone() };
            for (index, entry) in scope.declarations.iter().enumerate() {
                let at = Location {
                    root: holder_at.root,
                    keys: holder_at.keys.iter().chain(&scope.keys).cloned().chain([PathSegment::Index(index)]).collect(),
                };
                if !is_scope_member(entry) || collected.contains_key(&at) {
                    continue;
                }
                let address = scope_address(&site, entry["metadata"]["name"].as_str().unwrap_or_default());
                collected.insert(at.clone(), address.clone());
                let token = format!("{TOKEN_PREFIX}{source}#{holder_name}:{}[{index}]", scope.path);
                stamp_as_member(roots, &at, &holder, &token);
                let analysed = is_analysed_member(entry);
                members.push(ScopeMember {
                    at: at.clone(),
                    holder: holder_at.clone(),
                    scope_path: scope.path.clone(),
                    index,
                    token,
                    analysed,
                    site: site.clone(),
                    address,
                });
                if analysed {
                    queue.push(at);
                }
            }
        }
        if !scopes.is_empty() {
            held.push(HeldScopes { holder: holder_at, scopes });
        }
    }
    CollectedScopeMembers { members, held }
}

/// Gives a member the provenance a top-level declaration of its holder's module carries.
fn stamp_as_member(roots: &mut [Value], at: &Location, holder: &Value, token: &str) {
    let from = &holder["metadata"];
    let Some(Value::Object(metadata)) = value_at_mut(roots, at).and_then(|member| member.get_mut("metadata")) else { return };
    if let Some(module) = from.get("module").filter(|module| module.is_string()) {
        metadata.insert("module".into(), module.clone());
    }
    if let Some(globals) = from.get("moduleGlobals") {
        metadata.insert("moduleGlobals".into(), globals.clone());
    }
    if is_forwarded_declaration(holder) {
        metadata.insert("forwardedInternal".into(), Value::Bool(true));
    }
    metadata.insert("source".into(), Value::String(token.to_string()));
    if let Some(line) = from.get("sourceLine").filter(|line| line.is_number()) {
        metadata.insert("sourceLine".into(), line.clone());
    }
}

/// Every scope member of one analysis, over the set holding them, by token and by place.
pub struct ScopeMembers<'a> {
    roots: &'a [Value],
    members: &'a [ScopeMember],
    by_token: HashMap<&'a str, &'a ScopeMember>,
    by_place: HashMap<&'a Location, &'a ScopeMember>,
    held: HashMap<&'a Location, &'a [DeclaredScope]>,
}

impl<'a> ScopeMembers<'a> {
    pub fn new(roots: &'a [Value], members: &'a [ScopeMember], held: &'a [HeldScopes]) -> Self {
        ScopeMembers {
            roots,
            members,
            by_token: members.iter().map(|member| (member.token.as_str(), member)).collect(),
            by_place: members.iter().map(|member| (&member.at, member)).collect(),
            held: held.iter().map(|each| (&each.holder, each.scopes.as_slice())).collect(),
        }
    }

    /// The member `manifest` is, by the token its collection stamped on it.
    fn member_of(&self, manifest: &Value) -> Option<&'a ScopeMember> {
        let source = manifest.get("metadata")?.get("source")?.as_str()?;
        if !source.starts_with(TOKEN_PREFIX) {
            return None;
        }
        self.by_token.get(source).copied()
    }
}

/// Where the declarations of one analysis stand in its scopes: what Node reads off the identity
/// of each collected member.
pub trait DeclarationScopes {
    /// The address of `manifest` when it is a scope member.
    fn member_address(&self, manifest: &Value) -> Option<ScopeAddress>;
    /// The scope declaring `manifest` when it is a scope member.
    fn member_site(&self, manifest: &Value) -> Option<ScopeSite>;
    /// The scopes `manifest` declares, as the member collection read them — empty for a
    /// declaration it did not walk.
    fn scopes_declared_by(&self, manifest: &Value) -> &[DeclaredScope];
}

/// The state before any member is collected: every declaration is module-level and declares no
/// scope the collection read.
pub struct NoScopeMembers;

pub static NO_SCOPE_MEMBERS: NoScopeMembers = NoScopeMembers;

#[allow(unused_variables)]
impl DeclarationScopes for NoScopeMembers {
    fn member_address(&self, manifest: &Value) -> Option<ScopeAddress> {
        None
    }

    fn member_site(&self, manifest: &Value) -> Option<ScopeSite> {
        None
    }

    fn scopes_declared_by(&self, manifest: &Value) -> &[DeclaredScope] {
        &[]
    }
}

impl DeclarationScopes for ScopeMembers<'_> {
    fn member_address(&self, manifest: &Value) -> Option<ScopeAddress> {
        self.member_of(manifest).map(|member| member.address.clone())
    }

    fn member_site(&self, manifest: &Value) -> Option<ScopeSite> {
        self.member_of(manifest).map(|member| member.site.clone())
    }

    fn scopes_declared_by(&self, manifest: &Value) -> &[DeclaredScope] {
        let at = match self.member_of(manifest) {
            Some(member) => member.at.clone(),
            None => match self.roots.iter().position(|root| std::ptr::eq(root, manifest)) {
                Some(root) => Location { root, keys: Vec::new() },
                None => return &[],
            },
        };
        self.held.get(&at).copied().unwrap_or(&[])
    }
}

/// A declaration's address: a scope member's own, or its module-level one.
pub fn declaration_address(manifest: &Value, scopes: &dyn DeclarationScopes) -> Option<ScopeAddress> {
    if let Some(address) = scopes.member_address(manifest) {
        return Some(address);
    }
    let metadata = manifest.get("metadata")?;
    let name = metadata.get("name")?.as_str()?;
    Some(scope_address(metadata.get("module").and_then(Value::as_str), name))
}

/// The scope `manifest` is declared in, when it is a scope member.
pub fn declaring_scope_of(manifest: &Value, scopes: &dyn DeclarationScopes) -> Option<ScopeSite> {
    scopes.member_site(manifest)
}

/// The scopes `manifest` declares, as the member collection read them.
pub fn scopes_declared_by<'s>(manifest: &Value, scopes: &'s dyn DeclarationScopes) -> &'s [DeclaredScope] {
    scopes.scopes_declared_by(manifest)
}

impl ScopeMemberIndex for ScopeMembers<'_> {
    /// Where a finding about a member stands in its holder: the top-level declaration holding
    /// it, that declaration's file, and the member's place in it (`with[0].steps[1].invoke`), at
    /// every depth of nested scopes.
    fn member_place(&self, at: &FindingPlace) -> Option<WrittenInside> {
        if self.members.is_empty() {
            return None;
        }
        let member = *self.by_token.get(at.file_path?)?;
        let mut path = at.path.unwrap_or_default().to_string();
        let mut current = Some(member);
        let mut root = &member.holder;
        while let Some(each) = current {
            let place = format!("{}[{}]", each.scope_path, each.index);
            path = if path.is_empty() {
                place
            } else if path.starts_with('[') {
                format!("{place}{path}")
            } else {
                format!("{place}.{path}")
            };
            root = &each.holder;
            current = self.by_place.get(&each.holder).copied();
        }
        let holder = value_at(self.roots, root)?;
        Some(WrittenInside {
            resource: DiagnosticResource {
                kind: holder["kind"].as_str().unwrap_or_default().to_string(),
                name: holder["metadata"]["name"].as_str().unwrap_or_default().to_string(),
            },
            file_path: holder["metadata"].get("source").and_then(Value::as_str).map(str::to_string),
            path,
        })
    }
}
