//! Pure: text in, structured load result out. No I/O, no caches.
//! Mirrors `../../nodejs/src/parse-loaded-file.ts`.
//!
//! Node items with no twin: `ParseOptions` and the parse cache's restored parse. Every Rust
//! consumer reads a file resolved, so the migration phase always runs, as it does for every
//! Node consumer that opts into `migrate`; fragment expansion and precompile run in the Node
//! loader only.

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

use telo_templating::{
    document_tag_findings, document_to_json, JsonRefusal, LinePos, TagRefusal, YamlDocument, YamlError, YamlNodeKind, YamlStream,
    NESTED_PAST_READING,
};

use crate::document_kind_refusal::document_kind_refusals;
use crate::document_name_refusal::document_name_refusals;
use crate::document_schema_depth_refusal::document_schema_depth_refusals;
use crate::document_tag_refusal::document_tag_refusals;
use crate::loaded_types::{LoadedFile, ParseError, ParseErrorOrigin};
use crate::loader_expansion_refusals::loader_expansion_refusals;
use crate::migrations::migrate_manifests;
use crate::position_metadata::{build_document_positions, build_line_offsets, offset_to_position};
use crate::schema_validation::{schema_nesting_exceeded_sentence, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::types::{Position, Range, ResourceManifest};
use crate::yaml_ast::{document_to_ast, manifest_documents, AstDocument};

/// The closed set of YAML errors both loaders name, one sentence each (`ParseErrorKind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum YamlErrorKind {
    DuplicateKey,
    UnresolvedAlias,
    SelfContainingAlias,
    AliasLimit,
    UnclosedQuote,
    UnclosedFlowCollection,
    TabIndentation,
    PlainValueColon,
    BadIndentation,
    InvalidEscape,
    ReservedCharacter,
    StrayClosingBracket,
    /// Read off the document too ([`indented_first_entry`]).
    IndentedFirstEntry,
    Unreadable,
}

impl YamlErrorKind {
    /// Whether the text still reads as written after the error; every other kind loses the
    /// document's structure (`LOCAL_ERROR_KINDS`).
    fn is_local(self) -> bool {
        matches!(self, Self::DuplicateKey | Self::PlainValueColon | Self::InvalidEscape | Self::ReservedCharacter)
    }
}

/// What each YAML error says — one sentence per kind, the same words in both loaders
/// (`PARSE_ERROR_MESSAGES` in the Node twin).
pub fn parse_error_message(kind: YamlErrorKind) -> &'static str {
    match kind {
        YamlErrorKind::DuplicateKey => "This key is already written earlier in the same mapping; a mapping holds each key once, so remove or rename one of the two.",
        YamlErrorKind::UnresolvedAlias => "This alias names no anchor written before it in the document; write the anchor (`&name`) on an earlier value, or write the value out in place of the alias.",
        YamlErrorKind::SelfContainingAlias => "This alias stands inside the value its own anchor names, so the value would hold itself; write the value out in place of the alias, or anchor a value that does not hold it.",
        YamlErrorKind::AliasLimit => "The aliases in this document expand into more copies of their values than a manifest may hold; write the repeated values out, or alias them fewer times.",
        YamlErrorKind::UnclosedQuote => "A quoted value is never closed; end it with the quote character it opens with.",
        YamlErrorKind::UnclosedFlowCollection => "A bracketed list or map ('[…]' or '{…}') is not closed, or a line inside it is not indented past the key holding it; close it with the matching ']' or '}', and indent its continuation lines.",
        YamlErrorKind::TabIndentation => "A tab indents this line; YAML indents with spaces only.",
        YamlErrorKind::PlainValueColon => "A plain (unquoted) value cannot contain ': ' (a colon followed by a space), which the parser reads as a nested mapping; wrap the value in quotes, e.g. `description: \"… encoding: base64 …\"`.",
        YamlErrorKind::BadIndentation => "This line is not indented to match the entries beside it; align it with its siblings, or indent it under the key it belongs to.",
        YamlErrorKind::InvalidEscape => "A double-quoted value holds an escape sequence YAML does not define; write the backslash itself as `\\\\`, or use single quotes, inside which a backslash is literal.",
        YamlErrorKind::ReservedCharacter => "A plain value cannot start with '@' or '`', which YAML reserves; wrap the value in quotes.",
        YamlErrorKind::StrayClosingBracket => "This closing bracket closes nothing that is open; remove it, or write the '[' or '{' it should close.",
        YamlErrorKind::IndentedFirstEntry => "This document's first entry is indented past a later line at its top level; start every top-level entry of a document at the same column.",
        YamlErrorKind::Unreadable => "This is not valid YAML; check the indentation, quoting and brackets at this position.",
    }
}

