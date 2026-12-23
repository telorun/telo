import { inspect, types } from "node:util";
import { getRefIdentity, resolveInvocableDispatcher } from "@telorun/sdk";

class Verifying {
  #signedWith = "ed25519";

  constructor(resource) {
    this.issuer = resource.issuer;
  }

  algorithm() {
    return this.#signedWith;
  }

  snapshot() {
    return { issuer: this.issuer };
  }

  async invoke({ token }) {
    return { ok: token === "good" };
  }
}

export const Verifier = {
  async create(resource) {
    return new Verifying(resource);
  },
};

/** The same operation, its instance a plain object. */
export const PlainVerifier = {
  async create(resource) {
    return { issuer: resource.issuer, invoke: async ({ token }) => ({ ok: token === "good" }) };
  },
};

/** What one slot holds. */
const heldAs = (value) => (types.isProxy(value) ? "handle" : "instance");

const ASKS = {
  direct: ({ resource }) => resource.fallback.invoke({ token: "good" }),
  resolved: ({ resource, ctx }) => {
    const { kind, name } = getRefIdentity(resource.fallback);
    return ctx.invokeResolved(kind, name, resource.fallback, { token: "bad" });
  },
  resolvedAtCreate: ({ atCreate }) => atCreate({ token: "good" }),
  heldAtCreate: ({ resource, resolvedAtCreate }) => resolvedAtCreate === resource.fallback,
  heldAs: ({ resource }) => ({ fallback: heldAs(resource.fallback), read: heldAs(resource.read) }),
  read: ({ resource }) => {
    const { verifier } = resource.checks[0];
    const { algorithm } = verifier;
    return {
      field: verifier.issuer,
      snapshot: verifier.snapshot(),
      privateField: algorithm(),
      tested: "issuer" in verifier,
      isVerifying: verifier instanceof Verifying,
    };
  },
  enumerated: ({ resource }) => ({ ...resource.checks[0].verifier }),
  written: ({ resource }) => {
    resource.fallback.issuer = "https://written.example.com";
    return resource.read.issuer;
  },
  same: ({ resource }) => ({
    slots: resource.checks[0].verifier === resource.checks[1].verifier && resource.checks[0].verifier === resource.fallback,
    keyed: new Map([[resource.fallback, "found"]]).get(resource.checks[1].verifier),
  }),
  probed: async ({ resource }) => ({
    awaited: (await resource.fallback) === resource.fallback,
    text: `${resource.fallback}`,
    writesItsJson: typeof resource.fallback.toJSON,
    inspected: typeof inspect(resource.fallback),
    isVerifying: resource.fallback instanceof Verifying,
    enteredThrough: ["invoke", "run", "provide"].filter((method) => typeof resource.fallback[method] === "function"),
  }),
  weighted: ({ resource }) => resource.weighted.map((entry) => getRefIdentity(entry)?.name ?? entry.weight),
};

export const Gate = {
  async create(resource, ctx) {
    const held = { resource, ctx };
    if (resource.fallback) {
      const isInvocable = (value) => typeof value?.invoke === "function";
      held.resolvedAtCreate = ctx.resolveRef(resource.fallback, isInvocable, () => "gate: 'fallback'");
      held.atCreate = resolveInvocableDispatcher(resource.fallback, ctx, () => "gate");
    }
    return { invoke: async ({ ask }) => ({ answer: await ASKS[ask](held) }) };
  },
};
