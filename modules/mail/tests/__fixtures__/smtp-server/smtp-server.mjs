import { resolveInvocableDispatcher } from "@telorun/sdk";
import net from "node:net";

const END = "\r\n.\r\n";

/** One session: commands line by line, then a body up to its end marker. */
function serve(socket, server) {
  let buffered = "";
  let body = false;
  let begun = false;
  let accepted = 0;
  server.connections++;
  server.sockets.add(socket);
  socket.on("close", () => server.sockets.delete(socket));
  // A peer resetting its half is how several of these sessions end.
  socket.on("error", () => {});

  const answer = (at, usual) => {
    const failure = server.failures[0]?.at === at ? server.failures.shift() : undefined;
    if (!failure) {
      if (usual) socket.write(`${usual}\r\n`);
      return true;
    }
    if (failure.reply === undefined) socket.destroy();
    else if (failure.delay) setTimeout(() => socket.writable && socket.write(`${failure.reply}\r\n`), Number(failure.delay));
    else socket.write(`${failure.reply}\r\n`);
    return false;
  };

  const command = (line) => {
    const verb = line.slice(0, 4).toUpperCase();
    if (verb === "EHLO") {
      const extensions = [...(server.pipelining ? ["PIPELINING"] : []), ...(server.signIn ? ["AUTH PLAIN"] : [])];
      const lines = ["localhost", ...extensions];
      socket.write(lines.map((each, i) => `250${i === lines.length - 1 ? " " : "-"}${each}\r\n`).join(""));
    } else if (verb === "AUTH") answer("sign-in", "235 signed in");
    else if (verb === "MAIL") {
      accepted = 0;
      answer("sender", "250 ok");
    } else if (verb === "RCPT") {
      if (answer("recipient", "250 ok")) accepted++;
    } else if (verb === "DATA") {
      if (accepted === 0) socket.write("554 no valid recipients\r\n");
      else if (answer("data", "354 go ahead")) {
        body = true;
        begun = false;
      }
    } else if (verb === "QUIT") socket.end("221 bye\r\n");
    else socket.write("250 ok\r\n");
  };

  if (!answer("greeting", "220 localhost ESMTP") && socket.destroyed) return;
  socket.on("data", (chunk) => {
    buffered += chunk.toString("latin1");
    while (!socket.destroyed) {
      if (body) {
        if (buffered === "") return;
        if (!begun) {
          begun = true;
          if (!answer("message")) return;
        }
        const end = buffered.indexOf(END);
        if (end < 0) {
          buffered = buffered.slice(-END.length);
          return;
        }
        buffered = buffered.slice(end + END.length);
        body = false;
        server.messages++;
        const reply = server.failures[0]?.at === "end" ? server.failures[0].reply : "250 taken";
        if (reply?.startsWith("2")) server.taken++;
        answer("end", "250 taken");
      } else {
        const end = buffered.indexOf("\r\n");
        if (end < 0) return;
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        command(line);
      }
    }
  });
}

class SmtpServer {
  failures = [];
  connections = 0;
  messages = 0;
  taken = 0;
  sockets = new Set();

  constructor(resource, ctx) {
    this.resource = resource;
    this.ctx = ctx;
    this.pipelining = resource.pipelining;
    this.signIn = resource.signIn;
  }

  init() {
    return this.ctx.effect("smtp listener", async () => {
      await this.open(0);
      const { port } = this.listener.address();
      this.port = port;
      if (this.resource.closed) await this.close();
      await this.ctx.setStatus({ port });
      return { result: undefined, inverse: () => this.close() };
    });
  }

  open(port = this.port) {
    this.listener = net.createServer((socket) => serve(socket, this));
    return new Promise((resolve, reject) => {
      this.listener.once("error", reject);
      this.listener.listen(port, "127.0.0.1", resolve);
    });
  }

  async close() {
    const listener = this.listener;
    this.listener = undefined;
    if (!listener) return;
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => listener.close(resolve));
  }

  provide() {
    return {};
  }
}

const isServer = (value) => value instanceof SmtpServer;
const serverOf = (resource, ctx) => ctx.resolveRef(resource.server, isServer, () => "'server'", "SmtpServer.Server");

export const Server = {
  create: async (resource, ctx) => new SmtpServer(resource, ctx),
};

export const Script = {
  create: async (resource, ctx) => ({
    async invoke({ failures }) {
      Object.assign(serverOf(resource, ctx), { failures: [...failures], connections: 0, messages: 0, taken: 0 });
      return null;
    },
  }),
};

export const Received = {
  create: async (resource, ctx) => ({
    async invoke() {
      const { connections, messages, taken } = serverOf(resource, ctx);
      return { connections, messages, taken };
    },
  }),
};

export const LateServer = {
  create: async (resource, ctx) => {
    let failed = 0;
    return {
      async invoke(message, invokeCtx) {
        if (failed === 2) await serverOf(resource, ctx).open();
        try {
          return await resolveInvocableDispatcher(resource.transport, ctx, () => "LateServer")(message, invokeCtx);
        } catch (error) {
          failed++;
          throw error;
        }
      },
    };
  },
};
