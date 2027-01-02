import {
  InvokeError,
  resolveInvocableDispatcher,
  type InvokeContext,
  type KindRef,
  type ResourceContext,
} from "@telorun/sdk";
import { storeFailure } from "./store-answers.js";
import { resolveUserStore, type StoredUser, type UserStore } from "./user-contract.js";

export const ERR_IDENTITY_IDENTIFIER_EXISTS = "ERR_IDENTITY_IDENTIFIER_EXISTS";
export const ERR_IDENTITY_USER_NOT_FOUND = "ERR_IDENTITY_USER_NOT_FOUND";
export const ERR_IDENTITY_CURSOR_INVALID = "ERR_IDENTITY_CURSOR_INVALID";

export interface OperationResource {
  kind?: string;
  metadata: { name: string; module?: string };
  store?: UserStore | KindRef<UserStore>;
  hasher?: unknown;
}

export type Hasher = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/** One operation resource: its label for messages, the store its `store` slot
 *  names (resolved per call, so creation orders against nothing) and, where it
 *  writes a hash, its hasher. */
export class BoundUserOperation {
  readonly describe: string;

  constructor(
    kind: string,
    readonly resource: OperationResource,
    readonly ctx: ResourceContext,
  ) {
    this.describe = `${kind} "${resource.metadata.name}"`;
  }

  get store(): UserStore {
    return resolveUserStore(this.ctx, this.resource.store, () => `${this.describe}: 'store'`);
  }

  /** One store call: a failure is raised as the store's unavailability, a cancellation as it is. */
  async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      throw storeFailure(this.describe, err);
    }
  }

  /** The hash of `password`, made by the operation's hasher. */
  async hashed(password: string, invokeCtx?: InvokeContext): Promise<string> {
    const hash = resolveInvocableDispatcher(this.resource.hasher, this.ctx, () => `${this.describe}: 'hasher'`) as Hasher;
    const answer = (await hash({ op: "hash", password }, invokeCtx)) as { hash: string };
    return answer.hash;
  }

  notFound(subject: string): InvokeError {
    return new InvokeError(ERR_IDENTITY_USER_NOT_FOUND, `${this.describe}: the store holds no user with the subject "${subject}".`);
  }

  exists(identifier: string): InvokeError {
    return new InvokeError(
      ERR_IDENTITY_IDENTIFIER_EXISTS,
      `${this.describe}: the store already holds the identifier "${identifier}".`,
    );
  }
}

/** A user as an operation reports it: never the hash. */
export function userRecord(user: StoredUser) {
  return {
    subject: user.subject,
    identifier: user.identifier,
    name: user.name,
    emailVerifiedAt: user.emailVerifiedAt,
    claims: { ...user.claims },
    disabledAt: user.disabledAt,
    hasPassword: user.passwordHash !== null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
