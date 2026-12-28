//! The one enforcement point of "a reference is written `!ref <name>`, nothing else". A PARTIAL twin
//! of `../../nodejs/src/validate-reference-forms.ts`:
//!
//! - [`validate_instance_reference_forms`], over the shared reach: a bare string, the legacy
//!   `{ kind, name }` of a kind declaring no `name`, and an object holding the `__ref` key;
//! - [`FormPlaces`], how a finding stands for those refusals, which placement reads.
//!
//! The reference forms of template bodies are owed to 3d-18. The Rust kernel reads a dependency's
//! documents through the same check ([`ReferenceForms::dependency_refusals`]).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::{is_tagged_sentinel, parse_ref_source, RefVerdict};
use telorun_sdk_core::manifest_path::{append_concrete_key, concrete_path_of};

use crate::alias_resolver::AliasResolver;
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread};
use crate::definition_registry::DefinitionRegistry;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_declaration::{is_kind_document, Synthesized};
use crate::manifest_visitor::{visit_manifest, ManifestVisitor, RefSiteEvent, ResourceEnterEvent, VisitOptions, VisitWorld};
use crate::module_alias_scope::definition_in_scope;
use crate::named_shape_reading::holds_expansion;
use crate::reference_field_map::{value_at_slot, SlotValueBranches, ValueBranchOutcome};
use crate::reference_site_diagnostics::{found_at, resource_label};
use crate::resolved_reference::{carries_reference_marker, declares_name_field, is_legacy_reference_form, RESOLVED_REFERENCE_MARKER};
use crate::schema_validation::{schema_nesting_exceeded_message, SCHEMA_NESTING_EXCEEDED};
use crate::scope_address::scope_address;
use crate::scope_members::NO_SCOPE_MEMBERS;
use crate::step_bodies::{for_each_step, step_bodies_of};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticFix, DiagnosticFixTag, DiagnosticResource};

const CODE: &str = "INVALID_REFERENCE_FORM";

/// Which spelling an author wrote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReferenceForm {
    /// `{ kind, name }` for a kind whose schema declares no `name` field.
    Object,
    /// An object holding the `__ref` key.
    Marker,
}

/// The refusal sentence, after the resource label: `form`, holding `name`, at `path`.
fn form_message(form: ReferenceForm, name: Option<&str>, path: &str) -> String {
    match form {
        ReferenceForm::Marker => format!(
            "'{RESOLVED_REFERENCE_MARKER}' at '{path}' is not supported — it marks a reference the loader resolved; write a reference as '!ref {}'",
            name.unwrap_or("<name>")
        ),
        ReferenceForm::Object => {
            format!("object reference '{{ kind, name }}' at '{path}' is not supported; write it as '!ref {}'", name.unwrap_or_default())
        }
    }
}

/// `objectFormReader`: the spelling an author wrote at a place of a declaration, each kind read
/// through the analysis it is asked in.
#[derive(Clone, Copy)]
pub struct ObjectFormReader<'a, 'w, 'd> {
    pub registry: &'a DefinitionRegistry<'d>,
    pub aliases: &'a AliasResolver,
    pub aliases_by_module: &'a IndexMap<String, AliasResolver>,
    pub reach: &'a DefinitionReferenceReach<'w, 'd>,
}

impl ObjectFormReader<'_, '_, '_> {
    /// The reference spelling `value` is written in, in a declaration of `module`, with the name it
    /// holds, or `None` for an inline declaration and for a kind that does not resolve — a `name`
    /// beside a misspelled kind is no evidence of a reference. Unread where it is one only by what
    /// its kind's schema declares, and that is not read.
    pub fn form_of(&self, value: &Value, module: Option<&str>) -> Result<Option<(ReferenceForm, Option<String>)>, ReachUnread> {
        let name = || value.get("name").and_then(Value::as_str).map(str::to_string);
        if carries_reference_marker(value) {
            return Ok(Some((ReferenceForm::Marker, name())));
        }
        let unread = RefCell::new(None);
        let declares_name = |kind: &str| {
            let definition = definition_in_scope(self.registry, kind, module, self.aliases, self.aliases_by_module)?;
            match self.reach.effective_schema(definition) {
                Ok(schema) => Some(schema.as_ref().is_some_and(declares_name_field)),
                Err(why) => {
                    unread.replace(Some(why));
                    None
                }
            }
        };
        let legacy = is_legacy_reference_form(value, &declares_name);
        unread.take().map_or_else(|| Ok(legacy.then(|| (ReferenceForm::Object, name()))), Err)
    }
}

