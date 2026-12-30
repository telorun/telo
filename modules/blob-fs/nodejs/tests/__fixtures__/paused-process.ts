import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { within } from "./deadline.js";

/** The calls a store decides anything by. */
const FILESYSTEM_CALLS = ["lstat", "mkdir", "open", "readdir", "rename", "rm", "rmdir", "unlink"];

/** Far more calls than any one program here makes; one that loops makes them. */
const CALL_LIMIT = 500;

/** How long a program may take to its first filesystem call, and how often one that
 *  does not get there is started afresh. */
const START_DEADLINE_MS = 20_000;
const STARTS = 3;

/** A program that made no filesystem call yet, so another can take its place. */
class NotStarted extends Error {}

interface InspectorMessage {
  id?: number;
  method?: string;
  params?: any;
  result?: any;
  error?: { message: string };
}

/**
 * A program in a process of its own, stopped before one filesystem call it
 * makes. The debugger the runtime carries stops it, so the program runs the
 * code that ships on the real filesystem with nothing in it replaced; stopped is
 * a whole process standing still, and `kill` is SIGKILL.
 */
export class PausedProcess {
  private sent = 0;
  private readonly answers = new Map<number, (message: InspectorMessage) => void>();
  private onPaused = () => {};
  private paused = false;
  private steps = 0;
  /** The filesystem calls it reached, the last of them by name. */
  private reached = 0;
  private onReached = () => {};
  private last = "";
  /** The name of the filesystem call it is stopped before. */
  before = "";
  private readonly printed: Promise<string>;
  private readonly exited: Promise<unknown>;

