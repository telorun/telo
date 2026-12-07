//! The command. Unix's: a platform without one builds the library, and this executable that is a session's front
//! (`supervisor front`) alone. No Node twin.

#![forbid(unsafe_code)]

fn main() -> std::process::ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    // The keeper of this process's contained children, this executable re-run by itself (a session's front too).
    if arguments.first().map(String::as_str) == Some(telo_agent::platform::containment::KEEP_CHILDREN) {
        return telo_agent::platform::containment::keep_children();
    }
    // The session supervisor this executable also is: before anything of the agent's.
    if arguments.first().map(String::as_str) == Some("supervisor") {
        return telo_agent::supervisor::main(&arguments[1..]);
    }
    agent(&arguments)
}

#[cfg(unix)]
fn agent(arguments: &[String]) -> std::process::ExitCode {
    use telo_agent::driver::Replaced;
    std::process::ExitCode::from(telo_agent::program::main(arguments, Replaced::default()))
}

#[cfg(not(unix))]
fn agent(_: &[String]) -> std::process::ExitCode {
    eprintln!("telo-agent runs on Linux and macOS only: on this platform the library is what a host program embeds.");
    std::process::ExitCode::from(1)
}