/// Where a refused object form was written: the module declaring its holder, the declaration holding
/// it and its path there, which extraction records as an extracted declaration's origin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormSite {
    pub module: Option<String>,
    pub holder: String,
    pub path: String,
    pub form: ReferenceForm,
}

/// One finding of the form check, and the site it refuses — an object form at a place normalization
/// acts on, a reference site or a step target; none for one in plain data.
#[derive(Debug, Clone)]
pub struct FormFinding {
    pub diagnostic: AnalysisDiagnostic,
    pub site: Option<FormSite>,
}

/// Why a resource, or one value in it, is not judged, each reason lifted by its owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FormUnread {
    /// Its reach, or the schema of the kind an object names, is not read (that reason's owner).
    Reach(ReachUnread),
    /// A value branch of the slot reaches a kind whose schema is synthesized (3e-20, 3d-16).
    ValueBranch(Synthesized),
    /// The value holds a choice or a repeat (3e-19).
    Expansion,
}

/// A place no form verdict is made of: the resource, the path there — none for the resource whole —
/// and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnreadForm {
    pub resource: String,
    pub path: Option<String>,
    pub why: FormUnread,
}

/// What the form check finds, and every place it does not judge.
#[derive(Debug, Default)]
pub struct ReferenceForms {
    pub findings: Vec<FormFinding>,
    pub unread: Vec<UnreadForm>,
}

impl ReferenceForms {
    /// What refuses a dependency an import loads, whose own analysis is not the entry's, as Node's
    /// `StaticAnalyzer.referenceForms` answers it: the slots whose value could not finish
    /// validating, then the author-written `__ref` keys. Its legacy `{ kind, name }` is read as the
    /// reference it means.
    pub fn dependency_refusals(&self) -> Vec<&AnalysisDiagnostic> {
        let unfinished = self.findings.iter().filter(|finding| finding.diagnostic.code.as_deref() == Some(SCHEMA_NESTING_EXCEEDED));
        let markers = self.findings.iter().filter(|finding| finding.site.as_ref().is_some_and(|site| site.form == ReferenceForm::Marker));
        unfinished.chain(markers).map(|finding| &finding.diagnostic).collect()
    }
}

/// The reference forms of the declarations of `resources` — each as its author wrote it, before
/// inline extraction and `!ref` resolution — judged by their own fields: `INVALID_REFERENCE_FORM`
/// for a string or an object written as a reference, and `SCHEMA_NESTING_EXCEEDED` for a slot whose
/// value branch could not finish validating its value. A dependency's forwarded declarations are
/// not judged.
pub fn validate_instance_reference_forms<'d>(
    resources: &[Value],
    registry: &DefinitionRegistry<'d>,
    aliases: &AliasResolver,
    aliases_by_module: &IndexMap<String, AliasResolver>,
    reach: &DefinitionReferenceReach<'_, 'd>,
) -> ReferenceForms {
    let forms = ObjectFormReader { registry, aliases, aliases_by_module, reach };
    let mut visitor = FormVisitor { forms, step_targets: HashSet::new(), found: ReferenceForms::default() };
    let world = VisitWorld { defs: registry, aliases, aliases_by_module, reach, scopes: &NO_SCOPE_MEMBERS };
    let options = VisitOptions { discover_nested_refs: true, authored_reference_forms: true };
    visit_manifest(resources.iter().filter(|r| !is_forwarded_declaration(r)), &world, &is_kind_document, options, &mut visitor);
    visitor.found
}

struct FormVisitor<'a, 'w, 'd> {
    forms: ObjectFormReader<'a, 'w, 'd>,
    /// The step targets of the resource being visited: nested discovery reaches them beside plain
    /// data, and only these, with the reach's own sites, are places inline extraction acts on.
    step_targets: HashSet<String>,
    found: ReferenceForms,
}

