import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";

export interface GuardOptions {
  /** The path of {@link GUARD_SCRIPT}. */
  script: string;
  /** The host's environment, which a guard finds its own tools through. */
  env: Record<string, string | undefined>;
  /** Called when the guard ends before it was told to, so nothing contains the program any more. */
  lost: () => void;
}

const WINDOWS = process.platform === "win32";

/** The script this platform's guard runs, as a file of this module. */
export const GUARD_SCRIPT = WINDOWS ? "./guards/windows.ps1" : "./guards/posix.sh";

/**
 * What ends one program's whole process tree, whatever becomes of this process: a small script
 * in a process of its own, whose standard input only this process holds open. That input ends
 * with this process, a SIGKILL included, and the script then ends the tree. It runs before the
 * program does, so no moment is left uncovered.
 *
 * On POSIX a member is known by {@link marker} in its environment, by the program's session or
 * by its parent; on Windows by the job object the program was put in.
 */
export class ProcessTreeGuard {
  /** The environment variable the program is started with, which its descendants inherit. */
  readonly marker = `TELO_PROCESS_TREE_${randomUUID().replaceAll("-", "").toUpperCase()}`;
  private script: GuardScript | undefined;
  private program: { pid: number; exited: boolean } | undefined;
  private ending: Promise<void> | undefined;

  constructor(private readonly options: GuardOptions) {}

  /** Starts the guard; the program may start once this resolves. */
  async arm(): Promise<void> {
    this.script = await GuardScript.start(this.options, this.marker, false);
    void this.script.ended.then(() => {
      if (!this.ending) this.options.lost();
    });
  }

  /** Names the program's process, which must lead a session of its own (on Windows, hold a console of its own). */
  async adopt(pid: number): Promise<void> {
    this.program = { pid, exited: false };
    await this.script!.adopt(pid);
  }

  /** Says the program's process has ended: its number may name another one by now. */
  programExited(): void {
    if (this.program) this.program.exited = true;
  }

  /** Windows' request to stop: a break on the program's console. Resolves with why it could not be sent. */
  async sendBreak(): Promise<string | undefined> {
    return this.script!.sendBreak();
  }

  /** Ends every process of the tree still running. Rejects when one could not be ended. */
  end(): Promise<void> {
    return (this.ending ??= this.endTree());
  }

  private async endTree(): Promise<void> {
    let script = this.script!;
    if (script.hasEnded) {
      script = await GuardScript.start(this.options, this.marker, true);
      if (this.program && !(process.platform === "win32" && this.program.exited)) await script.adopt(this.program.pid);
    }
    if (this.program?.exited) script.programExited();
    await script.end();
  }
}

/** One run of the platform's script and the lines exchanged with it. */
class GuardScript {
  hasEnded = false;
  /** Settles once the script's process has ended; never rejects. */
  readonly ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private readonly answers: AsyncIterator<string>;
  private stderr = "";

  private constructor(private readonly child: ChildProcess) {
    this.ended = new Promise((resolve) => {
      child.once("close", (code, signal) => {
        this.hasEnded = true;
        resolve({ code, signal });
      });
    });
    child.stderr!.setEncoding("utf8").on("data", (text: string) => (this.stderr = (this.stderr + text).slice(-4_096)));
    // Writing to a script that has ended fails here; `ended` is what says so.
    child.stdin!.on("error", () => undefined);
    this.answers = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
  }

  static async start(options: GuardOptions, marker: string, late: boolean): Promise<GuardScript> {
    const child = WINDOWS ? windowsScript(options) : posixScript(options, marker, late);
    if (child.pid === undefined) {
      const error = await new Promise<Error>((resolve) => child.once("error", resolve));
      throw new Error(`what contains its processes could not be started: ${error.message}`);
    }
    const script = new GuardScript(child);
    if (WINDOWS) await script.answer("ready");
    return script;
  }

  async adopt(pid: number): Promise<void> {
    this.write(`adopt ${pid}`);
    if (WINDOWS) await this.answer("adopted");
  }

  programExited(): void {
    this.write("exited");
  }

  async sendBreak(): Promise<string | undefined> {
    this.write("break");
    const { value } = await this.answers.next();
    if (value === "broken") return undefined;
    return typeof value === "string" ? value.replace(/^refused /, "") : "what contains its processes has ended";
  }

  /** Ends the script's input, at which it ends the tree. */
  async end(): Promise<void> {
    this.child.stdin!.end();
    const { code, signal } = await this.ended;
    if (code !== 0) throw new Error(this.stderr.trim() || `the script ending its processes ended with ${signal ?? `status ${code}`}`);
  }

  private write(line: string): void {
    this.child.stdin!.write(`${line}\n`);
  }

  private async answer(expected: string): Promise<void> {
    const { value } = await this.answers.next();
    if (value === expected) return;
    await this.ended;
    throw new Error(`what contains its processes failed: ${this.stderr.trim() || "it ended without a word"}`);
  }
}

function posixScript(options: GuardOptions, marker: string, late: boolean): ChildProcess {
  return spawn("/bin/sh", [options.script, marker, ...(late ? ["late"] : [])], {
    cwd: "/",
    env: options.env,
    // A session of its own: neither a terminal's interrupt nor a signal to this process's group reaches it.
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function windowsScript(options: GuardOptions): ChildProcess {
  const root = options.env.SystemRoot ?? options.env.SYSTEMROOT ?? "C:\\Windows";
  // Read as text rather than run as a file: a file is held to the machine's execution policy.
  const command = "& ([scriptblock]::Create([IO.File]::ReadAllText($env:TELO_PROCESS_GUARD)))";
  return spawn(
    join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    {
      env: { ...options.env, TELO_PROCESS_GUARD: options.script },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
}
