import { isChildProcess, runChildProcess, type KernelOptions } from "@telorun/kernel";
import { outErrLine } from "./output.js";
import { runningAsBinary } from "./package/carrier.js";
import { installBuiltinBrowserEntryProvider } from "./browser-entries/builtin-browser-entry-provider.js";
import { installStandaloneRuntime } from "./standalone/standalone-runtime.js";

/**
 * The command line that restarts this program, for `KernelOptions.childCommand`:
 * a `ctx.runtime` child is another process of the same distribution.
 *
 * A single-file executable (the standalone `telo`, a packaged app) is its own
 * command, with no arguments — a packaged app's argv belongs to the app. Under
 * Node it is the runtime, its flags (minus the inspector's, which would collide
 * on the port the parent holds) and the entry script.
 */
export function cliChildCommand(
  execPath: string = process.execPath,
  execArgv: readonly string[] = process.execArgv,
  entry: string | undefined = process.argv[1],
  binary: boolean = runningAsBinary(),
): NonNullable<KernelOptions["childCommand"]> {
  if (binary || !entry) return { command: execPath, args: [] };
  return { command: execPath, args: [...withoutInspector(execArgv), entry] };
}

/** Drops `--inspect*`, `--inspect-brk*` and `--debug-port`, whose value may be a separate argument. */
function withoutInspector(execArgv: readonly string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < execArgv.length; i++) {
    const arg = execArgv[i];
    if (/^--(inspect(-brk|-wait|-port)?|debug-port)(=|$)/.test(arg)) {
      if (!arg.includes("=") && execArgv[i + 1] !== undefined && !execArgv[i + 1].startsWith("-") && /^[\w.:[\]-]*\d+$/.test(execArgv[i + 1])) i++;
      continue;
    }
    kept.push(arg);
  }
  return kept;
}

/**
 * Child-mode dispatch. Every entry calls it before anything that acts on argv
 * (a packaged app's payload, `TELO_APP_CLI`, the command line): when the process
 * was started by a kernel as a `ctx.runtime` child it runs the process-wide
 * setup a kernel needs and serves the child; the process exits with its result.
 * Returns whether it took over, so the caller returns without starting anything.
 */
export function dispatchChildMode(): boolean {
  if (!isChildProcess()) return false;
  installStandaloneRuntime();
  installBuiltinBrowserEntryProvider();
  runChildProcess({ childCommand: cliChildCommand() }).then(
    (code) => process.exit(code),
    (err: unknown) => {
      outErrLine(`telo: child process failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      process.exit(1);
    },
  );
  return true;
}
