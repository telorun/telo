//! The command. No Node twin.

#![forbid(unsafe_code)]

fn main() -> std::process::ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if let Some(status) = telo_studio_server::hidden(&arguments) {
        return status;
    }
    telo_studio_server::program::main(&arguments)
}
