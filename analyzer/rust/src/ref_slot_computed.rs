//! A value that is computed where it stands. A PARTIAL twin of
//! `../../nodejs/src/ref-slot-computed.ts`: `computedValue` alone. Whether the kind evaluates the
//! field, `REF_SLOT_COMPUTED` and the positions above a slot (`reachPositions`) are owed to 3c-9.

use serde_json::Value;
use telo_templating::{default_registry, tagged_sentinel_parts};

use crate::template_self_forward::is_self_forward;

/// The tag of a CEL expression.
const CEL_ENGINE: &str = "cel";

/// The tag and source of a value computed where it stands: any tag whose engine evaluates
/// expressions, asked of the engine rather than of its name — but a bare `self.<path>`, which a
/// template body navigates.
pub fn computed_value(value: &Value) -> Option<(&str, &str)> {
    let (engine, source) = tagged_sentinel_parts(value)?;
    let evaluates = default_registry().get(engine).is_some_and(|engine| engine.holds_expressions());
    (evaluates && !(engine == CEL_ENGINE && is_self_forward(source))).then_some((engine, source))
}
