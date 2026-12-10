//! The input contract a call is judged against. A PARTIAL twin of `resolveContract("inputType",
//! …)` in `../../nodejs/src/invocation-contract.ts`: the target's own `inputType`, else the
//! nearest one along its kind's `extends` chain, each an inline schema or a named shape read in
//! the module that writes it (`named_shape_reading`). A contract a declaration projects or types
//! from elsewhere (`x-telo-schema-projection-from`, `x-telo-value-schema-from`) is read as the
//! walk reads such a node — opaque — and the output contract has no reader here.

use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::definition_registry::DefinitionRegistry;
use crate::extends_resolution::ancestor_chain;
use crate::kind_declaration::Definition;
use crate::named_shape_reading::NamedShapes;
use crate::value_schema_walk::SchemaPlace;

const INPUT_TYPE: &str = "inputType";

/// What a target's input contract is, as this analysis reads it.
#[derive(Debug)]
pub enum InputContract<'s> {
    /// The contract's schema, its root read in the module that wrote it.
    Declared(SchemaPlace<'s>),
    /// The target declares none.
    None,
    /// The target declares one this analysis cannot read.
    Unread,
}

/// The input contract of `target`, a declaration of `definition`'s kind written in `module`.
pub fn input_contract<'r, 'g: 'r>(
    target: &'g Value,
    definition: &'r Definition<'g>,
    registry: &'r DefinitionRegistry<'g>,
    module: Option<&'r str>,
    shapes: &NamedShapes<'g>,
) -> InputContract<'r> {
    if let Some(own) = target.get(INPUT_TYPE).filter(|own| !own.is_null()) {
        return contract_of(own, module, shapes);
    }
    let chain = std::iter::once(definition).chain(ancestor_chain(definition, registry));
    for declarer in chain {
        if let Some(declared) = declarer.document().get(INPUT_TYPE) {
            if declared.is_null() {
                return InputContract::None;
            }
            return contract_of(declared, declarer.module(), shapes);
        }
    }
    InputContract::None
}

/// A type field's schema: inline, or the named shape it names.
fn contract_of<'r, 'g: 'r>(written: &'g Value, module: Option<&'r str>, shapes: &NamedShapes<'g>) -> InputContract<'r> {
    if written.is_object() && !is_tagged_sentinel(written) {
        return InputContract::Declared(SchemaPlace::root_of(written, module));
    }
    match shapes.named(written, module) {
        Some(shape) => InputContract::Declared(SchemaPlace::root_of(shape, module)),
        None => InputContract::Unread,
    }
}
