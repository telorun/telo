import {
  InvokeError,
  integerInput,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { normalizeIdentifier } from "@telorun/auth";
import { cursorTail, encodeCursor } from "./list-cursor.js";
import { foldForSearch, namePair } from "./search-fold.js";
import { mintSubject } from "./subject.js";
import { readCreated, readDeleted, readFound, readPage, readPasswordSet, readUpdated } from "./store-answers.js";
import {
  BoundUserOperation,
  ERR_IDENTITY_CURSOR_INVALID,
  userRecord,
  type OperationResource,
} from "./user-operation.js";
import type { UserSort } from "./user-contract.js";

abstract class UserOperation implements ResourceInstance {
  constructor(protected readonly bound: BoundUserOperation) {}
  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** An identifier as stored and as searched. */
function identifierPair(identifier: string): { identifier: string; foldedIdentifier: string } {
  return { identifier, foldedIdentifier: foldForSearch(identifier) };
}

interface CreateInputs {
  identifier: string;
  name?: string | null;
  emailVerifiedAt?: CelTimestamp | null;
  password?: string | null;
  claims?: Record<string, unknown> | null;
}

class CreateUser extends UserOperation {
  async invoke(inputs: CreateInputs, invokeCtx?: InvokeContext) {
    const { store } = this.bound;
    const identifier = normalizeIdentifier(inputs.identifier);
    const passwordHash =
      inputs.password === undefined || inputs.password === null ? null : await this.bound.hashed(inputs.password, invokeCtx);
    const subject = mintSubject();
    const answer = readCreated(
      this.bound.describe,
      await this.bound.call(() =>
        store.createUser(
          {
            subject,
            ...identifierPair(identifier),
            ...namePair(inputs.name),
            emailVerifiedAt: inputs.emailVerifiedAt ?? null,
            passwordHash,
            claims: { ...inputs.claims },
          },
          invokeCtx,
        ),
      ),
      { subject, identifier },
    );
    if (answer.outcome === "taken") throw this.bound.exists(identifier);
    return userRecord(answer.user);
  }
}

class GetUser extends UserOperation {
  async invoke(inputs: { subject: string }, invokeCtx?: InvokeContext) {
    const { store } = this.bound;
    const answer = readFound(this.bound.describe, await this.bound.call(() => store.getUser(inputs.subject, invokeCtx)), {
      subject: inputs.subject,
    });
    if (answer.outcome === "absent") throw this.bound.notFound(inputs.subject);
    return userRecord(answer.user);
  }
}

interface UpdateInputs {
  subject: string;
  identifier?: string | null;
  /** Absent leaves it, null clears it. */
  name?: string | null;
  /** Absent leaves it, null clears it. */
  emailVerifiedAt?: CelTimestamp | null;
  claims?: Record<string, unknown> | null;
  disabled?: boolean | null;
}

class UpdateUser extends UserOperation {
  async invoke(inputs: UpdateInputs, invokeCtx?: InvokeContext) {
    const { store } = this.bound;
    const identifier = inputs.identifier == null ? undefined : normalizeIdentifier(inputs.identifier);
    const answer = readUpdated(
      this.bound.describe,
      await this.bound.call(() =>
        store.updateUser(
          {
            subject: inputs.subject,
            ...(identifier === undefined ? {} : identifierPair(identifier)),
            ...(inputs.name === undefined ? {} : namePair(inputs.name)),
            ...(inputs.emailVerifiedAt === undefined ? {} : { emailVerifiedAt: inputs.emailVerifiedAt }),
            ...(inputs.claims == null ? {} : { claims: { ...inputs.claims } }),
            ...(inputs.disabled == null ? {} : { disabled: inputs.disabled }),
          },
          invokeCtx,
        ),
      ),
      { subject: inputs.subject, ...(identifier === undefined ? {} : { identifier }) },
    );
    if (answer.outcome === "absent") throw this.bound.notFound(inputs.subject);
    if (answer.outcome === "taken") throw this.bound.exists(identifier!);
    return userRecord(answer.user);
  }
}

class SetPassword extends UserOperation {
  async invoke(inputs: { subject: string; password: string | null }, invokeCtx?: InvokeContext) {
    const { store } = this.bound;
    const passwordHash = inputs.password === null ? null : await this.bound.hashed(inputs.password, invokeCtx);
    const answer = readPasswordSet(
      this.bound.describe,
      await this.bound.call(() => store.setPasswordHash(inputs.subject, passwordHash, invokeCtx)),
      { subject: inputs.subject },
    );
    if (answer.outcome === "absent") throw this.bound.notFound(inputs.subject);
    return userRecord(answer.user);
  }
}

class DeleteUser extends UserOperation {
  async invoke(inputs: { subject: string }, invokeCtx?: InvokeContext) {
    const { store } = this.bound;
    const answer = readDeleted(this.bound.describe, await this.bound.call(() => store.deleteUser(inputs.subject, invokeCtx)));
    return { deleted: answer.outcome === "deleted" };
  }
}

const DEFAULT_LIMIT = 100;

interface ListInputs {
  limit?: number | bigint | null;
  cursor?: string | null;
  search?: string | null;
  disabled?: boolean | null;
  sort?: { by: UserSort["by"]; direction?: UserSort["direction"] } | null;
}

class ListUsers extends UserOperation {
  async invoke(inputs: ListInputs, invokeCtx?: InvokeContext) {
    const { store } = this.bound;
    // A search of white space alone narrows nothing.
    const search = (inputs.search == null ? "" : foldForSearch(inputs.search)) || undefined;
    const disabled = inputs.disabled ?? undefined;
    const sort: UserSort = {
      by: inputs.sort?.by ?? "identifier",
      direction: inputs.sort?.direction ?? "ascending",
    };
    const listing = [search ?? null, disabled ?? null, sort.by, sort.direction];
    let after: string | undefined;
    if (inputs.cursor != null) {
      after = cursorTail(listing, inputs.cursor);
      if (after === undefined) throw this.cursorInvalid();
    }
    const limit = inputs.limit == null ? DEFAULT_LIMIT : (integerInput(inputs.limit) ?? DEFAULT_LIMIT);
    const request = {
      limit,
      sort,
      ...(after === undefined ? {} : { after }),
      ...(search === undefined ? {} : { search }),
      ...(disabled === undefined ? {} : { disabled }),
    };
    const page = readPage(this.bound.describe, await this.bound.call(() => store.listUsers(request, invokeCtx)));
    if (page.outcome === "cursorInvalid") throw this.cursorInvalid();
    return {
      users: page.users.map(userRecord),
      total: page.total,
      next: page.next === undefined ? null : encodeCursor(listing, page.next),
    };
  }

  private cursorInvalid(): InvokeError {
    return new InvokeError(
      ERR_IDENTITY_CURSOR_INVALID,
      `${this.bound.describe}: the cursor was not returned by a listing of this store's users with the same search, filter and sort, or the store can no longer read it. Start again without a cursor.`,
    );
  }
}

function factory(kind: string, build: (bound: BoundUserOperation) => UserOperation) {
  return async (resource: OperationResource, ctx: ResourceContext): Promise<UserOperation> => {
    const bound = new BoundUserOperation(kind, resource, ctx);
    // A store of another contract generation stops the start, before any user is read.
    void bound.store;
    return build(bound);
  };
}

export const createCreateUser = factory("Identity.CreateUser", (bound) => new CreateUser(bound));
export const createGetUser = factory("Identity.GetUser", (bound) => new GetUser(bound));
export const createListUsers = factory("Identity.ListUsers", (bound) => new ListUsers(bound));
export const createUpdateUser = factory("Identity.UpdateUser", (bound) => new UpdateUser(bound));
export const createSetPassword = factory("Identity.SetPassword", (bound) => new SetPassword(bound));
export const createDeleteUser = factory("Identity.DeleteUser", (bound) => new DeleteUser(bound));
