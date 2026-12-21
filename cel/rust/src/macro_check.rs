//! Typing the macros — the constructs written as calls that are not functions —
//! `macro-check.ts`.
//!
//! A macro binds a name or asks about the shape of its argument, so it cannot be a
//! registered signature: `xs.map(i, i + 1)` has no argument type for `i`, and `has(a.b)` is
//! about whether `b` is there. The tree keeps each one an ordinary call node, so this is
//! where the comprehension appears — in the checker's own lowering, which is also why a
//! macro is not a dispatched call in the call listing. Which arguments a macro binds a name
//! over is the one table in `comprehension_bindings.rs`.
//!
//! Each macro is a sequence of steps the checker drives, so typing a macro body costs no
//! stack: a step asks for the type of a subexpression — in the scope that holds, with one
//! more name bound, or read as a question about presence — and the macro resumes with it.
//! The order of every question and every report is Node's.
//!
//! Everything here is private to the crate, as on Node's entry.
//!
//! Declared differently from the Node file:
//! - `MacroHost` reports only; the three typing questions are [`MacroStep`]s.
//! - The namespaces a macro is written on are `cel` and `optional`, read as names. Node
//!   reads them as keys of a plain object, so a receiver named `constructor`, `toString`
//!   or another key of the object prototype is taken for one there.

use crate::schema_dependencies::ELEMENT_EDGE;
use crate::schema_nodes::{address, SchemaNodeAt};
use crate::cel_type::{
    format_type, is_dyn, list_of, map_of, optional_of, parameter_of, unify, union_of, CelType, PrimitiveName, RecordType,
    BOOL, DYN, INT, STRING,
};
use crate::check_diagnostic::CelCheckCode;
use crate::comprehension_bindings::{bound_names, namespace_macro_binding, receiver_macro_binding, ComprehensionBinding};
use crate::nullable_access::{proven_where_true, Proof};
use crate::syntax_tree::{CelNode, CelReceiverCallNode, CelSelectNode, SourceRange};

/// What a macro needs of the checker around it, beyond the types it asks for.
pub(crate) trait MacroHost {
    fn report(&mut self, code: CelCheckCode, message: String, range: SourceRange);
    /// A verdict naming the schema node its subject was read from.
    fn report_at(&mut self, code: CelCheckCode, message: String, range: SourceRange, node: Option<SchemaNodeAt>);
    /// A descent into one member of a container: a list's element.
    fn read_member(&mut self, container: &CelType, key: &str);
    /// What a record holds under a key no literal names: the union of every member type, each read.
    fn record_member_value(&mut self, record: &RecordType) -> CelType;
    /// The schema node a subexpression's type was read from (`schema_nodes.rs`).
    fn node_at(&self, node: &CelNode) -> Option<SchemaNodeAt>;
    /// The schema node a container's member was read from.
    fn member_node(&self, container: &CelType, key: &str) -> Option<SchemaNodeAt>;
    /// The schema node a union's member `at` was read from.
    fn union_member_node(&self, union: &CelType, at: usize) -> Option<SchemaNodeAt>;
    /// Says the tree node at `key` was read from a schema node.
    fn locate(&mut self, key: usize, at: Option<SchemaNodeAt>);
    /// Says the tree node at `key`'s value is one of `answers`', each checked as its type
    /// (`ResultOrigin`).
    fn relay(&mut self, key: usize, answers: &[(&CelNode, &CelType)]);
}

/// One name a macro binds: its type, and the schema node its value was read from.
#[derive(Clone)]
pub(crate) struct MacroBinding<'a> {
    pub(crate) name: &'a str,
    pub(crate) ty: CelType,
    pub(crate) node: Option<SchemaNodeAt>,
}

fn bound<'a>(name: &'a str, ty: CelType, node: Option<SchemaNodeAt>) -> Vec<MacroBinding<'a>> {
    vec![MacroBinding { name, ty, node }]
}

/// What a macro asks next, or its answer.
pub(crate) enum MacroStep<'a> {
    Done(CelType),
    /// The type of a subexpression in the scope that holds.
    TypeOf(&'a CelNode, MacroFrame<'a>),
    /// The type of a subexpression with more names in scope, and what a guard proves there
    /// of them. No proof made outside about a name bound here holds inside.
    TypeOfBinding(&'a CelNode, Vec<MacroBinding<'a>>, Vec<Proof>, MacroFrame<'a>),
    /// The type of a select read as a question about presence: `has()`'s argument, read as
    /// `.?b` is.
    TypeOfPresence(&'a CelSelectNode, MacroFrame<'a>),
}

