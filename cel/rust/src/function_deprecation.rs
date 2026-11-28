//! A deprecated registration and the expression written in its place —
//! `function-deprecation.ts`.
//!
//! A deprecation names its replacement as CEL in which `_0`, `_1`, … stand for the call's
//! values in written order, a receiver first. The checker instantiates it at each call with
//! the call's own value trees, so the warning names what to write and its fix is that
//! expression in the call's place, offered only where every name the replacement reads
//! beside its placeholders is declared.
//!
//! Node items with no twin: none.

use std::sync::Arc;

use telorun_cel_value::json_quote;

use crate::cel_expression::{parse_expression, ParseExpressionOptions};
use crate::root_references::root_references;
use crate::signature::CelSignature;
use crate::syntax_tree::{
    CelBinaryNode, CelCallNode, CelConditionalNode, CelIdentNode, CelIndexNode, CelListElement, CelListNode, CelMapEntry, CelMapNode,
    CelNode, CelQualifiedCallNode, CelReceiverCallNode, CelSelectNode, CelStructEntry, CelStructNode, CelUnaryNode,
};

/// What a registration carries when it is deprecated.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct FunctionDeprecation {
    /// What is wrong with the function, in the registrar's voice.
    pub reason: String,
    /// The CEL written in its place, `_0`, `_1`, … naming the call's values.
    pub replaced_by: String,
}

/// The value a placeholder names, by position, or `None` for any other name.
fn placeholder_index(name: &str) -> Option<usize> {
    let digits = name.strip_prefix('_')?;
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) || (digits.len() > 1 && digits.starts_with('0')) {
        return None;
    }
    digits.parse().ok()
}

fn read(replaced_by: &str) -> Result<Arc<CelNode>, String> {
    let parsed = parse_expression(replaced_by, &ParseExpressionOptions::default()).map_err(|cause| cause.to_string())?;
    match parsed.diagnostic {
        Some(diagnostic) => Err(diagnostic.message),
        None => Ok(parsed.root),
    }
}

/// Why a deprecation cannot be registered for `signature`, or `None` when it can.
pub fn deprecation_refusal(signature: &CelSignature, deprecation: &FunctionDeprecation) -> Option<String> {
    if deprecation.reason.is_empty() {
        return Some("its deprecation gives no reason".into());
    }
    let root = match read(&deprecation.replaced_by) {
        Ok(root) => root,
        Err(message) => {
            return Some(format!(
                "its replacement {} does not read: {message}",
                json_quote(&deprecation.replaced_by)
            ))
        }
    };
    let values = usize::from(signature.receiver.is_some()) + signature.parameters.len();
    for name in root_references(&root) {
        if let Some(at) = placeholder_index(&name) {
            if at >= values {
                let plural = if values == 1 { "" } else { "s" };
                return Some(format!("its replacement names {name}, and the call has {values} value{plural}"));
            }
        }
    }
    None
}

/// A deprecation's replacement, read.
pub(crate) struct ReadReplacement {
    pub root: Arc<CelNode>,
    /// The names it reads beside its placeholders.
    pub reads: Vec<String>,
}

/// The replacement a registered deprecation names, read once it was admitted.
pub(crate) fn read_replacement(deprecation: &FunctionDeprecation) -> ReadReplacement {
    let root = read(&deprecation.replaced_by).expect("a registered deprecation's replacement reads");
    let reads = root_references(&root).into_iter().filter(|name| placeholder_index(name).is_none()).collect();
    ReadReplacement { root, reads }
}

/// The replacement with each placeholder replaced by the call's value tree at its position.
pub(crate) fn instantiate_replacement(root: &Arc<CelNode>, values: &[Arc<CelNode>]) -> Arc<CelNode> {
    replace_idents(root, &|ident| (!ident.absolute).then(|| placeholder_index(&ident.name)).flatten().map(|at| values[at].clone()))
}

/// The tree with each identifier `replace` answers a node for replaced by that node.
pub(crate) fn replace_idents(root: &Arc<CelNode>, replace: &dyn Fn(&CelIdentNode) -> Option<Arc<CelNode>>) -> Arc<CelNode> {
    let map = |node: &Arc<CelNode>| replace_idents(node, replace);
    let mapped = match &**root {
        CelNode::Ident(ident) => return replace(ident).unwrap_or_else(|| root.clone()),
        CelNode::Literal(_) | CelNode::Unparsed(_) => return root.clone(),
        CelNode::List(node) => CelNode::List(CelListNode {
            elements: node
                .elements
                .iter()
                .map(|element| CelListElement { value: map(&element.value), optional: element.optional })
                .collect(),
            range: node.range,
        }),
        CelNode::Map(node) => CelNode::Map(CelMapNode {
            entries: node
                .entries
                .iter()
                .map(|entry| CelMapEntry { key: map(&entry.key), value: map(&entry.value), optional: entry.optional })
                .collect(),
            range: node.range,
        }),
        CelNode::Struct(node) => CelNode::Struct(CelStructNode {
            entries: node.entries.iter().map(|entry| CelStructEntry { value: map(&entry.value), ..entry.clone() }).collect(),
            ..node.clone()
        }),
        CelNode::Select(node) => CelNode::Select(CelSelectNode { operand: map(&node.operand), ..node.clone() }),
        CelNode::Index(node) => {
            CelNode::Index(CelIndexNode { operand: map(&node.operand), index: map(&node.index), ..node.clone() })
        }
        CelNode::Call(node) => CelNode::Call(CelCallNode { args: node.args.iter().map(map).collect(), ..node.clone() }),
        CelNode::QualifiedCall(node) => {
            CelNode::QualifiedCall(CelQualifiedCallNode { args: node.args.iter().map(map).collect(), ..node.clone() })
        }
        CelNode::ReceiverCall(node) => CelNode::ReceiverCall(CelReceiverCallNode {
            receiver: map(&node.receiver),
            args: node.args.iter().map(map).collect(),
            ..node.clone()
        }),
        CelNode::Unary(node) => CelNode::Unary(CelUnaryNode { operand: map(&node.operand), ..node.clone() }),
        CelNode::Binary(node) => {
            CelNode::Binary(CelBinaryNode { left: map(&node.left), right: map(&node.right), ..node.clone() })
        }
        CelNode::Conditional(node) => CelNode::Conditional(CelConditionalNode {
            condition: map(&node.condition),
            when_true: map(&node.when_true),
            when_false: map(&node.when_false),
            range: node.range,
        }),
    };
    Arc::new(mapped)
}
