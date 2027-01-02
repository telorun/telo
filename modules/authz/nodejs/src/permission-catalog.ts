import type { TextRecord } from "@telorun/sdk";

/** A declared permission with its description, as written. */
export interface DeclaredPermission {
  readonly name: string;
  readonly description: TextRecord | null;
}

/** The closed permission vocabulary an `Authz.Permissions` publishes; recognised by shape. */
export interface PermissionCatalog {
  permissionNames(): readonly string[];
  /** In declared order; a catalog answering only names has no descriptions to give. */
  declaredPermissions?(): readonly DeclaredPermission[];
}

export function isPermissionCatalog(value: unknown): value is PermissionCatalog {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).permissionNames === "function"
  );
}
