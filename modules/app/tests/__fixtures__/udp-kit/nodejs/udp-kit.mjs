import { createSocket } from "node:dgram";

// Answers each datagram with `<who holds the socket>:<datagram>`.
export const echo = {
  async create(resource, ctx) {
    const port = Number(resource.listen.port);
    return {
      run() {
        return ctx
          .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("echo") }))
          .effect("held socket", async () => {
            let receive = () => {};
            const claim = await ctx.claimDatagramListener(port, (datagram) => receive(datagram));
            if (!claim) throw new Error(`no socket is held for udp port ${port}`);
            receive = ({ data, peer }) =>
              claim
                .send(Buffer.concat([Buffer.from(`${claim.suppliedBy}:`), data]), peer)
                .catch((error) => ctx.log.error("echo failed", { "error.message": error.message }));
            return { result: undefined, inverse: () => claim.release() };
          });
      },
    };
  },
};

// Sends one datagram to `port` on 127.0.0.1 and returns the first answer.
export const exchange = {
  async create() {
    return {
      async invoke(inputs) {
        const client = createSocket("udp4");
        try {
          const answer = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("no answer within 5s")), 5000);
            client.once("error", (error) => (clearTimeout(timer), reject(error)));
            client.once("message", (data) => (clearTimeout(timer), resolve(String(data))));
            client.send(inputs.text, Number(inputs.port), "127.0.0.1", (error) => error && reject(error));
          });
          return { answer };
        } finally {
          client.close();
        }
      },
    };
  },
};
