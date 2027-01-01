//! `EVAL_MODE_BRANCH_CONFLICT`: a union whose branches give one property two eval meanings, reported
//! at the kind document declaring it. A PARTIAL twin of `../../nodejs/src/eval-mode-branch-findings.ts`,
//! over the unions of a kind's own schema in one configuration.
//!
//! Silent, each owed to slice 61 with the classes of a named shape: a union inside a named shape, and
//! one a branch of which names a named shape beneath no eval site or delegates to an environment,
//! whose name is not canonical here. A kind whose schema is synthesized is not judged (3e-20, 3d-16).

use serde_json::Value;

use crate::eval_mode_branch_conflict::{conflict_location, eval_mode_branch_conflict_message, union_location, EVAL_MODE_BRANCH_CONFLICT};
use crate::eval_paths::own_union_conflicts;
use crate::kind_document_problem::KindDocumentProblem;
use crate::kind_eval_sites::EvalSiteSchemas;
use crate::value_schema_walk::{render_value_path, PathSegment};

/// Each conflict of `schema` — the schema of the kind named `name`, as the registry holds it — with the
/// place of its union, which the message quotes.
pub fn eval_mode_branch_problems(name: &str, schema: &Value, schemas: &EvalSiteSchemas) -> Vec<(KindDocumentProblem, String)> {
    let in_schema = |at: Vec<PathSegment>| render_value_path(&[vec![PathSegment::Key("schema".into())], at].concat());
    let problems = schemas.reading(schema, |schema, lookup| {
        let conflicts = own_union_conflicts(schema, lookup, &|id| schemas.is_named_shape(id));
        let problems = conflicts.iter().map(|conflict| {
            let message = eval_mode_branch_conflict_message(conflict, &format!("'{name}'"));
            let problem = KindDocumentProblem { code: EVAL_MODE_BRANCH_CONFLICT, message, path: in_schema(conflict_location(conflict)) };
            (problem, in_schema(union_location(conflict)))
        });
        problems.collect()
    });
    // One reading a kind's schema this analysis does not derive is not judged.
    problems.unwrap_or_default()
}
