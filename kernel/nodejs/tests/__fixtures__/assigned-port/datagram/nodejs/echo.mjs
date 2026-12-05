// A udp echo server serving the socket held for its port, answering each
// datagram with `<who holds the socket>:<datagram>`.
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
