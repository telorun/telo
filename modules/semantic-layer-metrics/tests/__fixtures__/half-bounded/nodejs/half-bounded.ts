export const Source = {
  async create() {
    const nothing = async () => ({ series: [] });
    return {
      limits: () => ({ maxSeries: 1, maxSamples: 1 }),
      readPoints: nothing,
      listSeries: nothing,
      readPointsWithin: nothing,
      snapshot: () => ({}),
    };
  },
};
