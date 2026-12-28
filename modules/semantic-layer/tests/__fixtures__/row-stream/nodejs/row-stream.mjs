import { Stream } from "@telorun/sdk";

export const Endless = {
  create: async ({ rows = Infinity }) => {
    const instance = {
      released: null,
      async invoke({ prefix }) {
        return {
          rows: new Stream(
            (async function* () {
              let taken = 0;
              try {
                while (taken < Number(rows)) yield { name: `${prefix}-${taken++ % 2}` };
              } finally {
                instance.released = taken;
              }
            })(),
          ),
        };
      },
    };
    return instance;
  },
};

export const Taken = {
  create: async ({ of }, ctx) => {
    const source = ctx.resolveRef(of, (value) => "released" in value, () => "of");
    return { invoke: async () => ({ released: source.released }) };
  },
};
