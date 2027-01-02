import { resolveInvocableDispatcher } from "@telorun/sdk";

const isStore = (value) => typeof value?.putIfAbsent === "function";

export const Store = {
  async create(resource, ctx) {
    let interrupted = false;
    const store = () => ctx.resolveRef(resource.store, isStore, () => "'store'", "KvStore.Store");
    const interrupt = resolveInvocableDispatcher(resource.interruption, ctx, () => "'interruption'");
    const renewal = resource.before === "renewal";
    const at = Number(resource.call ?? 1);
    let renewals = 0;
    return {
      get: (key) => store().get(key),
      async putIfAbsent(key, ...rest) {
        if (!renewal && !interrupted && key.includes("/s/")) {
          interrupted = true;
          await interrupt({});
        }
        return store().putIfAbsent(key, ...rest);
      },
      async compareAndSet(key, version, ...rest) {
        if (renewal && key.includes("/invitation/") && ++renewals === at) {
          // The claim is gone, as one that lapsed is, so another caller takes the turn.
          await store().compareAndDelete(key, version);
          await interrupt({});
        }
        return store().compareAndSet(key, version, ...rest);
      },
      compareAndDelete: (...args) => store().compareAndDelete(...args),
    };
  },
};

export const Hasher = {
  async create(resource, ctx) {
    let interrupted = false;
    const hash = resolveInvocableDispatcher(resource.hasher, ctx, () => "'hasher'");
    const interrupt = resolveInvocableDispatcher(resource.interruption, ctx, () => "'interruption'");
    return {
      async invoke(inputs, invokeCtx) {
        if (!interrupted && inputs.op === "hash" && inputs.password === resource.password) {
          interrupted = true;
          await interrupt({});
        }
        return hash(inputs, invokeCtx);
      },
      snapshot: () => ({}),
    };
  },
};

const USER_METHODS = ["abi", "findUser", "replacePasswordHash", "setPasswordHash", "createUser", "getUser", "listUsers", "updateUser", "deleteUser"];

export const Users = {
  async create(resource, ctx) {
    let calls = 0;
    const isUsers = (value) => typeof value?.setPasswordHash === "function";
    const users = () => ctx.resolveRef(resource.users, isUsers, () => "'users'", "Identity.UserStore");
    const interrupt = resolveInvocableDispatcher(resource.interruption, ctx, () => "'interruption'");
    const interrupted = resource.method ?? "setPasswordHash";
    const at = Number(resource.call ?? 1);
    const store = Object.fromEntries(USER_METHODS.map((method) => [method, (...args) => users()[method](...args)]));
    store[interrupted] = async (...args) => {
      // `getUser` takes the subject first, as `setPasswordHash` does.
      if (++calls === at) await interrupt({ subject: args[0] });
      return users()[interrupted](...args);
    };
    return store;
  },
};

/** Calls `interruption` before the first delete or save, or fails the first `failedDeletes` of them as a database does that names the row. */
export const Invitations = {
  async create(resource, ctx) {
    let interrupted = false;
    let failures = Number(resource.failedDeletes ?? 0);
    let lastRead = "";
    const isInvitations = (value) => typeof value?.deleteInvitation === "function";
    const kept = () => ctx.resolveRef(resource.invitations, isInvitations, () => "'invitations'", "Identity.InvitationStore");
    const interrupt = resource.interruption && resolveInvocableDispatcher(resource.interruption, ctx, () => "'interruption'");
    const interruptBefore = async (method) => {
      if (!interrupt || interrupted || method !== (resource.before ?? "delete")) return;
      interrupted = true;
      await interrupt({});
    };
    return {
      abi: () => kept().abi(),
      async saveInvitation(...args) {
        await interruptBefore("save");
        return kept().saveInvitation(...args);
      },
      listInvitations: (...args) => kept().listInvitations(...args),
      async findInvitation(...args) {
        const answer = await kept().findInvitation(...args);
        if (answer.outcome === "found") lastRead = answer.invitation.email;
        return answer;
      },
      async deleteInvitation(...args) {
        await interruptBefore("delete");
        if (failures > 0) {
          failures -= 1;
          throw new Error(`the row (email)=(${lastRead}) is locked`);
        }
        return kept().deleteInvitation(...args);
      },
    };
  },
};

export const Detached = {
  async create(resource, ctx) {
    const dispatch = resolveInvocableDispatcher(resource.operation, ctx, () => "'operation'");
    let running;
    return {
      async invoke({ op }) {
        if (op === "join") return { result: await running };
        running = dispatch({});
        // Its failure reaches whoever joins it.
        running.catch(() => {});
        return {};
      },
      snapshot: () => ({}),
    };
  },
};
