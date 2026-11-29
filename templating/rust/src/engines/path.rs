//! The `!path` engine, mirroring `../../../nodejs/src/engines/path.ts`: a field that names a
//! place — a plain member chain in CEL's member syntax, delivered as `{ root, path }`. Reading
//! the chain and judging where it may stand is the analyzer's and the kernel's; `analyze`
//! reports nothing.
//!
//! Where the twins differ: Node's `compile` leaves the marker, and this one compiles the
//! source as the expression it reads. This kernel has no `{ root, path }` delivery, so the
//! one outcome that makes its compile pass refuse the tag as it refuses `!cel` is a compiled
//! value; a source CEL cannot read is refused by that compile as `!cel`'s is.
//!
//! Node items with no twin: `pathChainOfSource` — nothing in Rust asks for a chain.

use crate::cel::compile::compile_expression;
use crate::cel::verdict_codes::TemplatingError;
use crate::engine::{AnalyzeEnv, AnalyzeResult, CompileEnv, CompileOutcome, TemplatingEngine};

/// Engine name for the tag naming a place, `!path`.
pub const PATH_ENGINE: &str = "path";

pub struct PathEngine;

impl TemplatingEngine for PathEngine {
    fn name(&self) -> &'static str {
        PATH_ENGINE
    }

    fn compile(&self, source: &str, env: &CompileEnv<'_>) -> Result<CompileOutcome, TemplatingError> {
        compile_expression(source, env.cel_env, env.module_names).map(CompileOutcome::Compiled)
    }

    #[allow(unused_variables)]
    fn analyze(&self, source: &str, env: &AnalyzeEnv<'_>) -> AnalyzeResult {
        AnalyzeResult::default()
    }
}
