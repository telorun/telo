// Controllers for the declaration-crossing fixture. A probe hands the test's
// hook its label and its own instance, from which the test crosses references.
// Instances are class instances, so a reading handing one on keeps it the same.

class Store {
  async init() {}
  async provide() {
    return {};
  }
  snapshot() {
    return {};
  }
}

class Probe {
  constructor(label, ctx) {
    this.label = label;
    this.ctx = ctx;
  }
  async init() {}
  async invoke() {
    globalThis.__declarationCrossingProbe?.(this.label, this, this.ctx);
    return null;
  }
  snapshot() {
    return {};
  }
}

export const store = {
  schema: { type: "object", additionalProperties: true },
  async create() {
    return new Store();
  },
};

export const probe = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return new Probe(resource.label, ctx);
  },
};