/// Where a macro resumes once its question is answered.
pub(crate) struct MacroFrame<'a> {
    state: MacroState<'a>,
}

enum MacroState<'a> {
    /// `has(a.b)`, its argument read.
    Has,
    /// `cel.bind(name, value, body)`, its value typed.
    BindValue { call: &'a CelReceiverCallNode, name: &'a str },
    /// `cel.bind`, its body typed.
    BindBody { call: &'a CelReceiverCallNode },
    /// `optional.of(v)` / `optional.ofNonZeroValue(v)`, its value typed.
    OptionalOf { call: &'a CelReceiverCallNode },
    /// `opt.optMap(v, e)` / `opt.optFlatMap(v, e)`, its receiver typed.
    OptionalReceiver { call: &'a CelReceiverCallNode },
    /// The same, its expression typed.
    OptionalBody { call: &'a CelReceiverCallNode },
    /// A comprehension, its receiver typed.
    ComprehensionReceiver { call: &'a CelReceiverCallNode, binding: ComprehensionBinding },
    /// A comprehension, `types` of its scoped arguments typed so far with `bound` in scope.
    ComprehensionScoped {
        call: &'a CelReceiverCallNode,
        binding: ComprehensionBinding,
        bound: Vec<MacroBinding<'a>>,
        types: Vec<CelType>,
    },
}

fn frame(state: MacroState<'_>) -> MacroFrame<'_> {
    MacroFrame { state }
}

/// The macros written on each reserved namespace.
fn namespace_macros(namespace: &str) -> Option<&'static [&'static str]> {
    match namespace {
        "cel" => Some(&["bind"]),
        "optional" => Some(&["of", "none", "ofNonZeroValue"]),
        _ => None,
    }
}

/// The optional library's two name-binding members, which no signature can state.
fn is_optional_binding_macro(name: &str) -> bool {
    name == "optMap" || name == "optFlatMap"
}

fn receiver_name(call: &CelReceiverCallNode) -> Option<&str> {
    match &*call.receiver {
        CelNode::Ident(ident) => Some(&ident.name),
        _ => None,
    }
}

/// Whether a call is a macro at all — asked before any overload is looked for.
pub(crate) fn is_macro_call(node: &CelNode) -> bool {
    match node {
        CelNode::Call(call) => call.name == "has" && call.args.len() == 1,
        CelNode::ReceiverCall(call) => {
            receiver_macro_binding(&call.name, call.args.len()).is_some()
                || receiver_name(call)
                    .and_then(namespace_macros)
                    .is_some_and(|names| names.contains(&call.name.as_str()))
        }
        _ => false,
    }
}

/// The first step of a macro call that [`is_macro_call`] has accepted. Anything this cannot
/// type reports its own diagnostic and answers `dyn`, so one mistake stays one.
pub(crate) fn start_macro<'a>(node: &'a CelNode, host: &mut dyn MacroHost) -> MacroStep<'a> {
    match node {
        CelNode::Call(call) => match &*call.args[0] {
            // Its shape is already judged: only a select is read.
            CelNode::Select(argument) => MacroStep::TypeOfPresence(argument, frame(MacroState::Has)),
            _ => MacroStep::Done(BOOL),
        },
        CelNode::ReceiverCall(call) => match receiver_name(call).filter(|name| namespace_macros(name).is_some()) {
            Some("cel") => start_bind(call, host),
            Some(_) => start_optional_namespace(call, host),
            None if is_optional_binding_macro(&call.name) && call.args.len() == 2 => {
                MacroStep::TypeOf(&call.receiver, frame(MacroState::OptionalReceiver { call }))
            }
            None => {
                let binding = receiver_macro_binding(&call.name, call.args.len())
                    .expect("a receiver macro is one of the table's forms");
                MacroStep::TypeOf(&call.receiver, frame(MacroState::ComprehensionReceiver { call, binding }))
            }
        },
        _ => MacroStep::Done(DYN),
    }
}

/// Whether the type a frame is handed is one the macro descends into or hands on as its own
/// answer, rather than uses: `map`'s transform, `optMap`'s expression, `cel.bind`'s value and
/// body, `optional.of`'s value, a receiver and `has()`'s argument.
pub(crate) fn macro_hands_on(at: &MacroFrame<'_>) -> bool {
    match &at.state {
        MacroState::Has
        | MacroState::BindValue { .. }
        | MacroState::BindBody { .. }
        | MacroState::OptionalOf { .. }
        | MacroState::OptionalReceiver { .. }
        | MacroState::ComprehensionReceiver { .. } => true,
        MacroState::OptionalBody { call } => call.name == "optMap",
        MacroState::ComprehensionScoped { call, binding, types, .. } => {
            transforms(call, *binding) && types.len() + 1 == binding.scoped_arguments.len()
        }
    }
}

/// The next step of a macro, given the type its last question asked for.
pub(crate) fn resume_macro<'a>(at: MacroFrame<'a>, ty: CelType, host: &mut dyn MacroHost) -> MacroStep<'a> {
    match at.state {
        MacroState::Has => MacroStep::Done(BOOL),
        MacroState::BindValue { call, name } => {
            let at = host.node_at(&call.args[1]);
            MacroStep::TypeOfBinding(&call.args[2], bound(name, ty, at), Vec::new(), frame(MacroState::BindBody { call }))
        }
        MacroState::BindBody { call } => {
            let at = host.node_at(&call.args[2]);
            host.locate(address(call), at);
            host.relay(address(call), &[(&call.args[2], &ty)]);
            MacroStep::Done(ty)
        }
        MacroState::OptionalOf { call } => {
            let at = host.node_at(&call.args[0]);
            host.locate(address(call), at);
            MacroStep::Done(optional_of(ty))
        }
        MacroState::OptionalReceiver { call } => {
            let CelNode::Ident(name) = &*call.args[0] else { return MacroStep::Done(DYN) };
            let receiver_node = host.node_at(&call.receiver);
            let (held, at) = match &ty {
                CelType::Optional(optional) => ((*optional.value).clone(), receiver_node),
                receiver => {
                    if !is_dyn(receiver) && !matches!(receiver, CelType::Parameter(_)) {
                        host.report_at(
                            CelCheckCode::TypeError,
                            format!("{} reads an optional, and {} is not one", call.name, format_type(receiver, false)),
                            call.receiver.range(),
                            receiver_node,
                        );
                    }
                    (DYN, None)
                }
            };
            MacroStep::TypeOfBinding(&call.args[1], bound(&name.name, held, at), Vec::new(), frame(MacroState::OptionalBody { call }))
        }
        MacroState::OptionalBody { call } => {
            let at = host.node_at(&call.args[1]);
            // The wrapping is one value, the optional; its node still names what a verdict reads.
            if call.name == "optMap" {
                host.locate(address(call), at);
                return MacroStep::Done(optional_of(ty));
            }
            if matches!(ty, CelType::Optional(_) | CelType::Dyn | CelType::Parameter(_)) {
                host.locate(address(call), at);
                host.relay(address(call), &[(&call.args[1], &ty)]);
                return MacroStep::Done(ty);
            }
            host.report_at(
                CelCheckCode::TypeError,
                format!("optFlatMap's expression must answer an optional, and it answers {}", format_type(&ty, false)),
                call.args[1].range(),
                at,
            );
            MacroStep::Done(optional_of(DYN))
        }
        MacroState::ComprehensionReceiver { call, binding } => {
            if binding.variables.len() == 2 {
                let (first, second) = iteration_pair(&ty, call, host);
                let Some(names) = bound_names(&call.args, binding) else { return MacroStep::Done(DYN) };
                let second_node = match &ty {
                    CelType::List(_) | CelType::Map(_) => host.member_node(&ty, ELEMENT_EDGE),
                    _ => None,
                };
                let bound = vec![
                    MacroBinding { name: names[0], ty: first, node: None },
                    MacroBinding { name: names[1], ty: second, node: second_node },
                ];
                return next_scoped(call, binding, bound, Vec::new(), host);
            }
            let element = iteration_type(&ty, call, host);
            let CelNode::Ident(name) = &*call.args[binding.variables[0]] else { return MacroStep::Done(DYN) };
            let element_node = match &ty {
                CelType::List(_) => host.member_node(&ty, ELEMENT_EDGE),
                _ => None,
            };
            next_scoped(call, binding, bound(&name.name, element, element_node), Vec::new(), host)
        }
        MacroState::ComprehensionScoped { call, binding, bound, mut types } => {
            types.push(ty);
            next_scoped(call, binding, bound, types, host)
        }
    }
}