/// The kind of one of the `yaml` package's errors, read from its code and, where one code
/// covers several causes, its message (`parseErrorKind`).
pub fn parse_error_kind(code: &str, message: &str) -> YamlErrorKind {
    let flow_prefix = |rest: &str| ["Flow sequence", "Flow map"].iter().any(|name| message.strip_prefix(name).is_some_and(|tail| tail.starts_with(rest)));
    let items_prefix = |rest: &str| ["All mapping", "All sequence"].iter().any(|name| message.strip_prefix(name).is_some_and(|tail| tail.starts_with(rest)));
    match code {
        "DUPLICATE_KEY" => YamlErrorKind::DuplicateKey,
        "TAB_AS_INDENT" => YamlErrorKind::TabIndentation,
        "BAD_DQ_ESCAPE" => YamlErrorKind::InvalidEscape,
        "BLOCK_AS_IMPLICIT_KEY" if message.starts_with("Nested mappings are not allowed in compact mappings") => {
            YamlErrorKind::PlainValueColon
        }
        "MISSING_CHAR" if message.starts_with("Missing closing") => YamlErrorKind::UnclosedQuote,
        "MISSING_CHAR" if flow_prefix(" must end with") => YamlErrorKind::UnclosedFlowCollection,
        "BAD_INDENT" if flow_prefix(" in block collection must be sufficiently indented") => {
            YamlErrorKind::UnclosedFlowCollection
        }
        "BAD_INDENT" if items_prefix(" items must start at the same column") => YamlErrorKind::BadIndentation,
        "BAD_SCALAR_START" if message.contains("reserved character") => YamlErrorKind::ReservedCharacter,
        "UNEXPECTED_TOKEN"
            if ["map", "seq"].iter().any(|flow| message.starts_with(&format!("Unexpected flow-{flow}-end token in YAML "))) =>
        {
            YamlErrorKind::StrayClosingBracket
        }
        _ => YamlErrorKind::Unreadable,
    }
}

/// `yaml`'s 1-based `{ line, col }` pair as a 0-based `Range` (`rangeFromLinePos`).
fn range_from_line_pos(line_pos: [LinePos; 2]) -> Range {
    let at = |pos: LinePos| Position { line: pos.line.saturating_sub(1), character: pos.col.saturating_sub(1) };
    Range { start: at(line_pos[0]), end: at(line_pos[1]) }
}

/// One of `yaml`'s errors as a parse error of the loader; a document nested past what is
/// read, the depth refusal of the whole of it.
pub fn yaml_parse_error(error: &YamlError) -> ParseError {
    let origin = if error.message == NESTED_PAST_READING {
        ParseErrorOrigin::Loader { code: SCHEMA_NESTING_EXCEEDED, message: schema_nesting_exceeded_sentence("The document", ValidationUnfinished::ValueDepth), path: None }
    } else {
        ParseErrorOrigin::Yaml(parse_error_kind(error.code, &error.message))
    };
    ParseError {
        document_index: error.document_index,
        origin,
        range: Some(range_from_line_pos(error.line_pos)),
    }
}

