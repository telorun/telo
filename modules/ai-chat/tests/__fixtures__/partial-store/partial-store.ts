/** Every method of the store contract but `transfer`; none is ever called. */
const METHODS = [
  "create",
  "read",
  "list",
  "update",
  "delete",
  "entries",
  "append",
  "recordApproval",
  "appendSubagentEntry",
  "subagentEntries",
  "createTask",
  "settleTask",
  "readTask",
  "pendingTasks",
  "admit",
  "registerAttachment",
  "readAttachment",
  "expireAttachments",
  "forgetAttachments",
];

export const store = {
  schema: { type: "object", additionalProperties: true },
  async create() {
    const uncalled = async () => {
      throw new Error("the partial store was called");
    };
    const instance: Record<string, unknown> = {
      provide: async () => instance,
      snapshot: () => ({}),
    };
    for (const method of METHODS) instance[method] = uncalled;
    return instance;
  },
};
