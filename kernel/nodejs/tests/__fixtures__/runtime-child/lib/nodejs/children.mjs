import { spawn } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

// Spins on the thread until its marker file exists, looking for it every 50 ms: a
// check on every turn floods the filesystem, which on Windows slows the whole machine.
export const busyWait = {
  async create(resource) {
    return {
      run() {
        while (!existsSync(resource.marker)) {
          const next = performance.now() + 50;
          while (performance.now() < next) {
            // a synchronous wait: nothing else in this process runs meanwhile
          }
        }
      },
    };
  },
};

// Ends its process without a word.
export const crash = {
  async create() {
    return {
      run() {
        process.kill(process.pid, "SIGKILL");
      },
    };
  },
};

// Holds the application open, and never finishes undoing that: its teardown writes its file and hangs.
export const stubborn = {
  async create(resource, ctx) {
    return {
      run() {
        return ctx
          .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("stubborn") }))
          .effect("never undone", async () => ({
            result: undefined,
            inverse: () => {
              writeFileSync(resource.teardownFile, "");
              return new Promise(() => {});
            },
          }));
      },
    };
  },
};

// Writes its process id, then holds the application open — or spins on the thread.
export const pidHolder = {
  async create(resource, ctx) {
    return {
      run() {
        writeFileSync(resource.pidFile, String(process.pid));
        if (resource.spin) {
          for (;;) {
            // stuck: the process's own thread never runs again
          }
        }
        return ctx.effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("pid holder") }));
      },
    };
  },
};

// A tcp echo server serving the socket held for its port.
export const tcpEcho = {
  async create(resource, ctx) {
    const port = Number(resource.listen.port);
    return {
      run() {
        return ctx
          .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("tcp echo") }))
          .effect("held socket", async () => {
            const claim = await ctx.claimListener(port, (connection) => {
              void (async () => {
                for await (const chunk of connection.inbound) await connection.write(chunk);
                await connection.close();
              })();
            });
            if (!claim) throw new Error(`no socket is held for tcp port ${port}`);
            return { result: undefined, inverse: () => claim.release() };
          });
      },
    };
  },
};

// A udp echo server serving the socket held for its port.
export const udpEcho = {
  async create(resource, ctx) {
    const port = Number(resource.listen.port);
    return {
      run() {
        return ctx
          .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("udp echo") }))
          .effect("held socket", async () => {
            let receive = () => {};
            const claim = await ctx.claimDatagramListener(port, (datagram) => receive(datagram));
            if (!claim) throw new Error(`no socket is held for udp port ${port}`);
            receive = ({ data, peer }) => void claim.send(data, peer);
            return { result: undefined, inverse: () => claim.release() };
          });
      },
    };
  },
};

// Writes the watch generation its kernel is, or `none`.
export const printWatchGeneration = {
  async create(resource, ctx) {
    return {
      run() {
        ctx.stdout.write(ctx.watchGeneration ?? "none");
      },
    };
  },
};

// The isolation a resource asks its children for, when it names one.
const isolationOf = (resource) => (resource.isolation ? { isolation: resource.isolation } : {});

// Runs a child manifest of this module to its end, passing its output on.
export const runChild = {
  async create(resource, ctx) {
    return {
      async run() {
        const run = await ctx.runtime.run(await ctx.resolveModuleFile(resource.source), isolationOf(resource));
        const forwarded = Promise.all([
          (async () => {
            for await (const chunk of run.stdout) ctx.stdout.write(chunk);
          })(),
          (async () => {
            for await (const chunk of run.stderr) ctx.stderr.write(chunk);
          })(),
        ]);
        const code = await run.exitCode;
        await forwarded;
        if (code !== 0) throw new Error(`the child exited with ${code}`);
      },
    };
  },
};

async function forwardUntilExit(ctx, run) {
  const forwarded = Promise.all([
    (async () => {
      for await (const chunk of run.stdout) ctx.stdout.write(chunk);
    })(),
    (async () => {
      for await (const chunk of run.stderr) ctx.stderr.write(chunk);
    })(),
  ]);
  const code = await run.exitCode;
  await forwarded;
  if (code !== 0) throw new Error(`the child exited with ${code}`);
}

// A Service starting a child from run(), which has no ambient span: it hands on the run's own.
export const serviceChild = {
  async create(resource, ctx) {
    return {
      async run(runCtx) {
        const traceParent = ctx.traceCarrier(runCtx);
        await forwardUntilExit(
          ctx,
          await ctx.runtime.run(await ctx.resolveModuleFile(resource.source), {
            ...isolationOf(resource),
            ...(traceParent ? { traceParent } : {}),
          }),
        );
      },
    };
  },
};

// A Service starting a child from work it registered: it hands on the span of that work's own request.
export const requestChild = {
  async create(resource, ctx) {
    return {
      async run() {
        const request = await ctx.openSpan(undefined, { ref: { kind: "Children.RequestChild", name: "request" }, label: "request" });
        const traceParent = ctx.traceCarrier(request.context);
        await forwardUntilExit(
          ctx,
          await ctx.runtime.run(await ctx.resolveModuleFile(resource.source), {
            ...isolationOf(resource),
            ...(traceParent ? { traceParent } : {}),
          }),
        );
        await request.settle("ok");
      },
    };
  },
};

