import type { ResourceContext } from "@telorun/sdk";
import type { SqlInstantArithmeticSchema } from "@telorun/sql";
import { resolveWiring, TableStorage, type ResolvedWiring, type TableStoreManifest } from "./table-storage.js";

export type { Row } from "./table-storage.js";

/** The user table's layout. Every column is internal: the engine table kinds declare them under `internalColumns`. */
export const COLUMNS = [
  "id",
  "subject",
  "identifier",
  "folded_identifier",
  "name",
  "folded_name",
  "email_verified_at",
  "password_hash",
  "claims",
  "disabled_at",
  "created_at",
  "updated_at",
] as const;

export type UserColumn = (typeof COLUMNS)[number];

/** The wiring the store reads from its manifest. */
export type UserStoreManifest = TableStoreManifest;

/** Where the users live, resolved and checked at creation. */
export class UserStorage extends TableStorage<UserColumn> {
  readonly schema: SqlInstantArithmeticSchema;

  private constructor(wiring: ResolvedWiring) {
    super(wiring, COLUMNS, "users", "user table");
    this.schema = wiring.schema;
  }

  static resolve(resource: UserStoreManifest, ctx: ResourceContext): UserStorage {
    return new UserStorage(resolveWiring(resource, ctx));
  }
}