impl FormVisitor<'_, '_, '_> {
    /// What the value of `event` is refused for, or why it is not judged.
    fn judge(&self, event: &RefSiteEvent) -> Result<Option<FormFinding>, FormUnread> {
        let RefSiteEvent { source: r, concrete_path: path, value, .. } = *event;
        if is_tagged_sentinel(value) {
            return Ok(None);
        }
        if holds_expansion(value) {
            return Err(FormUnread::Expansion);
        }
        let slots: Vec<SlotValueBranches> = event.site.iter().flat_map(|site| &site.slots).map(|slot| slot.branches()).collect();
        let finding = |code: &str, message: String| FormFinding { diagnostic: found_at(r, path, code, message), site: None };
        match value_at_slot(value, &slots, self.forms.registry).map_err(FormUnread::ValueBranch)? {
            ValueBranchOutcome::Accepts => return Ok(None),
            ValueBranchOutcome::Unfinished(unfinished) => {
                let message = schema_nesting_exceeded_message(&resource_label(r), &format!("the value at '{path}'"), unfinished);
                return Ok(Some(finding(SCHEMA_NESTING_EXCEEDED, message)));
            }
            ValueBranchOutcome::Refuses => {}
        }
        if let Value::String(text) = value {
            let hint = ref_hint(text);
            let message = format!("{}: string reference at '{path}' → '{text}' is not supported; write it as '!ref {hint}'", resource_label(r));
            let mut finding = finding(CODE, message);
            // Only where the hint is the value: a dotted name's last segment is a guess.
            if hint == text && is_ref_source_spelling(text) {
                if let Some(data) = finding.diagnostic.data.as_mut() {
                    data.fix = Some(DiagnosticFix { replacement: text.clone(), tag: Some(DiagnosticFixTag::Ref) });
                }
            }
            return Ok(Some(finding));
        }
        let module = r.pointer("/metadata/module").and_then(Value::as_str);
        let Some((form, name)) = self.forms.form_of(value, module).map_err(FormUnread::Reach)? else { return Ok(None) };
        let mut finding = finding(CODE, format!("{}: {}", resource_label(r), form_message(form, name.as_deref(), path)));
        if event.site.is_some() || self.step_targets.contains(path) {
            finding.site =
                Some(FormSite { module: module.map(str::to_string), holder: name_of(r).unwrap_or_default().to_string(), path: path.to_string(), form });
        }
        Ok(Some(finding))
    }

    fn record_unread(&mut self, resource: &Value, path: Option<&str>, why: FormUnread) {
        self.found.unread.push(UnreadForm { resource: resource_label(resource), path: path.map(str::to_string), why });
    }
}

impl<'d> ManifestVisitor<'d> for FormVisitor<'_, '_, 'd> {
    fn on_resource_enter(&mut self, event: &ResourceEnterEvent<'_, 'd>) {
        self.step_targets.clear();
        let Some(definition) = event.definition else { return };
        match self.forms.reach.effective_schema(definition) {
            Ok(None) => {}
            Ok(Some(schema)) => {
                for body in step_bodies_of(event.source, &schema) {
                    for_each_step(&body, &schema, &mut |_, keys| {
                        self.step_targets.insert(append_concrete_key(&concrete_path_of(keys), &body.invoke_field));
                    });
                }
            }
            Err(why) => self.record_unread(event.source, None, FormUnread::Reach(why)),
        }
    }

    fn on_ref(&mut self, event: &RefSiteEvent) {
        match self.judge(event) {
            Ok(finding) => self.found.findings.extend(finding),
            Err(why) => self.record_unread(event.source, Some(event.concrete_path), why),
        }
    }

    fn on_unread(&mut self, source: &Value, why: ReachUnread) {
        self.record_unread(source, None, FormUnread::Reach(why));
    }
}

/// The name a string reference's repair suggests: a dotted name of two dots or more keeps its last
/// segment, any other text is left whole.
fn ref_hint(text: &str) -> &str {
    if text.matches('.').count() < 2 { text } else { text.rsplit('.').next().unwrap_or(text) }
}

/// Whether `text` is what a `!ref` naming a declaration is written as, no family member indexed.
fn is_ref_source_spelling(text: &str) -> bool {
    matches!(parse_ref_source(text), RefVerdict::Parsed(parsed) if parsed.indexes.is_empty())
}

