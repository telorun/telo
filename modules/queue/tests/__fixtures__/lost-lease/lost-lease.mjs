import { celTimestampFromMillis } from "@telorun/sdk";

const settled = async () => ({ status: "settled" });

export const Queue = {
  create: async () => {
    const waiting = [
      {
        id: "m1",
        claim: "c1",
        body: "{}",
        generation: 1,
        attempt: 1,
        enqueuedAt: celTimestampFromMillis(0),
        lapsed: false,
      },
    ];
    return {
      abi: () => "queue_store-1",
      settings: () => ({ messageType: { type: "object" }, maxMessageBytes: 1024 }),
      enqueue: async () => [],
      claim: async ({ limit }) => ({ messages: waiting.splice(0, limit) }),
      renew: async () => ({ status: "lost" }),
      complete: settled,
      release: settled,
      kill: settled,
      stats: async () => ({ pending: 0, scheduled: 0, running: 0, dead: 0, oldestPendingAge: null, exact: true }),
      hasWork: async () => false,
      snapshot: () => ({}),
    };
  },
};
