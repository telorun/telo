import { existsSync, readdirSync, readFileSync } from "node:fs";

/**
 * Reading processes from outside, for the runtime-seam tests: whether a process
 * lives, which processes another started, and a value a child wrote to a file.
 * Each is only data, so a test polls it until a deadline.
 */

/** Polls `read` until it answers, failing after `deadlineMs` with what was awaited. */
export async function until<T>(read: () => T | undefined, deadlineMs: number, what: string): Promise<T> {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const last = read();
    if (last !== undefined) return last;
    if (Date.now() > deadline) throw new Error(`timed out after ${deadlineMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw err;
  }
}

/** Kills `pid`, unless it has already exited. */
export function killUnlessGone(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

/** The process id a child wrote to `file`, once it has. */
export const pidIn = (file: string) => () => {
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  return text ? Number(text) : undefined;
};

/** Linux's view of the processes `pid` started: each one's process id, state letter and command line. */
export function childProcessesOf(pid: number): Array<{ pid: number; state: string; command: string }> {
  const children: Array<{ pid: number; state: string; command: string }> = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    let stat: string;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, "utf8");
    } catch {
      continue;
    }
    // `pid (comm) state ppid …` — the command may hold spaces and parentheses.
    const [state, ppid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (Number(ppid) !== pid) continue;
    let command = "";
    try {
      command = readFileSync(`/proc/${entry}/cmdline`, "utf8");
    } catch {
      // gone between the two reads
    }
    children.push({ pid: Number(entry), state: state!, command });
  }
  return children;
}
