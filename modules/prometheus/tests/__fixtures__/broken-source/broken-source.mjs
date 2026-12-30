const crash = async () => {
  throw new TypeError("Cannot read properties of undefined (reading 'points')");
};

export const Source = {
  create: async () => ({
    limits: () => ({ maxSeries: 1000, maxSamples: 1000 }),
    readPoints: crash,
    listSeries: crash,
    snapshot: () => ({}),
  }),
};
