//! `TAG_UNKNOWN` at each tag no loader reads and `TAG_SHAPE_INVALID` at each one written
//! where it cannot stand. Mirrors `../../nodejs/src/document-tag-refusal.ts`.

use telo_templating::{telo_tags, TagFinding, TagProblem, YAML_TAGS};

use crate::loaded_types::{ParseError, ParseErrorOrigin};
use crate::nearest_name::nearest_name;
use crate::types::Range;

/// The refusals of each document's tags, `range_of` placing a node's offsets.
pub fn document_tag_refusals(found: &[Vec<TagFinding>], range_of: impl Fn([usize; 2]) -> Range) -> Vec<ParseError> {
    found
        .iter()
        .enumerate()
        .flat_map(|(document_index, findings)| findings.iter().map(move |finding| (document_index, finding)))
        .map(|(document_index, finding)| {
            let (code, message) = match finding.problem {
                TagProblem::Unknown => ("TAG_UNKNOWN", unknown_tag_message(&finding.tag)),
                problem => ("TAG_SHAPE_INVALID", misplaced_tag_message(&finding.tag, problem)),
            };
            ParseError {
                document_index,
                origin: ParseErrorOrigin::Loader { code, message, path: None },
                range: Some(range_of(finding.range)),
            }
        })
        .collect()
}

/// What `tag`, as written, is told when no loader reads it.
pub fn unknown_tag_message(tag: &str) -> String {
    let own = telo_tags();
    let near = nearest_name(tag.trim_start_matches('!'), own.iter().map(|name| &name[1..]));
    let lead = format!("'{tag}' is not a tag Telo reads.");
    match near {
        Some(near) => format!("{lead} Did you mean '!{near}'?"),
        None => {
            let own: Vec<&str> = own.iter().map(String::as_str).collect();
            format!("{lead} Telo's tags are {}, and YAML's are {}; a plain value takes none.", listed(&own), listed(YAML_TAGS))
        }
    }
}

fn misplaced_tag_message(tag: &str, problem: TagProblem) -> String {
    match problem {
        TagProblem::OnList | TagProblem::OnMapping => format!(
            "'{tag}' is written on {}; it takes one text value, so quote the whole of what it holds.",
            if problem == TagProblem::OnList { "a list" } else { "a mapping" }
        ),
        TagProblem::OnKey => format!("'{tag}' is written on a mapping's key, which is plain text; move the tag to the value, or remove it."),
        TagProblem::Unfit => format!("'{tag}' does not fit the value it is written on; write a value of that type, or remove the tag."),
        TagProblem::Unknown => unknown_tag_message(tag),
    }
}

fn listed(names: &[&str]) -> String {
    let (last, rest) = names.split_last().expect("a list of tags");
    format!("{} and {last}", rest.join(", "))
}
