import { readdirSync, readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import Ajv from "ajv";
import { describe, expect, it } from "vitest";
import { ManualClock, type RuntimeError, type RuntimeFailure } from "@telorun/sdk";
import { openLinkListener } from "../src/child-link-listener.js";
import { settleChildRun, type ChildOutput, type ChildProcessExit } from "../src/child-process-run.js";
import { LinkChannels } from "../src/runtime-link-channels.js";
import { ClockServer } from "../src/runtime-link-clock.js";
import {
  encodeLinkFrame,
  LinkAnswerError,
  RUNTIME_LINK_GENERATION,
  RUNTIME_LINK_MESSAGES,
  RuntimeLink,
  type LinkEnd,
  type LinkEnvelope,
} from "../src/runtime-link.js";
import { CHILD_LINK_ADDRESS_ENV, CHILD_LINK_TOKEN_ENV, linkAddressPath, linkTokenBytes } from "../src/runtime-link-address.js";

/**
 * `kernel/runtime-seam-conformance/vectors.json` run through the kernel's two
 * link ends. The link is internal to the kernel — no public input reaches a
 * frame — so its ends are driven directly: every frame of a valid row is sent
 * by the end the row names, its bytes compared to the vector, and handed to the
 * other end; every refused row is refused by its receiver. A row's settlement is
 * the parent's own rule over how the process ended, which no frame carries.
 * The transport rows run the child's address and token readers and the parent's
 * listener, whose address and token exist only in a child's environment.
 */
const vectors = JSON.parse(
  readFileSync(new URL("../../runtime-seam-conformance/vectors.json", import.meta.url), "utf8"),
) as {
  valid: Array<{ name: string; frames: VectorFrame[]; settled?: Settled }>;
  refused: Array<{ name: string; receiver: LinkEnd; frames: VectorFrame[]; settled?: Settled }>;
  transport: {
    addresses: Array<{ address: string; path?: string; refused?: true }>;
    tokens: Array<{ token: string; bytes?: string; refused?: true }>;
    prefaces: Array<{ name: string; connections: PrefaceConnection[] }>;
  };
};

interface PrefaceConnection {
  sends: string;
  ends?: true;
  outcome: "verified" | "closed" | "unreachable";
  /** The outcome on Windows, where it differs. */
  windows?: "closed";
  received?: string;
}

/** How the run a row's link served settled once its process ended. */
interface Settled {
  exit: { code: number | null; signal: NodeJS.Signals | null };
  cut: ChildOutput[];
  exitCode: number;
  failure?: RuntimeFailure;
  stderr: string;
}

interface VectorFrame {
  from: LinkEnd;
  meta: LinkEnvelope;
  data?: string;
  frame: string;
}

const PROTOCOL = new URL("../../../sdk/controller-protocol/", import.meta.url);
const generation = JSON.parse(readFileSync(new URL("generation.json", PROTOCOL), "utf8")).generation;
const ajv = new Ajv({ allErrors: true, strict: false });
const schemas = new Map<string, { request: object; response: object | null }>(
  readdirSync(new URL("messages/", PROTOCOL)).map((file) => {
    const entry = JSON.parse(readFileSync(new URL(`messages/${file}`, PROTOCOL), "utf8"));
    return [entry.name, entry];
  }),
);

function holds(type: string, part: "request" | "response", body: unknown): void {
  const schema = schemas.get(type)?.[part];
  if (!schema) throw new Error(`${type} has no ${part} schema`);
  const validate = ajv.compile(schema);
  if (!validate(body)) throw new Error(`${type} ${part}: ${ajv.errorsText(validate.errors)}`);
}

const bytesOf = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** One end of a link whose sent frames are kept, and whose handlers answer when told to.
 *  A replayed exchange holds the channels' and the clock's own frames as written, so
 *  only a refusing end reads its channels (credit, order, ids it was told of) and
 *  serves a clock (the timers it armed). */
function end(side: LinkEnd, reads = false) {
  const sent: Uint8Array[] = [];
  const answers = new Map<string, Array<{ resolve(ok: Record<string, unknown>): void; reject(err: unknown): void }>>();
  const notified: string[] = [];
  let refusal: Error | undefined;
  const link = new RuntimeLink(
    side,
    { send: (frame) => void sent.push(frame), close: async () => undefined },
    {
      request: (type) =>
        new Promise((resolve, reject) => {
          const queue = answers.get(type) ?? [];
          queue.push({ resolve, reject });
          answers.set(type, queue);
        }),
      notify: (type, payload, data) => {
        notified.push(type);
        if (!reads) return;
        if (type.startsWith("Channel.")) channels.receive(type, payload, data);
        else if (type === "Clock.Schedule" || type === "Clock.Disarm") clock?.receive(type, payload);
      },
      closed: (cause) => (refusal = cause),
    },
  );
  const channels = new LinkChannels(link, side === "parent" ? "p" : "c");
  const clock = reads && side === "parent" ? new ClockServer(link, new ManualClock(0)) : undefined;
  return { link, sent, answers, notified, refusal: () => refusal };
}

/** The run a row settles, as the parent settles it once the child's process ended. */
function settlement(frames: VectorFrame[], settled: Settled, linkRefusal?: Error) {
  const exited = frames.find((frame) => frame.meta.type === "Runtime.Exited")?.meta.payload as
    | { exitCode: number; failure?: RuntimeFailure }
    | undefined;
  const reported = exited && { exitCode: exited.exitCode, ...(exited.failure ? { failure: exited.failure } : {}) };
  // The refusal that kept the run from starting: an error answer to the hello or the run.
  const refused = frames
    .filter((frame) => frame.meta.type === "Session.Hello" || frame.meta.type === "Runtime.Run")
    .map((frame) => (frame.meta.payload as { error?: RuntimeFailure }).error)
    .find((error) => error !== undefined);
  const exit: ChildProcessExit = settled.exit;
  const refusal = linkRefusal && { code: (linkRefusal as RuntimeError).code, message: linkRefusal.message };
  return settleChildRun(exit, reported, false, settled.cut, refused, refusal);
}

const settledAs = (settled: Settled) => ({
  exitCode: settled.exitCode,
  ...(settled.failure ? { failure: settled.failure } : {}),
  appended: settled.stderr,
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("runtime link conformance", () => {
  it("speaks the controller protocol's generation", () => {
    expect(RUNTIME_LINK_GENERATION).toBe(generation);
  });

  it.each(vectors.valid.map((row) => [row.name, row] as const))("carries %s", async (name, row) => {
    const ends = { parent: end("parent"), child: end("child") };
    const outstanding = new Map<string, Promise<unknown>>();
    for (const vector of row.frames) {
      const data = vector.data === undefined ? undefined : bytesOf(vector.data);
      expect(hexOf(encodeLinkFrame(vector.meta, data))).toBe(vector.frame);
      const sender = ends[vector.from];
      const receiver = ends[vector.from === "parent" ? "child" : "parent"];
      const { id, type, payload, session } = vector.meta;
      const answering = vector.from === "parent" ? id % 2 === 0 : id % 2 === 1;
      if (answering) {
        const answer = payload as { ok?: Record<string, unknown>; error?: { code: string; message: string; data?: unknown } };
        if (answer.ok) holds(type, "response", answer.ok);
        const waiting = sender.answers.get(type)?.shift();
        expect(waiting, `${type} ${id} answers a request the ${vector.from} was asked`).toBeDefined();
        if (answer.ok) waiting!.resolve(answer.ok);
        else waiting!.reject(new LinkAnswerError(answer.error!.code, answer.error!.message, answer.error!.data));
        await tick();
      } else {
        holds(type, "request", payload);
        if (vector.from === "parent" && session !== null) sender.link.session = session;
        if (RUNTIME_LINK_MESSAGES[type]!.answered) {
          const pending = sender.link.request(type, payload);
          pending.catch(() => undefined);
          outstanding.set(`${vector.from}:${id}`, pending);
        } else {
          sender.link.notify(type, payload, data);
        }
      }
      expect(sender.sent).toHaveLength(1);
      expect(hexOf(sender.sent.shift()!)).toBe(vector.frame);
      receiver.link.receive(bytesOf(vector.frame));
      if (answering) {
        const requester = `${vector.from === "parent" ? "child" : "parent"}:${id}`;
        const answer = payload as { ok?: unknown; error?: { code: string } };
        if (answer.ok) await expect(outstanding.get(requester)).resolves.toEqual(answer.ok);
        else await expect(outstanding.get(requester)).rejects.toMatchObject({ code: answer.error!.code });
      }
      expect(receiver.refusal()).toBeUndefined();
    }
    if (row.settled) expect(settlement(row.frames, row.settled)).toEqual(settledAs(row.settled));
  });

  it.each(vectors.refused.map((row) => [row.name, row] as const))("refuses %s", async (name, row) => {
    const receiver = end(row.receiver, true);
    if (row.receiver === "parent") receiver.link.session = "s5";
    for (const vector of row.frames) {
      const data = vector.data === undefined ? undefined : bytesOf(vector.data);
      expect(hexOf(encodeLinkFrame(vector.meta, data))).toBe(vector.frame);
      if (vector.from !== row.receiver) {
        receiver.link.receive(bytesOf(vector.frame));
        continue;
      }
      // A frame of the receiver's own, which the refusal depends on.
      const answer = vector.meta.payload as { ok?: Record<string, unknown> };
      if (vector.meta.id % 2 === (row.receiver === "parent" ? 0 : 1)) {
        receiver.answers.get(vector.meta.type)!.shift()!.resolve(answer.ok!);
        await tick();
      } else if (RUNTIME_LINK_MESSAGES[vector.meta.type]!.answered) receiver.link.request(vector.meta.type, vector.meta.payload).catch(() => undefined);
      else receiver.link.notify(vector.meta.type, vector.meta.payload, data);
      expect(hexOf(receiver.sent.shift()!)).toBe(vector.frame);
    }
    expect(receiver.refusal()).toMatchObject({ code: "ERR_CONTROLLER_PROTOCOL_VIOLATION" });
    if (row.settled) expect(settlement(row.frames, row.settled, receiver.refusal())).toEqual(settledAs(row.settled));
  });
});

/** One connection to `path`: what it was written, and whether it ever opened, once it has closed. */
function openConnection(path: string, sends: Buffer, ends: boolean) {
  const client = connect({ path });
  let opened = false;
  let written = 0;
  client.on("connect", () => (opened = true));
  client.on("data", (chunk: Buffer) => (written += chunk.length));
  const closed = new Promise<{ opened: boolean; written: number; error?: string }>((resolve) => {
    let error: string | undefined;
    client.on("error", (err: NodeJS.ErrnoException) => (error = err.code ?? err.message));
    client.on("close", () => resolve({ opened, written, ...(error ? { error } : {}) }));
  });
  if (sends.length > 0) client.write(sends);
  if (ends) client.end();
  return { client, closed };
}

describe("runtime link transport conformance", () => {
  it.each(vectors.transport.addresses.map((row) => [row.address, row] as const))("reads the address %j", (address, row) => {
    if (row.refused) expect(() => linkAddressPath(address)).toThrow(CHILD_LINK_ADDRESS_ENV);
    else expect(linkAddressPath(address)).toBe(row.path);
  });

  it.each(vectors.transport.tokens.map((row) => [row.token, row] as const))("reads the token %s", (token, row) => {
    if (row.refused) expect(() => linkTokenBytes(token)).toThrow(CHILD_LINK_TOKEN_ENV);
    else expect(hexOf(linkTokenBytes(token))).toBe(row.bytes);
  });

  it.each(vectors.transport.prefaces.map((row) => [row.name, row] as const))("answers %s", async (name, row) => {
    let verify!: (opened: { socket: Socket; rest: Buffer }) => void;
    const verified = new Promise<{ socket: Socket; rest: Buffer }>((resolve) => (verify = resolve));
    const failures: Error[] = [];
    const listener = await openLinkListener({
      verified: (socket, rest) => verify({ socket, rest }),
      refused: () => undefined,
      failed: (error) => failures.push(error),
    });
    const path = linkAddressPath(listener.address);
    const clients: Socket[] = [];
    const pending: Array<() => Promise<void>> = [];
    try {
      for (const connection of row.connections) {
        const sends = Buffer.from(connection.sends.replace("{token}", listener.token), "hex");
        const { client, closed } = openConnection(path, sends, connection.ends === true);
        clients.push(client);
        const outcome = (process.platform === "win32" && connection.windows) || connection.outcome;
        const seen = async () => {
          if (outcome !== "verified") {
            const ended = await closed;
            expect({ opened: ended.opened, written: ended.written }).toEqual({ opened: outcome === "closed", written: 0 });
            return;
          }
          const { socket, rest } = await verified;
          clients.push(socket);
          const want = connection.received!.length / 2;
          let got = rest;
          if (got.length < want) {
            await new Promise<void>((resolve) => {
              socket.on("data", (chunk: Buffer) => {
                got = Buffer.concat([got, chunk]);
                if (got.length >= want) resolve();
              });
              socket.resume();
            });
          }
          expect(hexOf(got)).toBe(connection.received);
        };
        // A connection that sends nothing is decided only by what comes after it.
        if (sends.length === 0) pending.push(seen);
        else await seen();
      }
      for (const seen of pending) await seen();
      expect(failures).toEqual([]);
    } finally {
      listener.close();
      for (const client of clients) client.destroy();
    }
  });
});
