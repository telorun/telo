//! The placement of findings: how a finding moves to where its author wrote it, and what it
//! carries into the finishing step. A partial twin of `../../nodejs/src/placement.ts`: a scope
//! member's finding moved into its holder, then each finding's provenance recorded — its file,
//! read once scope members are placed and before origins are, where it stands for the form refusals
//! (`FormPlace`) and the refusals it is (`CarriedCover`) — then an extraction's finding moved to the root of its origin chain,
//! labelled by it, every quoted place re-rooted. Node rides the provenance on the diagnostic under
//! a symbol no serialization sees; here it rides beside it ([`PlacedDiagnostic`]) and the
//! finishing step strips it.
//!
//! Owed, with the passes that produce what they move: forward views and template bodies (3d-18),
//! and expansions (3e-19).

use std::rc::Rc;

use crate::quoted_place::{reported_at_holder, rerooted_quotes};
use crate::types::{AnalysisDiagnostic, DiagnosticResource, WrittenAt};
use crate::validate_reference_forms::{FormPlace, FormPlaces};

/// What a carried cover tests: whether it covers `diagnostic`, given that finding's provenance.
pub type CoverTest = dyn Fn(&AnalysisDiagnostic, &Provenance) -> bool;

/// A refusal a finding carries: what it covers holds only where it does not.
pub struct CarriedCover {
    /// The written places it covers (`finishing_pipeline::cover_key`, `file_cover_key`);
    /// absent, the refusal's own declaration.
    pub keys: Option<Vec<String>>,
    /// The refusal of a declaration a whole module is read through
    /// (`requires_gate::module_read_through_refusal`), which covers no other one of its kind.
    pub read_through: bool,
    pub covers: Rc<CoverTest>,
}

/// What placement knew of a finding before it moved it.
#[derive(Clone, Default)]
pub struct Provenance {
    /// Its file, once scope members are placed and before origins are.
    pub file: Option<String>,
    /// Where its declaration's extraction chain stands for the form refusals.
    pub form: Option<FormPlace>,
    /// The refusals it is.
    pub refuses: Vec<Rc<CarriedCover>>,
}

/// A finding in written coordinates, with its provenance.
pub struct PlacedDiagnostic {
    pub diagnostic: AnalysisDiagnostic,
    pub provenance: Provenance,
}

/// The refusals a finding is, given the finding and its file.
pub type Refusals<'a> = dyn Fn(&AnalysisDiagnostic, Option<&str>) -> Option<Vec<Rc<CarriedCover>>> + 'a;

/// Where a finding about a declaration written inside another stands: the declaration of the
/// world holding it, its file, and the finding's place in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenInside {
    pub resource: DiagnosticResource,
    pub file_path: Option<String>,
    pub path: String,
}

/// The place a finding names: the declaration it is about, its file, its path.
pub struct FindingPlace<'d> {
    pub resource: Option<&'d DiagnosticResource>,
    pub file_path: Option<&'d str>,
    pub path: Option<&'d str>,
}

/// A world's scope members: where a finding about one stands in its holder.
pub trait ScopeMemberIndex {
    fn member_place(&self, at: &FindingPlace) -> Option<WrittenInside>;
}

/// Where a finding about an extraction stands in the declaration it was written in, `rerouted`
/// when that is another declaration, whose label the finding then takes.
pub struct ExtractionPlace {
    pub inside: WrittenInside,
    pub rerouted: bool,
    pub kind_label: Option<String>,
}

/// What a world's extraction drew out of its declarations.
pub trait OriginIndex {
    fn extraction_place(&self, at: &FindingPlace) -> Option<ExtractionPlace>;
}

/// What one world places its findings through.
#[derive(Default)]
pub struct PlacementWorld<'a> {
    pub scope_members: Option<&'a dyn ScopeMemberIndex>,
    /// What extraction drew out of the world's declarations, scope members aside.
    pub origins: Option<&'a dyn OriginIndex>,
    /// How a finding stands for the form refusals among `origins`.
    pub forms: Option<&'a FormPlaces<'a>>,
    /// The refusals a finding is.
    pub refusals: Option<&'a Refusals<'a>>,
}

pub struct Placement<'a> {
    world: PlacementWorld<'a>,
}

impl<'a> Placement<'a> {
    pub fn new(world: PlacementWorld<'a>) -> Self {
        Self { world }
    }

