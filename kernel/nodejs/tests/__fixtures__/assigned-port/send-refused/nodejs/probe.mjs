// A udp server serving the socket held for its port. Each datagram it receives
// makes it send two datagrams the socket refuses for each of two reasons — a
// broadcast address without broadcast enabled, and a payload over IPv4's — then
// answer the sender with `sent` once all four sends have resolved.
export const probe = {
  async create(resource, ctx) {
    const port = Number(resource.listen.port);
    return {
      run() {
        return ctx
          .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("probe") }))
          .effect("held socket", async () => {
            let receive = () => {};
            const claim = await ctx.claimDatagramListener(port, (datagram) => receive(datagram));
            if (!claim) throw new Error(`no socket is held for udp port ${port}`);
            receive = ({ peer }) =>
              Promise.all([
                claim.send(Buffer.from("x"), "255.255.255.255:9"),
                claim.send(Buffer.from("x"), "255.255.255.255:9"),
                claim.send(new Uint8Array(65520), peer),
                claim.send(new Uint8Array(65520), peer),
              ])
                .then(() => claim.send(Buffer.from("sent"), peer))
                .catch((error) => ctx.log.error("probe failed", { "error.message": error.message }));
            return { result: undefined, inverse: () => claim.release() };
          });
      },
    };
  },
};
