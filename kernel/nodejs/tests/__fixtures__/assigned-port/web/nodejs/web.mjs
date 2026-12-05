// A tcp server answering every request with `{"port":<its port>}`. It serves the
// socket held for its port, else binds `listen` itself, and logs whose socket it serves.
import * as net from "node:net";

const answer = (port) => {
  const body = JSON.stringify({ port });
  return Buffer.from(
    `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
};

export const web = {
  async create(resource, ctx) {
    const port = Number(resource.listen.port);
    return {
      run() {
        return ctx
          .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("web") }))
          .effect("socket", async () => {
            const serve = async (connection) => {
              let head = "";
              for await (const chunk of connection.inbound) {
                head += Buffer.from(chunk).toString("latin1");
                if (head.includes("\r\n\r\n")) {
                  await connection.write(answer(port));
                  break;
                }
              }
              await connection.close();
            };
            const claim = await ctx.claimListener(port, (connection) =>
              serve(connection).catch((error) => ctx.log.warn("web connection failed", { "error.message": error.message })),
            );
            if (claim) {
              ctx.log.info("web serving", { "server.socket.supplied_by": claim.suppliedBy }, { eventName: "acme.web.started" });
              return { result: undefined, inverse: () => claim.release() };
            }
            const server = net.createServer((socket) => {
              socket.on("error", () => socket.destroy());
              socket.once("data", () => socket.end(answer(port)));
            });
            await new Promise((resolve, reject) => {
              server.once("error", reject);
              server.listen({ host: resource.listen.address, port }, resolve);
            });
            ctx.log.info("web serving", { "server.socket.supplied_by": "none" }, { eventName: "acme.web.started" });
            return {
              result: undefined,
              inverse: () => new Promise((resolve) => server.close(() => resolve())),
            };
          });
      },
    };
  },
};