/// Where one finding stands for the form refusals.
#[derive(Debug, Clone, Default)]
pub struct FormPlace {
    /// Whether it is a refusal of a reference form itself.
    pub refusal: bool,
    /// For a refused `__ref` key, the point it refuses.
    pub refuses: Option<String>,
    /// `<declaration>\0<path>` at the finding, then each extraction's place in the declaration it was
    /// drawn out of, innermost first.
    pub points: Vec<String>,
}

/// How the findings over `manifests` stand for the form refusals among them, `sites` being the ones
/// refused. A `__ref` key's consequences are the findings at the slot itself and those about a
/// declaration extracted out of it, found through `metadata.xTeloOrigin` before findings move to the
/// position the author wrote. A name several declarations answer to is no point.
pub struct FormPlaces<'a> {
    sites: Vec<(AnalysisDiagnostic, FormSite)>,
    by_key: HashMap<String, &'a Value>,
    named: HashMap<&'a str, Vec<&'a Value>>,
}

impl<'a> FormPlaces<'a> {
    pub fn new(sites: Vec<(AnalysisDiagnostic, FormSite)>, manifests: impl IntoIterator<Item = &'a Value>) -> Self {
        let mut places = FormPlaces { sites, by_key: HashMap::new(), named: HashMap::new() };
        // Only a refused `__ref` key covers anything.
        if !places.sites.iter().any(|(_, site)| site.form == ReferenceForm::Marker) {
            return places;
        }
        for manifest in manifests {
            let Some(name) = name_of(manifest) else { continue };
            places.by_key.insert(declaration_key(module_of(manifest), name), manifest);
            places.named.entry(name).or_default().push(manifest);
        }
        places
    }

    /// Where `d` stands, its scope member moved into its holder and its origins not yet followed.
    pub fn place_of(&self, d: &AnalysisDiagnostic) -> FormPlace {
        let site = self.sites.iter().find(|(refusal, _)| refusal == d).map(|(_, site)| site);
        let refuses = site.filter(|site| site.form == ReferenceForm::Marker).map(|site| point(&declaration_key(site.module.as_deref(), &site.holder), &site.path));
        FormPlace { refusal: site.is_some(), refuses, points: self.points_of(d) }
    }

    fn points_of(&self, d: &AnalysisDiagnostic) -> Vec<String> {
        let mut points = Vec::new();
        let Some(data) = d.data.as_ref() else { return points };
        let Some(holder) = data.resource.as_ref().and_then(|resource| self.declaration_of(resource, data.file_path.as_deref())) else { return points };
        let key = declaration_key(module_of(holder), name_of(holder).unwrap_or_default());
        points.extend(data.path.as_deref().map(|path| point(&key, path)));
        let mut seen = HashSet::new();
        let mut current = Some(holder);
        while let Some(origin) = current.and_then(|current| Some((current, current.pointer("/metadata/xTeloOrigin")?))) {
            let (drawn, origin) = origin;
            let text = |key: &str| origin.get(key).and_then(Value::as_str);
            let (Some(parent), Some(path)) = (text("parentName"), text("pathFromParent")) else { break };
            // An extraction carries the module of the declaration it came out of.
            let parent = declaration_key(module_of(drawn), parent);
            points.push(point(&parent, path));
            current = self.by_key.get(&parent).copied();
            if !seen.insert(parent) {
                break;
            }
        }
        points
    }

    fn declaration_of(&self, resource: &DiagnosticResource, file: Option<&str>) -> Option<&'a Value> {
        let named = self.named.get(resource.name.as_str())?;
        let mut candidates: Vec<&Value> = named.iter().copied().filter(|m| kind_of(m) == Some(resource.kind.as_str())).collect();
        if candidates.len() > 1 && file.is_some() {
            candidates.retain(|m| m.pointer("/metadata/source").and_then(Value::as_str) == file);
        }
        if let [only] = candidates[..] { Some(only) } else { None }
    }
}

fn module_of(manifest: &Value) -> Option<&str> {
    manifest.pointer("/metadata/module").and_then(Value::as_str)
}

/// A declaration's identity across modules: a name is unique only within the module declaring it.
fn declaration_key(module: Option<&str>, name: &str) -> String {
    scope_address(module, name).key()
}

fn point(declaration: &str, path: &str) -> String {
    format!("{declaration}\0{path}")
}
