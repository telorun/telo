//! The names a declaration left whole may declare: Node draws each declaration written inline in it
//! out under the name its author wrote, else a generated one, so one of those names is not known to
//! be missing while the declaration stays whole.
//!
//! No Node twin: Node leaves none whole. A name is asked for whether or not a slot holds the
//! declaration, since the slots of one left whole may not be read; and of a generated step target's,
//! which opens with the kind running the step body, only what follows that body's field is compared.

use std::collections::HashMap;
use std::rc::Rc;

use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::assemble_analyzed_set::{lifted_at, HolderUnread};
use crate::normalize_inline_resources::{boot_entry_step_name, pascal_case, sanitize_name, site_name, written_inline_name};
use crate::resolved_reference::is_inline_declaration;
use crate::schema_reference::{PathId, SharedPaths};
use crate::scope_declarations::key_text;
use crate::system_kinds::APPLICATION;
use crate::types::{kind_of, name_of};
use crate::value_schema_walk::PathSegment;

/// The names a set of declarations left whole may declare, each with why its holder is; of several,
/// the reason whose owner lifts last.
#[derive(Debug, Clone, Default)]
pub struct UndrawnNames {
    names: HashMap<String, HolderUnread>,
    /// The ends of the generated step target names, from the step's index in its body on.
    step_ends: HashMap<String, HolderUnread>,
}

/// A declaration above a value: what a name generated beneath it starts with.
#[derive(Clone)]
struct Above<'v> {
    declaration: &'v Value,
    name: String,
    /// Whether `name` is the end of a step target's.
    step_end: bool,
    depth: usize,
}

/// A value on the walk.
struct At<'v> {
    value: &'v Value,
    path: PathId,
    /// The object or array holding it.
    within: Option<&'v Value>,
    above: Rc<Vec<Above<'v>>>,
    /// How deep the nearest declaration above it stands.
    nearest: usize,
}

fn keep_latest(known: &mut HashMap<String, HolderUnread>, name: String, why: &HolderUnread) {
    match known.get(&name) {
        Some(held) if lifted_at(held) >= lifted_at(why) => {}
        _ => drop(known.insert(name, why.clone())),
    }
}

impl UndrawnNames {
    pub fn add_name(&mut self, name: &str, why: &HolderUnread) {
        keep_latest(&mut self.names, name.to_string(), why);
    }

    /// Adds every name `holder`, left whole for `why`, may declare.
    pub fn add_holder(&mut self, holder: &Value, why: &HolderUnread) {
        let mut paths: SharedPaths<PathSegment> = SharedPaths::default();
        let own = Above { declaration: holder, name: name_of(holder).unwrap_or_default().to_string(), step_end: false, depth: 0 };
        let mut pending = vec![At { value: holder, path: PathId::ROOT, within: None, above: Rc::new(vec![own]), nearest: 0 }];
        while let Some(At { value, path, within, mut above, mut nearest }) = pending.pop() {
            if is_tagged_sentinel(value) {
                continue;
            }
            if !path.is_root() && is_inline_declaration(value) {
                let keys = paths.segments(path);
                let depth = keys.len();
                let written = written_inline_name(value).map(|name| (name.to_string(), false));
                if let Some((name, _)) = &written {
                    self.add_name(name, why);
                } else {
                    for each in above.iter() {
                        let name = sanitize_name(&site_name(&each.name, Some(each.declaration), &keys[each.depth..]));
                        keep_latest(if each.step_end { &mut self.step_ends } else { &mut self.names }, name, why);
                    }
                }
                let boots = nearest == 0 && kind_of(holder) == Some(APPLICATION);
                let end = || step_target_end(&keys[nearest..], within?, boots).map(|end| (end, true));
                let named = written.or_else(end);
                if let Some((name, step_end)) = named {
                    if step_end {
                        keep_latest(&mut self.step_ends, name.clone(), why);
                    }
                    Rc::make_mut(&mut above).push(Above { declaration: value, name, step_end, depth });
                }
                nearest = depth;
            }
            let mut beneath = |segment, item| pending.push(At { value: item, path: paths.extend(path, segment), within: Some(value), above: above.clone(), nearest });
            match value {
                Value::Array(items) => items.iter().enumerate().for_each(|(index, item)| beneath(PathSegment::Index(index), item)),
                Value::Object(map) => map.iter().for_each(|(key, item)| beneath(PathSegment::Key(key.clone()), item)),
                _ => {}
            }
        }
    }

    /// Why `name` is not known to be missing; none where nothing left whole declares it.
    pub fn why(&self, name: &str) -> Option<&HolderUnread> {
        // The body's field may itself end in digits, so an end may open at any of them.
        let digits = |(at, c): (usize, char)| (at > 0 && c.is_ascii_digit()).then_some(at);
        self.names.get(name).or_else(|| name.char_indices().filter_map(digits).find_map(|at| self.step_ends.get(&name[at..])))
    }
}

/// The end of the name a declaration at `keys` — a step's dispatch target, from the declaration
/// running the step body — is generated: the step's path past the body's field, then its own name.
/// `boots` where the body is an application's boot sequence, whose entries need no name.
fn step_target_end(keys: &[PathSegment], step: &Value, boots: bool) -> Option<String> {
    let (_, step_keys) = keys.split_last()?;
    let [_, PathSegment::Index(index), ..] = step_keys else { return None };
    let unnamed = || (boots && step_keys.len() == 2).then(|| boot_entry_step_name(*index));
    let name = step.get("name").and_then(Value::as_str).map(str::to_string).or_else(unnamed)?;
    Some(step_keys[1..].iter().map(key_text).chain([name]).map(|part| pascal_case(&part)).collect())
}
