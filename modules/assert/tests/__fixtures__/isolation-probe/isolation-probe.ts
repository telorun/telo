const MARK = Symbol.for("telo.test.isolation-probe");
const slot = globalThis as unknown as Record<symbol, boolean | undefined>;

export const Mark = {
  async create() {
    return {
      async invoke() {
        slot[MARK] = true;
        return {};
      },
    };
  },
};

export const Read = {
  async create() {
    return {
      async invoke() {
        return { marked: slot[MARK] === true };
      },
    };
  },
};
