// The connection of the declaration-crossing fixture: publishes nothing. A
// class instance, so a reading handing it on keeps it the same instance.
class Connection {
  async init() {}
  async provide() {
    return {};
  }
  snapshot() {
    return {};
  }
}

export const connection = {
  schema: { type: "object", additionalProperties: true },
  async create() {
    return new Connection();
  },
};
