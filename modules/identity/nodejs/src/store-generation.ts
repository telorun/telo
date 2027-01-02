import { getRefIdentity, InvokeError, type ResourceContext } from "@telorun/sdk";

export const ERR_IDENTITY_STORE_ABI_UNSUPPORTED = "ERR_IDENTITY_STORE_ABI_UNSUPPORTED";

/** One store contract as a slot reads it: its methods, its generation and its names. */
export interface StoreContract {
  readonly methods: readonly string[];
  readonly abi: string;
  /** The abstract kind of the slot. */
  readonly kind: string;
  /** What a message calls the store. */
  readonly noun: string;
}

export function hasMethods(value: unknown, names: readonly string[]): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    names.every((name) => typeof (value as Record<string, unknown>)[name] === "function")
  );
}

/** The generation a method-complete store answers, or null when it has no
 *  `abi()` or answers no text. */
export function answeredAbi(value: object): string | null {
  const abi = (value as { abi?: unknown }).abi;
  if (typeof abi !== "function") return null;
  const answer: unknown = abi.call(value);
  return typeof answer === "string" ? answer : null;
}

/**
 * The store at a reference slot. A value lacking a method is the reference's
 * refusal; a method-complete store answering another contract generation, or
 * none, is `ERR_IDENTITY_STORE_ABI_UNSUPPORTED`.
 */
export function resolveContractStore<T>(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
  contract: StoreContract,
): T {
  const store = ctx.resolveRef(
    value,
    (candidate: unknown): candidate is object => hasMethods(candidate, contract.methods),
    describe,
    contract.kind,
  );
  const abi = answeredAbi(store);
  if (abi === contract.abi) return store as T;
  const identity = getRefIdentity(store);
  throw new InvokeError(
    ERR_IDENTITY_STORE_ABI_UNSUPPORTED,
    `the ${contract.noun} ${identity ? `'${identity.name}'` : "referenced"} answers ` +
      `${abi === null ? "no contract generation" : `the contract generation '${abi}'`}; ` +
      `this version of identity needs '${contract.abi}'. Update the module providing ` +
      `${identity?.kind ?? "it"}.`,
    { abi, supported: [contract.abi] },
  );
}
