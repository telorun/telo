//! A declaration's own schema checks: its configuration held to its kind's author schema, a kind
//! document's and a module document's to its built-in kind's. A PARTIAL twin of
//! `../../../nodejs/src/own-checks/own-schema-checks.ts` over one configuration.
//!
//! What Node's group also runs, each with the part of the port that brings its reader:
//!
//! - value-schema slots (`valueSchemaJudgement`), projections resolved per resource and the
//!   failures they report (`SCHEMA_PROJECTION_FROM_UNRESOLVED`), path parameters, namespace
//!   prefixes (`XPATH_PREFIX_UNDECLARED`), property names (`PROPERTY_NAME_UNDECLARED`) and
//!   serializable shapes (`SCHEMA_NOT_SERIALIZABLE`): 3d-17. A kind pointing a slot at a
//!   projection is not judged ([`OwnSchemaUnread::Projection`]);
//! - an issue at a host-path slot (`HOST_PATH_RELATIVE`, `HOST_PATH_UNTYPED_SOURCE`) and a module
//!   file's entry against its slot (`HOST_PATH_*_MISMATCH`): 3d-15. Such an issue reports nothing;
//! - a need type's fulfilment (`needTableReportsFinding`): 3e-20, its kind's schema not derived;
//! - narrowed literals, a verdict's creation, its focus and its carves: 3e-19.
//!
//! A literal against its known values (`VALUE_UNKNOWN`) is `known_values`'.

use std::cell::OnceCell;

use serde_json::Value;
use telorun_sdk_core::value_type::value_types;

use crate::assemble_analyzed_set::AnalyzedDeclaration;
use crate::declared_definition::DeclaredDefinition;
use crate::definition_schema_store::{StoreValidation, ValueDefaults};
use crate::definition_reference_reach::ReachUnread;
use crate::extends_resolution::inherited_required_fields;
use crate::kind_declaration::{Definition, ABSTRACT_KIND, DEFINITION_KIND};
use crate::kind_spelling::{printed_kind_in, quote_kind_in};
use crate::manifest_schemas::{expanded_document, expanded_for_reach};
use crate::own_checks::own_check_world::{KindSchema, OwnCheckWorld, OwnSchemaUnread, ValidatedKind};
use crate::own_value_positions::{known_value_positions, own_value_positions};
use crate::plain_literal_decoding::substitute_decoded_cel_fields;
use crate::quoted_place::quoting_issue;
use crate::schema_error_report::{value_type_refusal_code, SchemaIssue};
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::stand_in_findings::{StandIn, StandInClass, StandIns};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_input_defaults::is_null_port_default_finding;
use crate::value_type_defaults::plain;

/// A schema finding on a kind document that a dedicated check reports instead: the `extends:`
/// pattern (`EXTENDS_MALFORMED`) and the `throws:` refusals.
fn kind_document_finding_reported_elsewhere(issue: &SchemaIssue) -> bool {
    if issue.path == "extends" {
        return true;
    }
    if (issue.path == "throws.inherit" || issue.path == "throws.passthrough") && issue.keyword.as_deref() == Some("false schema") {
        return true;
    }
    issue.path.is_empty() && issue.keyword.as_deref() == Some("if")
}

/// The declaration judged, as its findings name it.
struct Subject<'a> {
    m: &'a Value,
    module: Option<&'a str>,
    source: Option<&'a str>,
}

impl<'a> Subject<'a> {
    fn name(&self) -> &'a str {
        name_of(self.m).unwrap_or_default()
    }

    fn printed(&self) -> String {
        format!("{}/{}", printed_kind_in(kind_of(self.m).unwrap_or_default(), self.module), self.name())
    }

    fn data(&self) -> DiagnosticData {
        DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind_of(self.m).unwrap_or_default().to_string(), name: self.name().to_string() }),
            file_path: self.source.map(str::to_string),
            ..Default::default()
        }
    }

    /// `nestingDiagnostic`: a validation of `place` that could not finish.
    fn nesting(&self, place: &str, unfinished: ValidationUnfinished) -> AnalysisDiagnostic {
        AnalysisDiagnostic::error(SCHEMA_NESTING_EXCEEDED, schema_nesting_exceeded_message(&self.printed(), place, unfinished), self.data())
    }

    /// `issue` under `code`, `hint` ending its message.
    fn finding(&self, code: &str, issue: &SchemaIssue, hint: &str) -> AnalysisDiagnostic {
        let (message, quoted_place) = quoting_issue(&format!("{}: ", self.printed()), issue, &issue.path, hint, 0);
        AnalysisDiagnostic::error(code, message, DiagnosticData { path: Some(issue.path.clone()), quoted_place, ..self.data() })
    }
}

/// What `declaration`'s kind refuses in its configuration, or why this analysis cannot say.
/// `unread` holds the JSON Pointer of each value of it no verdict is made at or beneath.
pub fn own_schema_checks<'d>(
    world: &OwnCheckWorld<'_, '_, 'd>,
    declaration: &AnalyzedDeclaration,
    declared: &DeclaredDefinition<'_, 'd>,
    unread: &[String],
) -> Result<Vec<AnalysisDiagnostic>, OwnSchemaUnread> {
    let defs = world.declared_scope.defs;
    let subject = Subject { m: declaration.manifest, module: declaration.module, source: declaration.source };
    let definition = match declared {
        DeclaredDefinition::AbstractDocument => match defs.resolve(ABSTRACT_KIND) {
            Some(definition) => definition,
            None => return Ok(Vec::new()),
        },
        DeclaredDefinition::Ok { definition, .. } => definition,
        _ => return Ok(Vec::new()),
    };
    let kind = world.validated_kinds.of(definition, defs, world.shapes);
    let kind = match &*kind {
        KindSchema::Read(kind) => kind,
        KindSchema::Unvalidated => return Ok(Vec::new()),
        KindSchema::Unread(why) => return Err(why.clone()),
    };
    if matches!(declared, DeclaredDefinition::AbstractDocument) {
        abstract_document_checks(world, &subject, kind, unread)
    } else {
        resource_checks(world, &subject, definition, kind, unread)
    }
}