/// The extra spaces before the first entry of `document`'s top level, when `error` is the
/// parser giving up on a later line at a lower column: the mistake is the first entry's
/// indentation, not the line the parser stopped at. A byte order mark is no indentation
/// (`indentedFirstEntryRange`).
fn indented_first_entry<'a>(
    document: &YamlDocument,
    error: &YamlError,
    lines: impl FnOnce() -> &'a [&'a str],
    line_offsets: &[usize],
) -> Option<Range> {
    let at_node_end = error.code == "UNEXPECTED_TOKEN"
        && error
            .message
            .strip_prefix("Unexpected ")
            .and_then(|rest| rest.split_once(' '))
            .is_some_and(|(_, tail)| tail.starts_with("at node end"));
    if !at_node_end {
        return None;
    }
    let root = &document.nodes[document.root?];
    let block = matches!(root.kind, YamlNodeKind::Mapping { flow: false, .. } | YamlNodeKind::Sequence { flow: false, .. });
    if !block || error.pos[0] < root.range[1] {
        return None;
    }
    let line = offset_to_position(root.range[0], line_offsets).line;
    let written = *lines().get(line)?;
    let (mark, written) = match written.strip_prefix('\u{feff}') {
        Some(rest) if line == 0 => (1, rest),
        _ => (0, written),
    };
    let spaces = written.len() - written.trim_start_matches(' ').len();
    if spaces <= error.line_pos[0].col.saturating_sub(1) {
        return None;
    }
    Some(Range { start: Position { line, character: mark }, end: Position { line, character: mark + spaces } })
}

/// Whether `error` is `yaml`'s complaint about a tag whose name it could read, which the
/// tag refusals report at the node (`isToldAtTaggedNode`).
fn is_told_at_tagged_node(error: &YamlError) -> bool {
    let message = error.message.as_str();
    let unreadable_name = message.starts_with("Verbatim tags")
        || message.starts_with("Could not resolve tag")
        || message.starts_with("URIError")
        || (message.starts_with("The ") && message.ends_with("tag has no suffix"));
    error.code == "TAG_RESOLVE_FAILED" && !unreadable_name
}

/// The parser's errors that are reported, in its order, and the documents one of them loses
/// the structure of: of each document, every local error written before the first one that
/// does, then that one (`documentErrors`).
fn reported_yaml_errors(stream: &YamlStream, text: &str, line_offsets: &[usize]) -> (Vec<ParseError>, HashSet<usize>) {
    let read: Vec<&YamlError> = stream.errors.iter().filter(|error| !is_told_at_tagged_node(error)).collect();
    let errors: Vec<ParseError> = read.iter().map(|error| yaml_parse_error(error)).collect();
    let local = |index: usize| matches!(errors[index].origin, ParseErrorOrigin::Yaml(kind) if kind.is_local());
    // First by position in the text, the parser's order breaking a tie.
    let mut lost: HashMap<usize, usize> = HashMap::new();
    for (index, error) in read.iter().enumerate().filter(|(index, _)| !local(*index)) {
        let first = lost.entry(error.document_index).or_insert(index);
        if error.pos[0] < read[*first].pos[0] {
            *first = index;
        }
    }
    let kept: Vec<bool> = read
        .iter()
        .enumerate()
        .map(|(index, error)| match lost.get(&error.document_index) {
            None => true,
            Some(&first) => index == first || (local(index) && error.pos[0] < read[first].pos[0]),
        })
        .collect();
    // The text split once, on the first document that asks for a line of it.
    let lines: OnceCell<Vec<&str>> = OnceCell::new();
    let reported = errors
        .into_iter()
        .zip(&read)
        .enumerate()
        .filter(|(index, _)| kept[*index])
        .map(|(index, (mut parse_error, error))| {
            if lost.get(&error.document_index) == Some(&index) {
                let range = stream
                    .documents
                    .get(error.document_index)
                    .and_then(|document| {
                        indented_first_entry(document, error, || lines.get_or_init(|| text.split('\n').collect()), line_offsets)
                    });
                if let Some(range) = range {
                    parse_error.origin = ParseErrorOrigin::Yaml(YamlErrorKind::IndentedFirstEntry);
                    parse_error.range = Some(range);
                }
            }
            parse_error
        })
        .collect();
    (reported, lost.into_keys().collect())
}

