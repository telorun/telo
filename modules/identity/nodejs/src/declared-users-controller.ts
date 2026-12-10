import { RuntimeError, type ResourceInstance } from "@telorun/sdk";
import { normalizeIdentifier } from "@telorun/auth";
import type { LookedUpUser, UserLookup } from "./user-contract.js";

export const ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED = "ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED";

interface DeclaredUser {
  passwordHash: string;
  subject?: string;
  claims?: Record<string, unknown>;
}

interface DeclaredUsersResource {
  metadata: { name: string };
  users: Record<string, DeclaredUser>;
}

/** Identity.DeclaredUsers — users written in the manifest. Holds exactly the identifiers it declares and is never disabled. */
class DeclaredUsers implements ResourceInstance, UserLookup {
  constructor(
    private readonly users: ReadonlyMap<string, LookedUpUser>,
    private readonly declared: number,
  ) {}

  async findUser(identifier: string) {
    const user = this.users.get(identifier);
    return user === undefined ? ({ outcome: "absent" } as const) : ({ outcome: "found", user } as const);
  }

  snapshot(): Record<string, unknown> {
    return { users: this.declared };
  }
}

// ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED is the creation-time twin of IDENTITY_IDENTIFIER_NOT_NORMALIZED.
export async function create(resource: DeclaredUsersResource): Promise<DeclaredUsers> {
  const users = new Map<string, LookedUpUser>();
  for (const [identifier, user] of Object.entries(resource.users)) {
    const normal = normalizeIdentifier(identifier);
    if (normal !== identifier) {
      throw new RuntimeError(
        ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED,
        `Identity.DeclaredUsers "${resource.metadata.name}": identifier '${identifier}' is not in normal form; write '${normal}'.`,
      );
    }
    users.set(identifier, {
      subject: user.subject ?? identifier,
      passwordHash: user.passwordHash,
      disabled: false,
      claims: { ...user.claims },
    });
  }
  return new DeclaredUsers(users, users.size);
}

export function register(): void {}
