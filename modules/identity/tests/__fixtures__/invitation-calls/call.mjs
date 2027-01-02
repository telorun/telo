// The suite's door to a store: the reader every owner of a flow uses, one call an invocation, for the realm it names.
import { resolveInvitationStore, StoredInvitations } from "@telorun/identity";

const calls = {
  save: async (invitations, { request }) => ({ invitation: await invitations.save(request) }),
  find: async (invitations, { key, at }) => ({ invitation: await invitations.find(key, at) }),
  list: async (invitations, { listing }) => invitations.list(listing),
  delete: async (invitations, { id }) => ({ deleted: await invitations.delete(id) }),
};

export const Call = {
  create: async (resource, ctx) => {
    const describe = `${resource.kind} "${resource.metadata.name}"`;
    const store = resolveInvitationStore(ctx, resource.store, () => `${describe}: 'store'`);
    return {
      invoke: (inputs) => calls[inputs.call](new StoredInvitations(store, inputs.realm, describe), inputs),
      snapshot: () => ({}),
    };
  },
};
