import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LINK_TOKEN_BYTES } from "./runtime-link-address.js";

/** The longest socket path `sockaddr_un` holds on every POSIX host. */
const MAX_SOCKET_PATH_BYTES = 103;
/** How many fresh names a parent tries when each is taken. */
const NAME_ATTEMPTS = 8;

/** A parent's listener for one child's runtime link (`kernel/specs/runtime-seam.md` §2). */
export interface LinkListener {
  /** `TELO_CHILD_LINK_ADDRESS`. */
  readonly address: string;
  /** `TELO_CHILD_LINK_TOKEN`. */
  readonly token: string;
  /** Closes the listener and every connection it has not handed over. */
  close(): void;
  ref(): void;
  unref(): void;
}

export interface LinkListenerHandlers {
  /** The first connection that presented the token, handed over paused, with what followed the
   *  token in its first read; every other connection is closed by then, and the listener too
   *  except on Windows, where it refuses each later one until this connection closes. */
  verified(socket: Socket, rest: Buffer): void;
  /** The first connection refused; called at most once. */
  refused(reason: string): void;
  /** The listener failed — it is closed — or its socket's directory could not be removed. */
  failed(error: Error): void;
}

interface LinkAddress {
  address: string;
  path: string;
  /** The private directory holding a socket file, removed with it. */
  dir?: string;
}

async function freshAddress(): Promise<LinkAddress> {
  const name = `telo-${randomBytes(16).toString("hex")}`;
  if (process.platform === "win32") return { address: `npipe:\\\\.\\pipe\\${name}`, path: `\\\\.\\pipe\\${name}` };
  if (process.platform === "linux") return { address: `unix-abstract:${name}`, path: `\0${name}` };
  let dir = await mkdtemp(join(tmpdir(), "telo-"));
  if (Buffer.byteLength(join(dir, "link")) > MAX_SOCKET_PATH_BYTES) {
    await rm(dir, { recursive: true, force: true });
    dir = await mkdtemp("/tmp/telo-");
  }
  const path = join(dir, "link");
  return { address: `unix:${path}`, path, dir };
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/**
 * Opens a child's link listener at a fresh address of the host's kind, before the
 * child is spawned. Each connection is read for at most the token's 32 bytes and
 * nothing is written to it before they verify; one that ends sooner or presents
 * another token is closed. The first verified connection closes the listener — on
 * Windows once that connection has closed, every connection before then refused.
 */
export async function openLinkListener(handlers: LinkListenerHandlers): Promise<LinkListener> {
  const token = randomBytes(LINK_TOKEN_BYTES);
  const pending = new Set<Socket>();
  let verified = false;
  let reported = false;
  let server!: Server;
  let at!: LinkAddress;

  const refuse = (socket: Socket, reason: string) => {
    pending.delete(socket);
    socket.destroy();
    if (reported) return;
    reported = true;
    handlers.refused(reason);
  };

  const accept = (socket: Socket) => {
    if (verified) return refuse(socket, "the link was already opened");
    pending.add(socket);
    let preface: Buffer = Buffer.alloc(0);
    const detach = () => {
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", onError);
    };
    function onData(chunk: Buffer) {
      preface = preface.length === 0 ? chunk : Buffer.concat([preface, chunk]);
      if (preface.length < LINK_TOKEN_BYTES) return;
      socket.pause();
      detach();
      if (verified || !timingSafeEqual(preface.subarray(0, LINK_TOKEN_BYTES), token)) {
        return refuse(socket, verified ? "the link was already opened" : "it presented another token");
      }
      verified = true;
      pending.delete(socket);
      if (process.platform === "win32") {
        // A pipe name lives while any instance of it does, the verified one included, so a
        // later connect would wait for a free instance rather than fail: the listener stays,
        // closing every later connection unwritten, until the link's own connection closes.
        for (const other of pending) other.destroy();
        pending.clear();
        socket.once("close", close);
      } else close();
      handlers.verified(socket, preface.subarray(LINK_TOKEN_BYTES));
    }
    function onEnd() {
      detach();
      refuse(socket, "it ended before presenting the token");
    }
    function onError(error: Error) {
      detach();
      refuse(socket, `it failed before presenting the token: ${error.message}`);
    }
    socket.on("data", onData);
    socket.once("end", onEnd);
    socket.once("error", onError);
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const socket of pending) socket.destroy();
    pending.clear();
    const dir = at.dir;
    server.close(() => {
      if (dir) rm(dir, { recursive: true, force: true }).catch((error: Error) => handlers.failed(error));
    });
  };

  for (let attempt = 1; ; attempt++) {
    at = await freshAddress();
    server = createServer(accept);
    try {
      await listen(server, at.path);
      break;
    } catch (error) {
      if (at.dir) await rm(at.dir, { recursive: true, force: true });
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || attempt === NAME_ATTEMPTS) throw error;
    }
  }
  server.on("error", (error) => {
    close();
    handlers.failed(error);
  });

  return {
    address: at.address,
    token: token.toString("hex"),
    close,
    ref: () => void server.ref(),
    unref: () => void server.unref(),
  };
}
