/** The closed permission vocabulary an `Authz.Permissions` publishes; recognised by shape. */
export interface PermissionCatalog {
  permissionNames(): readonly string[];
}

export function isPermissionCatalog(value: unknown): value is PermissionCatalog {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).permissionNames === "function"
  );
}
