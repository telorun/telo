// A page reads its view's contract off its declaration of record, then emits the
// title it runs with.

class Held {
  snapshot() {
    return {};
  }
}

class View {
  async invoke() {
    return {};
  }
}

class Page {
  constructor(resource, ctx) {
    this.resource = resource;
    this.ctx = ctx;
  }
  async init() {
    this.ctx.resolveContract("/view");
  }
  async run() {
    await this.ctx.emit("Served", { title: this.resource.title });
  }
}

const schema = { type: "object", additionalProperties: true };

export const held = { schema, create: async () => new Held() };
export const view = { schema, create: async () => new View() };
export const page = { schema, create: async (resource, ctx) => new Page(resource, ctx) };