/// Stand-ins for the values at `unread`, each excusing what is found at or beneath it.
pub(crate) fn unread_stand_ins(unread: &[String]) -> StandIns {
    unread.iter().map(|pointer| (pointer.clone(), StandIn { class: StandInClass::Computed, identity: None })).collect()
}

/// A `Telo.Abstract` held to its built-in schema, judged as written and whole.
fn abstract_document_checks(world: &OwnCheckWorld, subject: &Subject, kind: &ValidatedKind, unread: &[String]) -> Result<Vec<AnalysisDiagnostic>, OwnSchemaUnread> {
    let defs = world.declared_scope.defs;
    match defs.validate_resource_config(&plain(&expanded_document(subject.m)), kind.compiled(), unread_stand_ins(unread), &Vec::new, ValueDefaults::None) {
        StoreValidation::Unfinished(error) => Ok(vec![subject.nesting("the document", ValidationUnfinished::of(&error))]),
        StoreValidation::NotRead(why) => Err(OwnSchemaUnread::Kind(why)),
        StoreValidation::Finished(issues) => Ok(issues
            .iter()
            // `throws:` is the rule-8 pass's, which names the rule.
            .filter(|issue| !kind_document_finding_reported_elsewhere(issue) && issue.path != "throws" && !issue.path.starts_with("throws."))
            .map(|issue| subject.finding("SCHEMA_VIOLATION", issue, ""))
            .collect()),
    }
}

/// A declaration of a resolved kind held to the kind's schema as it is created: literals decoded,
/// each tag stood in for by a value of the type it will be, then every default filled.
fn resource_checks<'d>(
    world: &OwnCheckWorld<'_, '_, 'd>,
    subject: &Subject,
    definition: &Definition<'d>,
    kind: &ValidatedKind,
    unread: &[String],
) -> Result<Vec<AnalysisDiagnostic>, OwnSchemaUnread> {
    let defs = world.declared_scope.defs;
    let m = subject.m;
    let external = |id: &str| kind.document(id);
    let (value, mut stand_ins) = substitute_decoded_cel_fields(&expanded_document(m), &kind.schema, None, Some(&external));
    stand_ins.extend(unread_stand_ins(unread));
    // Each value validated on its own is a leaf of the declaration's depth. Where its reach is not
    // read some of them are not known, which matters only past the limit.
    let positions: OnceCell<Result<Vec<Vec<String>>, ReachUnread>> = OnceCell::new();
    let own_values = || {
        let positions = positions.get_or_init(|| own_value_positions(m, &kind.schema, world.reach.reference_sites(m, subject.module)));
        positions.clone().unwrap_or_else(|_| known_value_positions(m, &kind.schema))
    };
    let issues = match defs.validate_resource_config(&value, kind.compiled(), stand_ins, &own_values, ValueDefaults::Creation { external: Some(&external) }) {
        StoreValidation::Finished(issues) => issues,
        StoreValidation::NotRead(why) => return Err(OwnSchemaUnread::Kind(why)),
        StoreValidation::Unfinished(error) => {
            let unfinished = ValidationUnfinished::of(&error);
            return match positions.into_inner() {
                Some(Err(why)) if unfinished == ValidationUnfinished::ValueDepth => Err(OwnSchemaUnread::Reach(why)),
                _ => Ok(vec![subject.nesting("the resource", unfinished)]),
            };
        }
    };
    if issues.is_empty() {
        return Ok(Vec::new());
    }
    let inherited = inherited_required_fields(definition, &|kind| defs.resolve(kind), &|link| defs.registered_schema_of(link).map(|schema| expanded_for_reach(&schema)));
    let kind_document = kind_of(m) == Some(DEFINITION_KIND);
    let mut out = Vec::new();
    for issue in &issues {
        // A port's `default: null` is `DEFAULT_INVALID`'s one report.
        if (kind_document && kind_document_finding_reported_elsewhere(issue)) || is_null_port_default_finding(m, &issue.path) {
            continue;
        }
        if let Some(code) = value_type_refusal_code(issue) {
            out.push(subject.finding(&code, issue, ""));
            continue;
        }
        if issue.value_type.as_deref().and_then(|name| value_types().get(name)).is_some_and(|entry| entry.from_host.is_some()) {
            continue;
        }
        out.push(subject.finding("SCHEMA_VIOLATION", issue, &inherited_hint(issue, &inherited, definition, subject.module)));
    }
    Ok(out)
}

/// What a missing field a child inherits says of where it comes from, matched against the names
/// the parent requires.
fn inherited_hint(issue: &SchemaIssue, inherited: &[String], definition: &Definition, module: Option<&str>) -> String {
    let missing = issue.missing_property.as_deref().filter(|_| issue.keyword.as_deref() == Some("required"));
    let named: Vec<String> = inherited.iter().filter(|field| Some(field.as_str()) == missing).map(|field| format!("'{field}'")).collect();
    let Some(parent) = definition.extends().filter(|extends| !extends.is_empty() && !named.is_empty()) else { return String::new() };
    format!(
        " — {} {} from {}, which this kind extends without a 'base:' mapping, so the parent's required fields stay on this kind's author surface. Add 'base:' to set them internally; that also narrows the surface to this kind's own schema.",
        named.join(", "),
        if named.len() > 1 { "come" } else { "comes" },
        quote_kind_in(parent, module)
    )
}
