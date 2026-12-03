//! The command. No Node twin.

#![forbid(unsafe_code)]

use std::process::ExitCode;

use telo_deploy_agent::driver::Replaced;
use telo_deploy_agent::program;

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    ExitCode::from(program::main(&arguments, Replaced::default()))
}
