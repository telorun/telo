//! The `!path` engine against Node's (`templating/nodejs/tests/path.test.ts`): it reports
//! nothing itself. Where the twins differ, as the engine's header says, this one compiles the
//! source as the expression it reads, so the Rust kernel's compile pass refuses the tag as it
//! refuses `!cel`. Node's `pathChainOfSource` has no twin: nothing in Rust asks for a chain.

use telo_templating::{build_cel_environment, default_registry, AnalyzeEnv, CelHandlers, CompileEnv, CompileOutcome};

#[test]
fn reports_nothing_itself_and_compiles_as_the_expression_it_reads() {
    let env = build_cel_environment(CelHandlers::default());
    let engine = default_registry().get("path").unwrap();
    assert!(engine.analyze("row.id.upperAscii()", &AnalyzeEnv::new(&env)).diagnostics.is_empty());
    let compiled = engine.compile("row.id", &CompileEnv { cel_env: &env, module_names: None }).unwrap();
    assert!(matches!(compiled, CompileOutcome::Compiled(_)));
    assert!(engine.compile("row.", &CompileEnv { cel_env: &env, module_names: None }).is_err());
}
