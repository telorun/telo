//! The eval modes `x-telo-eval` gives a field: evaluated at load, evaluated per invocation, named
//! for the resource's consumer and never evaluated (`accessor`), or evaluated by whoever consumes
//! the resource's output (`delegated`). Mirrors `../../nodejs/src/eval-mode.ts`.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CelEvalMode {
    Compile,
    Runtime,
    Accessor,
    Delegated,
}

impl CelEvalMode {
    /// The mode as the vocabulary writes it.
    pub fn as_str(self) -> &'static str {
        match self {
            CelEvalMode::Compile => "compile",
            CelEvalMode::Runtime => "runtime",
            CelEvalMode::Accessor => "accessor",
            CelEvalMode::Delegated => "delegated",
        }
    }
}
