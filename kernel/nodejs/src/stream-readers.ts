import type { Kernel } from "./kernel.js";

/** The `event_name` of the record saying that nobody reads standard output. */
const STDOUT_READER_GONE = "telo.stdout.reader_gone";
const STDOUT_READER_GONE_TEXT =
  "Nothing reads standard output any more; what the application writes there is discarded.";

/** Who owns this process's standard streams. */
export interface StandardStreamOwner {
  /** The kernel running now, whose log says that stdout lost its reader. */
  kernel(): Kernel | undefined;
  /** Says it on stderr when no kernel runs. */
  writeLine(text: string): void;
}

let owner: StandardStreamOwner | undefined;
let reported = false;

/**
 * Keep this process running when whoever reads its stdout or stderr goes away: what is
 * written there from then on is lost, and the first loss on stdout is logged once. For
 * the program that owns the process's standard streams and runs an application on them,
 * whose end is the application's and never its reader's. Any other stream error is
 * rethrown. A later call only replaces the owner.
 */
export function outliveStreamReaders(current: StandardStreamOwner): void {
  const installed = owner !== undefined;
  owner = current;
  if (installed) return;
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    rethrowUnlessReaderGone(error);
    if (reported) return;
    reported = true;
    const kernel = owner!.kernel();
    // A kernel that has shut down has no sink left.
    if (kernel && kernel.logging.pipeline.sinkCount > 0) {
      kernel.logging.kernelLogger().warn(STDOUT_READER_GONE_TEXT, undefined, { eventName: STDOUT_READER_GONE });
    } else {
      owner!.writeLine(STDOUT_READER_GONE_TEXT);
    }
  });
  process.stderr.on("error", rethrowUnlessReaderGone);
}

function rethrowUnlessReaderGone(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") throw error;
}
