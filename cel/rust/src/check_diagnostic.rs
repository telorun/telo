//! What the checker says, and the engine's errors — `check-diagnostic.ts`.
//!
//! Every verdict carries its own code and the range of the text it is about, so nothing
//! downstream reads a message. A fix is a whole-source replacement, never a sub-range
//! splice: an expression is usually one scalar of a host's document, and a sub-range
//! means something else the moment that scalar is re-indented.
//!
//! An engine error says the caller used the engine wrongly, so nothing is checked: it is
//! not a verdict about an expression.
//!
//! Node items with no twin: `DiagnosticList` — the checker's list of what it found is
//! private, as on Node's entry.
//!
//! Declared here and not in the Node file:
//! - `CelCheckCode::as_str` — Node holds the code as the string itself.

use std::fmt;

use crate::schema_dependencies::SchemaDependency;
use crate::syntax_tree::SourceRange;

/// Every verdict this engine decides, in Node's order.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum CelCheckCode {
    /// The source could not be read at all (the front end's verdict, carried through).
    SyntaxError,
    /// A type is not the one the expression needs here.
    TypeError,
    /// A name nothing declares.
    UnknownIdentifier,
    /// A member a declared type does not hold.
    UnknownField,
    /// A function nothing registers.
    UnknownFunction,
    /// A registered function called in the other form — `x.f()` for `f(x)`, or back.
    WrongCallForm,
    /// A named type whose type argument differs from the one wanted.
    TypeArgumentMismatch,
    /// A dereference of something that may be null, with no guard proving it is not.
    NullableAccess,
    /// An argument a construct refuses on sight: a macro's shape, or a literal a
    /// registration's guard refuses.
    InvalidArgument,
    /// A construction naming no registered type.
    UnknownType,
    /// A construction naming a language type, a well-known type or a type without the opt-in.
    TypeNotConstructible,
    /// A construction that omits a required field, or writes one as `?field:`.
    MissingField,
    /// A namespaced call naming a function the namespace does not declare.
    FunctionUnresolved,
    /// A namespaced call with the wrong number of arguments.
    FunctionArityMismatch,
    /// A namespaced call whose argument is not the declared type.
    FunctionArgumentMismatch,
    /// A call of a registration marked deprecated — a warning, naming what to write instead.
    DeprecatedFunction,
}

impl CelCheckCode {
    pub fn as_str(self) -> &'static str {
        match self {
            CelCheckCode::SyntaxError => "CEL_SYNTAX_ERROR",
            CelCheckCode::TypeError => "CEL_TYPE_ERROR",
            CelCheckCode::UnknownIdentifier => "CEL_UNKNOWN_IDENTIFIER",
            CelCheckCode::UnknownField => "CEL_UNKNOWN_FIELD",
            CelCheckCode::UnknownFunction => "CEL_UNKNOWN_FUNCTION",
            CelCheckCode::WrongCallForm => "CEL_WRONG_CALL_FORM",
            CelCheckCode::TypeArgumentMismatch => "CEL_TYPE_ARGUMENT_MISMATCH",
            CelCheckCode::NullableAccess => "CEL_NULLABLE_ACCESS",
            CelCheckCode::InvalidArgument => "CEL_INVALID_ARGUMENT",
            CelCheckCode::UnknownType => "CEL_UNKNOWN_TYPE",
            CelCheckCode::TypeNotConstructible => "CEL_TYPE_NOT_CONSTRUCTIBLE",
            CelCheckCode::MissingField => "CEL_MISSING_FIELD",
            CelCheckCode::FunctionUnresolved => "FUNCTION_UNRESOLVED",
            CelCheckCode::FunctionArityMismatch => "FUNCTION_ARITY_MISMATCH",
            CelCheckCode::FunctionArgumentMismatch => "FUNCTION_ARGUMENT_MISMATCH",
            CelCheckCode::DeprecatedFunction => "DEPRECATED_FUNCTION",
        }
    }
}

impl fmt::Display for CelCheckCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Every code, in the one order a host reading the vocabulary reads it.
pub const CEL_CHECK_CODES: [CelCheckCode; 16] = [
    CelCheckCode::SyntaxError,
    CelCheckCode::TypeError,
    CelCheckCode::UnknownIdentifier,
    CelCheckCode::UnknownField,
    CelCheckCode::UnknownFunction,
    CelCheckCode::WrongCallForm,
    CelCheckCode::TypeArgumentMismatch,
    CelCheckCode::NullableAccess,
    CelCheckCode::InvalidArgument,
    CelCheckCode::UnknownType,
    CelCheckCode::TypeNotConstructible,
    CelCheckCode::MissingField,
    CelCheckCode::FunctionUnresolved,
    CelCheckCode::FunctionArityMismatch,
    CelCheckCode::FunctionArgumentMismatch,
    CelCheckCode::DeprecatedFunction,
];

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct CelDiagnosticFix {
    /// The whole expression, corrected.
    pub replacement: String,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct CelCheckDiagnostic {
    pub code: CelCheckCode,
    pub message: String,
    pub range: SourceRange,
    pub fix: Option<CelDiagnosticFix>,
    /// Present only when the host asked (`CheckOptions::schema_nodes`): on a
    /// `CEL_UNKNOWN_FIELD`, a `CEL_TYPE_ERROR` or a `CEL_NULLABLE_ACCESS`, the schema node
    /// the verdict was judged at, as `schema-nodes.ts` reads it.
    pub schema_node: Option<SchemaDependency>,
    /// On a `CEL_UNKNOWN_FIELD` refusing a member the schema declares absent — one whose
    /// schema admits no value, read by something other than a presence test — `true`, so a
    /// host tells it from an undeclared member without reading the message.
    pub absent: bool,
    /// On a verdict that leaves the expression valid (`DEPRECATED_FUNCTION`), `true` — Node's
    /// `severity: "warning"`; every other verdict is an error.
    pub warning: bool,
}

/// Every way the engine refuses its caller, one vocabulary across engines.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum CelEngineErrorCode {
    /// A tree resolved under a different namespace set than the environment's.
    NamespacesMismatch,
    /// A tree the front end already reported a syntax diagnostic for, handed on to run.
    UnreadableExpression,
    /// A loaded module whose integrity header is not the one asked for. No Rust path
    /// raises it: there is no emitter here.
    EmittedModuleRejected,
    /// A registration declaring more values than an implementation receives.
    SignatureTooWide,
}

impl CelEngineErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            CelEngineErrorCode::NamespacesMismatch => "namespaces_mismatch",
            CelEngineErrorCode::UnreadableExpression => "unreadable_expression",
            CelEngineErrorCode::EmittedModuleRejected => "emitted_module_rejected",
            CelEngineErrorCode::SignatureTooWide => "signature_too_wide",
        }
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct CelEngineError {
    pub code: CelEngineErrorCode,
    pub message: String,
}

impl fmt::Display for CelEngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CelEngineError {}