/// `cel.bind(name, value, body)` — a name for one value, in scope in the body alone.
fn start_bind<'a>(call: &'a CelReceiverCallNode, host: &mut dyn MacroHost) -> MacroStep<'a> {
    let Some(binding) = namespace_macro_binding("cel", &call.name, call.args.len()) else {
        host.report(
            CelCheckCode::InvalidArgument,
            "cel.bind(name, value, body) takes three arguments: a name, its value, and the expression that reads it"
                .into(),
            call.range,
        );
        return MacroStep::Done(DYN);
    };
    let CelNode::Ident(name) = &*call.args[binding.variables[0]] else { return MacroStep::Done(DYN) };
    MacroStep::TypeOf(&call.args[1], frame(MacroState::BindValue { call, name: &name.name }))
}

/// `optional.of(v)`, `optional.ofNonZeroValue(v)` and `optional.none()`.
fn start_optional_namespace<'a>(call: &'a CelReceiverCallNode, host: &mut dyn MacroHost) -> MacroStep<'a> {
    if call.name == "none" {
        if !call.args.is_empty() {
            host.report(CelCheckCode::InvalidArgument, "optional.none() takes no argument".into(), call.range);
        }
        return MacroStep::Done(optional_of(parameter_of("T")));
    }
    if call.args.len() != 1 {
        host.report(
            CelCheckCode::InvalidArgument,
            format!("optional.{}(value) takes one argument", call.name),
            call.range,
        );
        return MacroStep::Done(optional_of(DYN));
    }
    MacroStep::TypeOf(&call.args[0], frame(MacroState::OptionalOf { call }))
}

