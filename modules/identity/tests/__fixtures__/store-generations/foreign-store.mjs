import { resolveInvitationStore } from "@telorun/identity";

// A store as another publisher wrote it: every method of the contract, and the
// generation given here. Each read fails, so a start that reaches one says so.
const reads = async () => {
  throw new Error("a user was read");
};

const store = (generation) => ({
  create: async () => ({
    ...generation,
    findUser: reads,
    replacePasswordHash: reads,
    createUser: reads,
    getUser: reads,
    listUsers: reads,
    updateUser: reads,
    setPasswordHash: reads,
    deleteUser: reads,
    snapshot: () => ({}),
  }),
});

export const Unversioned = store({});
export const Next = store({ abi: () => "user_store-2" });

const invitationStore = (generation) => ({
  create: async () => ({
    ...generation,
    saveInvitation: reads,
    findInvitation: reads,
    listInvitations: reads,
    deleteInvitation: reads,
    snapshot: () => ({}),
  }),
});

export const UnversionedInvitations = invitationStore({});
export const NextInvitations = invitationStore({ abi: () => "invitation_store-2" });

// Resolves its store at creation, as a kind that owns a flow over one does.
export const InvitationReader = {
  create: async (resource, ctx) => {
    resolveInvitationStore(ctx, resource.store, () => `${resource.metadata.name}: 'store'`);
    return { invoke: async () => ({}), snapshot: () => ({}) };
  },
};