    /// Each of `found` in written coordinates, carrying its provenance.
    pub fn place(&self, found: Vec<AnalysisDiagnostic>) -> Vec<PlacedDiagnostic> {
        found
            .into_iter()
            .map(|diagnostic| {
                let diagnostic = match self.world.scope_members {
                    Some(members) => into_holder(diagnostic, members),
                    None => diagnostic,
                };
                let file = diagnostic.data.as_ref().and_then(|data| data.file_path.clone());
                let mut refuses = self.world.refusals.and_then(|refusals| refusals(&diagnostic, file.as_deref())).unwrap_or_default();
                let form = self.world.forms.map(|forms| forms.place_of(&diagnostic));
                refuses.extend(form.as_ref().and_then(|form| form.refuses.clone()).map(form_cover));
                let diagnostic = match self.world.origins {
                    Some(origins) => through_origins(diagnostic, origins),
                    None => diagnostic,
                };
                PlacedDiagnostic { diagnostic: rerooted_quotes(diagnostic), provenance: Provenance { file, form, refuses } }
            })
            .collect()
    }

    /// Each of `found`, already in written coordinates, carrying its provenance.
    pub fn as_written(&self, found: Vec<AnalysisDiagnostic>) -> Vec<PlacedDiagnostic> {
        found
            .into_iter()
            .map(|diagnostic| {
                let file = diagnostic.data.as_ref().and_then(|data| data.file_path.clone());
                let refuses = self.world.refusals.and_then(|refusals| refusals(&diagnostic, file.as_deref())).unwrap_or_default();
                PlacedDiagnostic { diagnostic, provenance: Provenance { file, form: None, refuses } }
            })
            .collect()
    }
}

/// A refused `__ref` key's cover: every finding, no form refusal itself, one of whose points is
/// `point`.
fn form_cover(point: String) -> Rc<CarriedCover> {
    let covers = move |_: &AnalysisDiagnostic, provenance: &Provenance| provenance.form.as_ref().is_some_and(|form| !form.refusal && form.points.contains(&point));
    Rc::new(CarriedCover { keys: None, read_through: false, covers: Rc::new(covers) })
}

fn place_of(diagnostic: &AnalysisDiagnostic) -> FindingPlace<'_> {
    let data = diagnostic.data.as_ref();
    FindingPlace {
        resource: data.and_then(|data| data.resource.as_ref()),
        file_path: data.and_then(|data| data.file_path.as_deref()),
        path: data.and_then(|data| data.path.as_deref()),
    }
}

/// `d` with the place its `data.writtenAt` names moved as `place` moves a finding written there.
fn with_written_at_placed(mut d: AnalysisDiagnostic, place: &dyn Fn(&FindingPlace) -> Option<WrittenInside>) -> AnalysisDiagnostic {
    let Some(written) = d.data.as_ref().and_then(|data| data.written_at.as_ref()) else { return d };
    let at = FindingPlace { resource: written.resource.as_ref(), file_path: written.file_path.as_deref(), path: written.path.as_deref() };
    let Some(moved) = place(&at) else { return d };
    if let Some(data) = d.data.as_mut() {
        data.written_at = Some(WrittenAt { resource: Some(moved.resource), file_path: moved.file_path, path: Some(moved.path) });
    }
    d
}

/// A finding about a scope member moved into its holder, at the member's place there.
fn into_holder(d: AnalysisDiagnostic, index: &dyn ScopeMemberIndex) -> AnalysisDiagnostic {
    let mut placed = with_written_at_placed(d, &|at| index.member_place(at));
    let Some(at) = index.member_place(&place_of(&placed)) else { return placed };
    if let Some(data) = placed.data.as_mut() {
        data.resource = Some(at.resource);
        data.file_path = at.file_path;
        data.path = Some(at.path);
    }
    placed
}

/// A finding about an extraction moved to where it was written, labelled by the declaration it
/// was written in.
fn through_origins(d: AnalysisDiagnostic, index: &dyn OriginIndex) -> AnalysisDiagnostic {
    let mut d = with_written_at_placed(d, &|at| index.extraction_place(at).map(|place| place.inside));
    let Some(at) = index.extraction_place(&place_of(&d)) else { return d };
    let from = d.data.as_ref().and_then(|data| data.resource.clone());
    if let Some(data) = d.data.as_mut() {
        data.resource = Some(at.inside.resource.clone());
        data.file_path = at.inside.file_path.clone();
        data.path = Some(at.inside.path.clone());
    }
    if !at.rerouted {
        return d;
    }
    reported_at_holder(d, &at.inside.path, from.as_ref(), &at.inside.resource, at.kind_label.as_deref())
}
