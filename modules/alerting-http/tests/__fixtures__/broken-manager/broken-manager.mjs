const crash = async () => {
  throw new TypeError("Cannot read properties of undefined (reading 'silences')");
};

export const Manager = {
  create: async () => ({
    postAlerts: crash,
    listAlerts: crash,
    listAlertGroups: crash,
    createSilence: crash,
    expireSilence: crash,
    listSilences: crash,
    acknowledge: crash,
    unacknowledge: crash,
    snapshot: () => ({}),
  }),
};