/// Whether a comprehension's last scoped argument is a transform, handed on as its answer,
/// and one before it a filter: `map`, and the two-variable `transform…` forms.
fn transforms(call: &CelReceiverCallNode, binding: ComprehensionBinding) -> bool {
    if binding.variables.len() == 2 {
        call.name.starts_with("transform")
    } else {
        call.name == "map"
    }
}

/// The next scoped argument of a comprehension, or its answer once every one is typed.
fn next_scoped<'a>(
    call: &'a CelReceiverCallNode,
    binding: ComprehensionBinding,
    bound: Vec<MacroBinding<'a>>,
    types: Vec<CelType>,
    host: &mut dyn MacroHost,
) -> MacroStep<'a> {
    let transforms = transforms(call, binding);
    if let Some(at) = binding.scoped_arguments.get(types.len()) {
        // `map(e, p, t)` lowers to `p ? [t] : []`, so the transform is read under what `p` proves.
        let proofs = if transforms && binding.scoped_arguments.len() == 2 && types.len() == 1 {
            proven_where_true(&call.args[binding.scoped_arguments[0]])
        } else {
            Vec::new()
        };
        return MacroStep::TypeOfBinding(
            &call.args[*at],
            bound.clone(),
            proofs,
            frame(MacroState::ComprehensionScoped { call, binding, bound, types }),
        );
    }
    let scoped = |at: usize| (&*call.args[binding.scoped_arguments[at]], &types[at]);
    if !transforms {
        require_bool(scoped(0), &call.name, host);
        return MacroStep::Done(if call.name == "filter" {
            list_of(bound[0].ty.clone())
        } else {
            BOOL
        });
    }
    // A transform in both arities: the last scoped argument is the transform, and one more
    // makes the one before it a filter.
    if types.len() == 2 {
        require_bool(scoped(0), &call.name, host);
    }
    let transform = types.last().expect("a comprehension types its body").clone();
    match call.name.as_str() {
        "transformMap" => MacroStep::Done(map_of(bound[0].ty.clone(), transform)),
        "transformMapEntry" => {
            let node = &*call.args[*binding.scoped_arguments.last().expect("a transform is scoped")];
            MacroStep::Done(entry_map_type(node, &transform, host))
        }
        _ => MacroStep::Done(list_of(transform)),
    }
}

/// What `transformMapEntry` builds: the map its transform answers, a record read as the
/// string-keyed map it is.
fn entry_map_type(node: &CelNode, ty: &CelType, host: &mut dyn MacroHost) -> CelType {
    if matches!(ty, CelType::Dyn | CelType::Parameter(_)) {
        return map_of(DYN, DYN);
    }
    let members: Vec<CelType> = match ty {
        CelType::Union(union) => union.members().to_vec(),
        other => vec![other.clone()],
    };
    let mut maps: Vec<CelType> = Vec::new();
    for member in &members {
        match member {
            CelType::Map(_) => maps.push(member.clone()),
            CelType::Record(_) => maps.push(unify(member, &map_of(STRING, parameter_of("V")))),
            CelType::Dyn | CelType::Parameter(_) => maps.push(map_of(DYN, DYN)),
            _ => {
                let at = host.node_at(node);
                host.report_at(
                    CelCheckCode::TypeError,
                    format!("transformMapEntry's transform must answer a map, and it answers {}", format_type(ty, false)),
                    node.range(),
                    at,
                );
                return map_of(DYN, DYN);
            }
        }
    }
    let joined = maps.iter().skip(1).fold(maps[0].clone(), |left, right| unify(&left, right));
    if matches!(joined, CelType::Map(_)) {
        joined
    } else {
        map_of(DYN, DYN)
    }
}