  private constructor(
    private readonly child: ChildProcess,
    private readonly socket: WebSocket,
    lines: AsyncIterator<string>,
    /** The filesystem call it was first stopped before, counted from 1. */
    readonly at: number,
  ) {
    this.exited = once(child, "close");
    this.printed = lines.next().then(({ done, value }) => {
      if (done) throw new Error("the program ended without printing what came of it");
      return value;
    });
    // A killed program prints nothing, and nobody asks it to.
    this.printed.catch(() => {});
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(String(data)) as InspectorMessage;
      const answer = message.id === undefined ? undefined : this.answers.get(message.id);
      if (typeof answer === "function") answer(message);
      if (message.method === "Runtime.bindingCalled") {
        this.reached += 1;
        this.last = message.params.payload;
        this.onReached();
      }
      if (message.method === "Debugger.paused") {
        this.paused = true;
        this.before = message.params.callFrames[0].functionName;
        this.onPaused();
      }
    });
  }

  /** Runs `program` up to its `nth` filesystem call, counted from 1; answers
   *  nothing when it ended before making that many. `next` takes it on. The
   *  program prints a line once it runs, and waits for one before it does anything. */
  static async stoppedAt(nth: number, program: string, argument: string): Promise<PausedProcess | undefined> {
    for (let start = 1; ; start++) {
      try {
        return await PausedProcess.startedTo(nth, program, argument);
      } catch (err) {
        if (!(err instanceof NotStarted) || start === STARTS) throw err;
      }
    }
  }

  private static async startedTo(nth: number, program: string, argument: string): Promise<PausedProcess | undefined> {
    const child = spawn(process.execPath, ["--inspect=127.0.0.1:0", program, argument], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let started: PausedProcess | undefined;
    try {
      const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
      const socket = new WebSocket(await starting("giving its debugger's address", inspectorAddress(child)));
      await starting("opening its debugger", once(socket, "open"));
      await starting("saying it runs", lines.next());
      started = new PausedProcess(child, socket, lines, nth);
      await starting("setting its breakpoints", started.arm(nth));
      if (await started.go()) return started;
      await started.finish();
      return undefined;
    } catch (err) {
      if (started) await started.kill();
      else child.kill("SIGKILL");
      if (err instanceof NotStarted && started && started.reached > 0) throw new Error(`${err.message}, and then did`);
      throw err;
    }
  }

  /** Sets the breakpoints on the `nth` filesystem call; the program does not run yet. */
  private async arm(nth: number): Promise<void> {
    await this.send("Debugger.enable");
    const functions = await Promise.all(
      FILESYSTEM_CALLS.map((name) =>
        this.send("Runtime.evaluate", { expression: `process.getBuiltinModule("node:fs/promises").${name}` }),
      ),
    );
    await this.send("Runtime.addBinding", { name: "reachedFilesystemCall" });
    await this.send("Runtime.evaluate", { expression: `globalThis.filesystemCallsLeft = ${nth}` });
    await Promise.all(
      functions.map(({ result: { objectId } }, i) =>
        this.send("Debugger.setBreakpointOnFunctionCall", {
          objectId,
          condition: `(reachedFilesystemCall("${FILESYSTEM_CALLS[i]}"), --globalThis.filesystemCallsLeft) <= 0`,
        }),
      ),
    );
  }

  /** Lets the program make the call it is stopped at and stops it before the one
   *  after; false when it ended instead. */
  async next(): Promise<boolean> {
    if ((this.steps += 1) > CALL_LIMIT) {
      throw new Error(`the program made over ${CALL_LIMIT} filesystem calls without ending`);
    }
    return this.runs(() => this.resume("Debugger.resume"));
  }

  /** Tells the program to begin; answers whether it stopped. */
  private async go(): Promise<boolean> {
    const begun = new Promise<void>((resolve) => (this.onReached = resolve));
    const stopped = this.runs(() => void this.child.stdin!.write("go\n"));
    // Settles after `begun` or is given up with it.
    stopped.catch(() => {});
    await starting("its first filesystem call", Promise.race([begun, this.printed]));
    return stopped;
  }

  /** Lets the program run to its end and answers the line it printed. */
  async finish(): Promise<string> {
    if (this.paused) {
      await this.send("Runtime.evaluate", { expression: "globalThis.filesystemCallsLeft = Infinity" });
      await this.resume("Debugger.resume");
    }
    const line = await within("the program's outcome", this.printed, () => this.progress());
    // It ends once no debugger is attached.
    this.socket.close();
    await within("the program's end", this.exited, () => this.progress());
    return line;
  }

  /** How far the program has come, for a deadline that passed. */
  private progress(): string {
    if (this.reached === 0) return "the program was still starting";
    return `the last filesystem call the program reached was ${this.last}, call ${this.reached}`;
  }

  private async resume(method: string): Promise<void> {
    this.paused = false;
    await this.send(method);
  }

  /** Kills the program; nothing happens to one that is gone. */
  async kill(): Promise<void> {
    this.child.kill("SIGKILL");
    await this.exited;
    this.socket.close();
  }

  /** Sends what sets the program going; answers whether it stopped again. */
  private async runs(go: () => Promise<void> | void): Promise<boolean> {
    const stopped = new Promise<true>((resolve) => (this.onPaused = () => resolve(true)));
    await go();
    return within(
      "the program's next filesystem call",
      Promise.race([stopped, this.printed.then(() => false)]),
      () => this.progress(),
    );
  }

  private send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = (this.sent += 1);
    return new Promise((resolve, reject) => {
      this.answers.set(id, ({ result, error }) => {
        this.answers.delete(id);
        if (error) reject(new Error(`${method}: ${error.message}`));
        else resolve(result);
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

/** Awaits a stage of a program's start. */
async function starting<T>(stage: string, work: Promise<T>): Promise<T> {
  let late = false;
  const deadline = () => {
    late = true;
    return "the program was still starting";
  };
  try {
    return await within(stage, work, deadline, START_DEADLINE_MS);
  } catch (err) {
    throw late ? new NotStarted((err as Error).message) : err;
  }
}

/** Where the runtime says it can be debugged, read off its standard error. */
function inspectorAddress(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let said = "";
    child.stderr!.on("data", (chunk: Buffer) => {
      said += chunk;
      const address = /ws:\/\/\S+/.exec(said)?.[0];
      if (address) resolve(address);
    });
    child.once("exit", (code) => reject(new Error(`exited with ${code} before it could be stopped: ${said}`)));
  });
}
