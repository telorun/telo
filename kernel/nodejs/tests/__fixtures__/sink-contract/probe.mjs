// A sink kind's instance that writes and is nothing else of the sink contract.
export const HollowSink = {
  async create() {
    return { write() {} };
  },
};
