//! The CLI's exit status (`cli/README.md`, "Exit status"): 0 when the command did its work,
//! 1 when the work failed, 2 when the invocation was refused before any work began, 75 when the
//! work failed only because a remote it needed was temporarily unavailable.
//! Mirrors `../../nodejs/src/exit-status.ts`.

pub const EXIT_FAILED: i32 = 1;

/// A refused invocation: a command line the parser rejects, a start `TELO_APP_CLI`
/// refuses.
pub const EXIT_REFUSED: i32 = 2;

/// A temporary failure (sysexits `EX_TEMPFAIL`): the only failure was a remote that could not
/// be reached, so trying again later may succeed. Any terminal failure beside it makes it 1.
pub const EXIT_TEMPORARY: i32 = 75;