pub fn parse_loaded_file(source: &str, requested_url: &str, text: &str) -> LoadedFile {
    let stream = manifest_documents(text);
    let ast_documents: Vec<AstDocument> = stream.documents.iter().map(document_to_ast).collect();
    let positions = build_document_positions(text, &ast_documents);
    let line_offsets = build_line_offsets(text);
    let range_of = |offsets: [usize; 2]| Range {
        start: offset_to_position(offsets[0], &line_offsets),
        end: offset_to_position(offsets[1], &line_offsets),
    };

    // In the Node loader's order: the parser's errors, then the documents an alias makes
    // unreadable, then the loader's own refusals, expansion tags misused among them; the
    // constructs this reader cannot hold, which are no diagnostic, last.
    let (mut parse_errors, broken) = reported_yaml_errors(&stream, text, &line_offsets);
    let mut findings: Vec<ParseError> = Vec::new();
    let mut unsupported: Vec<ParseError> = Vec::new();
    let mut manifests: Vec<Option<ResourceManifest>> = Vec::with_capacity(stream.documents.len());
    for (document_index, document) in stream.documents.iter().enumerate() {
        match document_to_json(document) {
            Ok(manifest) => manifests.push(manifest),
            Err(JsonRefusal::AliasLimit) => {
                manifests.push(None);
                findings.push(ParseError {
                    document_index,
                    origin: ParseErrorOrigin::Yaml(YamlErrorKind::AliasLimit),
                    range: None,
                });
            }
            Err(JsonRefusal::SelfContainingAlias { range }) => {
                manifests.push(None);
                findings.push(ParseError {
                    document_index,
                    origin: ParseErrorOrigin::Yaml(YamlErrorKind::SelfContainingAlias),
                    range: Some(range_of(range)),
                });
            }
            Err(JsonRefusal::UnresolvedAlias { range }) => {
                manifests.push(None);
                findings.push(ParseError {
                    document_index,
                    origin: ParseErrorOrigin::Yaml(YamlErrorKind::UnresolvedAlias),
                    range: Some(range_of(range)),
                });
            }
            Err(JsonRefusal::Tag(error)) => {
                manifests.push(None);
                let TagRefusal::Unsupported(construct) = error.refusal;
                unsupported.push(ParseError {
                    document_index,
                    origin: ParseErrorOrigin::Unsupported(construct),
                    range: error.range.map(range_of),
                });
            }
        }
    }
    findings.extend(document_kind_refusals(&mut manifests, &positions));
    findings.extend(document_name_refusals(&mut manifests, &positions));
    let (tags, misuses): (Vec<_>, Vec<_>) =
        stream.documents.iter().map(document_tag_findings).map(|found| (found.refusals, found.expansion)).unzip();
    findings.extend(document_tag_refusals(&tags, range_of));
    findings.extend(document_schema_depth_refusals(&mut manifests, &positions));
    for (document_index, found) in misuses.into_iter().enumerate() {
        for misuse in found {
            findings.push(ParseError {
                document_index,
                origin: ParseErrorOrigin::Loader { code: misuse.code, message: misuse.message, path: None },
                range: Some(range_of(misuse.range)),
            });
        }
    }

    for (document_index, manifest) in manifests.iter().enumerate() {
        let Some(manifest) = manifest else { continue };
        for refusal in loader_expansion_refusals(manifest) {
            let range = positions
                .get(document_index)
                .and_then(|position| position.position_index.get(&refusal.path))
                .copied();
            findings.push(ParseError {
                document_index,
                origin: ParseErrorOrigin::Loader { code: refusal.code, message: refusal.message, path: refusal.data_path },
                range,
            });
        }
    }

    findings.append(&mut unsupported);
    // The passes above run on a broken document too, each dropping what no later reader can
    // hold; only what they say of one is left out.
    parse_errors.extend(findings.into_iter().filter(|finding| !broken.contains(&finding.document_index)));

    // The migration phase, immediately after parse and before anything else reads the tree,
    // so a rule only ever matches what the author wrote.
    let migrations = migrate_manifests(source, &mut manifests, None);

    LoadedFile {
        source: source.to_string(),
        requested_url: requested_url.to_string(),
        text: text.to_string(),
        manifests,
        ast_documents,
        positions,
        parse_errors,
        migrations,
    }
}
