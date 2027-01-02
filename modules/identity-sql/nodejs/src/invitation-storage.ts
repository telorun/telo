import { getRefIdentity, type ResourceContext } from "@telorun/sdk";
import { rendersLockSkipping, type SqlInstantArithmeticSchema, type SqlLockSchema } from "@telorun/sql";
import { resolveWiring, TableStorage, type ResolvedWiring, type TableStoreManifest } from "./table-storage.js";

/** The invitation table's layout, every column internal. */
export const INVITATION_COLUMNS = [
  "id",
  "public_id",
  "realm",
  "email",
  "folded_email",
  "name",
  "folded_name",
  "token_digest",
  "invited_by_issuer",
  "invited_by_subject",
  "created_at",
  "sent_at",
  "expires_at",
  "kept_until",
] as const;

export type InvitationColumn = (typeof INVITATION_COLUMNS)[number];

type InvitationSchema = SqlInstantArithmeticSchema & SqlLockSchema;

/** Where the invitations live, resolved and checked at creation. */
export class InvitationStorage extends TableStorage<InvitationColumn> {
  readonly schema: InvitationSchema;

  private constructor(wiring: ResolvedWiring, schema: InvitationSchema) {
    super(wiring, INVITATION_COLUMNS, "invitations", "invitation table");
    this.schema = schema;
  }

  static resolve(resource: TableStoreManifest, ctx: ResourceContext): InvitationStorage {
    const wiring = resolveWiring(resource, ctx);
    const { describe, schema } = wiring;
    if (!rendersLockSkipping(schema)) {
      const identity = getRefIdentity(schema);
      throw new Error(
        `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind ` +
          `'${identity?.kind ?? "(unknown)"}', whose engine module predates the lock-skipping sweep an ` +
          `invitation store runs. Upgrade the module that declares that kind.`,
      );
    }
    return new InvitationStorage(wiring, schema);
  }
}
