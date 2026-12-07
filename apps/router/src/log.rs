//! What the router says, on stderr, one line each.

use std::io::Write;

pub(crate) fn log(message: &str) {
    // Stderr is the one place a failure could be told; one it does not take has nowhere else to go.
    let _ = writeln!(std::io::stderr(), "telo-router: {message}");
}
