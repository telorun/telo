/**
 * The CLI's exit status (`cli/README.md`, "Exit status"): 0 when the command
 * did its work, 1 when the work failed, 2 when the invocation was refused
 * before any work began, 75 when the work failed only because a remote it needed
 * was temporarily unavailable. `telo run` exits with its application's own status.
 *
 * Dependency-free, because `app-cli-switch.ts` reads it before anything else
 * may load.
 */

/** A refused invocation: a command line the parser rejects, a start
 *  `TELO_APP_CLI` / `TELO_APP_INFO` refuses, an option a command refuses
 *  before it starts. `cli/rust` exits the same. */
export const EXIT_REFUSED = 2;

/** A temporary failure (sysexits `EX_TEMPFAIL`): the only failure was a remote
 *  that could not be reached or answered 429 / 5xx, so trying again later may
 *  succeed. Any terminal failure alongside it makes the status 1. `cli/rust`
 *  exits the same. */
export const EXIT_TEMPORARY = 75;
