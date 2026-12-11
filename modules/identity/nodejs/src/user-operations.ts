import { InvokeError, integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { normalizeIdentifier } from "@telorun/auth";
import { mintSubject } from "./subject.js";
import { readCreated, readDeleted, readFound, readPage, readPasswordSet, readUpdated } from "./store-answers.js";
import {
  BoundUserOperation,
  ERR_IDENTITY_CURSOR_INVALID,
  userRecord,
  type OperationResource,
} from "./user-operation.js";

abstract class UserOperation implements ResourceInstance {
  constructor(protected readonly bound: BoundUserOperation) {}
  snapshot(): Record<string, unknown> {
    return {};
  }
}

interface CreateInputs {
  identifier: string;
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
      await this.bound.call(() => store.createUser({ subject, identifier, passwordHash, claims: { ...inputs.claims } }, invokeCtx)),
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
            ...(identifier === undefined ? {} : { identifier }),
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
const CURSOR_VERSION = 1;

// The public cursor: an envelope this module owns around the tail a store
// returned (the last identifier). A cursor is a position, never a credential;
// a store re-checks its tail on every call.
function encodeCursor(tail: string): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, t: tail }), "utf8").toString("base64url");
}

function cursorTail(cursor: string): string | undefined {
  let envelope: unknown;
  try {
    envelope = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof envelope !== "object" || envelope === null) return undefined;
  const { v, t } = envelope as Record<string, unknown>;
  return v === CURSOR_VERSION && typeof t === "string" ? t : undefined;
}

class ListUsers extends UserOperation {
  async invoke(inputs: { limit?: number | bigint | null; cursor?: string | null }, invokeCtx?: InvokeContext) {
    const { store } = this.bound;
    let after: string | undefined;
    if (inputs.cursor != null) {
      after = cursorTail(inputs.cursor);
      if (after === undefined) throw this.cursorInvalid();
    }
    const limit = inputs.limit == null ? DEFAULT_LIMIT : (integerInput(inputs.limit) ?? DEFAULT_LIMIT);
    const page = readPage(
      this.bound.describe,
      await this.bound.call(() => store.listUsers({ limit, ...(after === undefined ? {} : { after }) }, invokeCtx)),
    );
    if (page.outcome === "cursorInvalid") throw this.cursorInvalid();
    return { users: page.users.map(userRecord), next: page.next === undefined ? null : encodeCursor(page.next) };
  }

  private cursorInvalid(): InvokeError {
    return new InvokeError(
      ERR_IDENTITY_CURSOR_INVALID,
      `${this.bound.describe}: the cursor was not returned by a listing of this store's users, or the store can no longer read it. Start again without a cursor.`,
    );
  }
}

function factory(kind: string, build: (bound: BoundUserOperation) => UserOperation) {
  return async (resource: OperationResource, ctx: ResourceContext): Promise<UserOperation> =>
    build(new BoundUserOperation(kind, resource, ctx));
}

export const createCreateUser = factory("Identity.CreateUser", (bound) => new CreateUser(bound));
export const createGetUser = factory("Identity.GetUser", (bound) => new GetUser(bound));
export const createListUsers = factory("Identity.ListUsers", (bound) => new ListUsers(bound));
export const createUpdateUser = factory("Identity.UpdateUser", (bound) => new UpdateUser(bound));
export const createSetPassword = factory("Identity.SetPassword", (bound) => new SetPassword(bound));
export const createDeleteUser = factory("Identity.DeleteUser", (bound) => new DeleteUser(bound));