fn require_bool((node, ty): (&CelNode, &CelType), name: &str, host: &mut dyn MacroHost) {
    if matches!(ty, CelType::Dyn | CelType::Parameter(_) | CelType::Primitive(PrimitiveName::Bool)) {
        return;
    }
    let at = host.node_at(node);
    host.report_at(
        CelCheckCode::TypeError,
        format!("{name}'s test must be bool, and it is {}", format_type(ty, false)),
        node.range(),
        at,
    );
}

/// What one step of a two-variable comprehension binds: a list's index (`int`) and element,
/// a map's key and value, a record's member name and the union of its member types — over a
/// union of lists and maps, the union of each member's. A member that is neither is
/// refused, naming it.
fn iteration_pair(receiver: &CelType, call: &CelReceiverCallNode, host: &mut dyn MacroHost) -> (CelType, CelType) {
    match receiver {
        CelType::Dyn | CelType::Parameter(_) => (DYN, DYN),
        CelType::Union(union) => {
            let mut firsts: Vec<CelType> = Vec::new();
            let mut seconds: Vec<CelType> = Vec::new();
            for (at, member) in union.members().iter().enumerate() {
                match member {
                    CelType::Parameter(_) => return (DYN, DYN),
                    CelType::List(_) | CelType::Map(_) | CelType::Record(_) => {
                        let (first, second) = iteration_pair(member, call, host);
                        firsts.push(first);
                        seconds.push(second);
                    }
                    _ => {
                        let node = host.union_member_node(receiver, at).or_else(|| host.node_at(&call.receiver));
                        host.report_at(
                            CelCheckCode::TypeError,
                            format!(
                                "a comprehension reads a list or a map, and {}, a member of {}, is neither",
                                format_type(member, false),
                                format_type(receiver, false)
                            ),
                            call.receiver.range(),
                            node,
                        );
                        return (DYN, DYN);
                    }
                }
            }
            (union_of(firsts), union_of(seconds))
        }
        CelType::List(list) => {
            host.read_member(receiver, ELEMENT_EDGE);
            (INT, (*list.element).clone())
        }
        CelType::Map(map) => {
            host.read_member(receiver, ELEMENT_EDGE);
            ((*map.key).clone(), (*map.value).clone())
        }
        CelType::Record(record) => (STRING, host.record_member_value(record)),
        _ => {
            let at = host.node_at(&call.receiver);
            host.report_at(
                CelCheckCode::TypeError,
                format!("a comprehension reads a list or a map, and {} is neither", format_type(receiver, false)),
                call.receiver.range(),
                at,
            );
            (DYN, DYN)
        }
    }
}

/// What one element of a comprehension's receiver is: a list's element, a map's key.
fn iteration_type(receiver: &CelType, call: &CelReceiverCallNode, host: &mut dyn MacroHost) -> CelType {
    match receiver {
        CelType::Dyn | CelType::Parameter(_) => DYN,
        CelType::Union(union) => {
            let mut elements: Vec<CelType> = Vec::new();
            for (at, member) in union.members().iter().enumerate() {
                match member {
                    CelType::Parameter(_) => return DYN,
                    CelType::List(_) | CelType::Map(_) | CelType::Record(_) => {
                        elements.push(iteration_type(member, call, host));
                    }
                    _ => {
                        let node = host.union_member_node(receiver, at).or_else(|| host.node_at(&call.receiver));
                        host.report_at(
                            CelCheckCode::TypeError,
                            format!(
                                "a comprehension reads a list or a map, and {}, a member of {}, is neither",
                                format_type(member, false),
                                format_type(receiver, false)
                            ),
                            call.receiver.range(),
                            node,
                        );
                        return DYN;
                    }
                }
            }
            union_of(elements)
        }
        CelType::List(list) => {
            host.read_member(receiver, ELEMENT_EDGE);
            (*list.element).clone()
        }
        CelType::Map(map) => (*map.key).clone(),
        CelType::Record(_) => STRING,
        _ => {
            let at = host.node_at(&call.receiver);
            host.report_at(
                CelCheckCode::TypeError,
                format!("a comprehension reads a list or a map, and {} is neither", format_type(receiver, false)),
                call.receiver.range(),
                at,
            );
            DYN
        }
    }
}