// Starts a program that inherits this process's standard streams and outlives it,
// writes both process ids, then holds the application open.
export const orphanHolder = {
  async create(resource, ctx) {
    return {
      run() {
        const program = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { stdio: "inherit" });
        program.unref();
        writeFileSync(resource.orphanPidFile, String(program.pid));
        writeFileSync(resource.pidFile, String(process.pid));
        return ctx.effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("orphan holder") }));
      },
    };
  },
};

// Like orphanHolder, but the program writes 64 KiB blocks to its stdout until `LIMIT` bytes are
// accepted, logging one line to `logFile` each time 300 ms pass with no write accepted
// (`stuck:<bytes>`), when one is accepted after that (`moved:<bytes>`), and `done:<bytes>` at the limit.
const ORPHAN_FLOOD = `
const { appendFileSync } = require("node:fs");
const log = process.argv[1], LIMIT = 64 * 1024 * 1024, block = "x".repeat(64 * 1024);
let acked = 0, stuck = false, watchdog;
const arm = () => { clearTimeout(watchdog); watchdog = setTimeout(() => { stuck = true; appendFileSync(log, "stuck:" + acked + "\\n"); arm(); }, 300); };
const next = () => {
  process.stdout.write(block, () => {
    acked += block.length;
    if (stuck) { stuck = false; appendFileSync(log, "moved:" + acked + "\\n"); }
    if (acked >= LIMIT) { clearTimeout(watchdog); appendFileSync(log, "done:" + acked + "\\n"); process.exit(0); }
    arm();
    next();
  });
};
arm();
next();
`;
export const orphanFlood = {
  async create(resource, ctx) {
    return {
      run() {
        const program = spawn(process.execPath, ["-e", ORPHAN_FLOOD, resource.logFile], { stdio: "inherit" });
        program.unref();
        writeFileSync(resource.orphanPidFile, String(program.pid));
        writeFileSync(resource.pidFile, String(process.pid));
        return ctx.effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("orphan flood") }));
      },
    };
  },
};

// Writes its process id, then `pieces` pieces of `size` characters to its stdout, each on a turn of its own.
export const writeOutput = {
  async create(resource, ctx) {
    return {
      async run() {
        writeFileSync(resource.pidFile, String(process.pid));
        for (let piece = 0; piece < Number(resource.pieces); piece++) {
          ctx.stdout.write(String(piece % 10).repeat(Number(resource.size)));
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      },
    };
  },
};

// Answers each line on its stdin: `now` with its clock's wall reading, `arm <ms>` by arming a
// timer on its clock (`armed`, then `fired <reading>` when it fires), `end` by letting the application end.
export const clockProbe = {
  async create(resource, ctx) {
    return {
      run() {
        return ctx.effect("kernel hold", async () => {
          const hold = ctx.acquireHold("clock probe");
          let held = true;
          const release = () => {
            if (held) hold();
            held = false;
          };
          const lines = createInterface({ input: ctx.stdin });
          lines.on("line", (line) => {
            const [command, ms] = line.split(" ");
            if (command === "now") ctx.stdout.write(`now ${ctx.clock.now()}\n`);
            else if (command === "arm") {
              ctx.clock.schedule(Number(ms), () => ctx.stdout.write(`fired ${ctx.clock.now()}\n`));
              ctx.stdout.write("armed\n");
            } else if (command === "end") {
              lines.close();
              release();
            }
          });
          return { result: undefined, inverse: release };
        });
      },
    };
  },
};

// Runs a child manifest of this module, handing it each line of its own stdin and its output on.
export const relayChild = {
  async create(resource, ctx) {
    return {
      async run() {
        const run = await ctx.runtime.run(await ctx.resolveModuleFile(resource.source), isolationOf(resource));
        const lines = createInterface({ input: ctx.stdin });
        lines.on("line", (line) => void run.stdin.write(`${line}\n`));
        try {
          await forwardUntilExit(ctx, run);
        } finally {
          lines.close();
        }
      },
    };
  },
};

// Checks a manifest through its kernel, writes its process id and the answer, then holds the application open.
export const checkThenHold = {
  async create(resource, ctx) {
    return {
      async run() {
        const result = await ctx.runtime.check(resource.source, isolationOf(resource));
        // Whoever waits for the file reads it once it exists, so it appears whole.
        writeFileSync(`${resource.resultFile}.partial`, JSON.stringify({ pid: process.pid, result }));
        renameSync(`${resource.resultFile}.partial`, resource.resultFile);
        return ctx.effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("check holder") }));
      },
    };
  },
};

/** Prints whether every chunk of its input was bytes, and those bytes in hex. */
export const inputProbe = {
  schema: {},
  async create(_resource, ctx) {
    return {
      run: async () => {
        const chunks = [];
        for await (const chunk of ctx.stdin) chunks.push(chunk);
        const bytes = chunks.every((chunk) => chunk instanceof Uint8Array);
        ctx.stdout.write(`${JSON.stringify({ bytes, hex: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("hex") })}\n`);
      },
    };
  },
};

/** Writes "€" as two pieces of its bytes, then the first byte of another. */
export const splitOutput = {
  schema: {},
  async create(_resource, ctx) {
    return {
      run: async () => {
        const euro = Buffer.from("€");
        for (const piece of [euro.subarray(0, 1), euro.subarray(1), euro.subarray(0, 1)]) {
          await new Promise((resolve) => ctx.stdout.write(piece, resolve));
        }
      },
    };
  },
};
