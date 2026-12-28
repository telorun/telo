//! What a callable declares. A PARTIAL twin of `../../nodejs/src/callable-signature.ts`:
//! `isCallableKind` and `instanceDeclaresSignature`. The signature — `params`, `returns`,
//! `deterministic` — is owed to 3c-11.

use serde_json::Value;

use crate::definition_registry::DefinitionRegistry;
use crate::extends_resolution::{kind_role, DefResolver};
use crate::kind_declaration::Definition;
use crate::role_roster::{entry_point_of, EntryPoint};

/// Whether a kind's role, along `extends`, is entered through `call`: a function reached from CEL.
pub fn is_callable_kind<'d>(definition: Option<&Definition<'d>>, resolve: &DefResolver<'_, '_, 'd>) -> bool {
    entry_point_of(kind_role(definition, resolve).as_deref()) == Some(EntryPoint::Call)
}

/// Whether an instance of `definition` may declare this half of the signature: its kind's author
/// schema lists the field, as `Telo.Function`'s does. Anywhere else a `params:` / `returns:` on an
/// instance is the kind's own configuration.
pub fn instance_declares_signature(definition: &Definition, defs: &DefinitionRegistry, half: &str) -> bool {
    let schema = defs.effective_schema_of(definition);
    schema.as_ref().and_then(|schema| schema.get("properties")).and_then(Value::as_object).is_some_and(|properties| properties.contains_key(half))
}
