import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { within } from "./deadline.js";

/** A program in a process of its own that answers each line it is told with one. */
export class ToldProcess {
  private readonly child: ChildProcess;
  private readonly answers: AsyncIterator<string>;
  private said = "";

  constructor(
    private readonly name: string,
    command: string,
    args: string[],
    env: Record<string, string> = {},
  ) {
    this.child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr!.on("data", (chunk: Buffer) => void (this.said += chunk));
    this.answers = createInterface({ input: this.child.stdout! })[Symbol.asyncIterator]();
  }

  /** Tells it `line` and answers what it says next. */
  async tell(line: string): Promise<string> {
    this.child.stdin!.write(`${line}\n`);
    return this.hears(`${this.name} answering ${line}`);
  }

  /** The next line it says. */
  async hears(what: string): Promise<string> {
    const { done, value } = await within(what, this.answers.next());
    if (done) throw new Error(`${what}: it ended instead: ${this.said}`);
    return value;
  }

  /** Ends its input, which ends it. */
  async end(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.stdin!.end();
    await within(`${this.name}'s end`, once(this.child, "exit"));
  }
}
