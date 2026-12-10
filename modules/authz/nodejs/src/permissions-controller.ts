import type { ResourceInstance } from "@telorun/sdk";
import type { PermissionCatalog } from "./permission-catalog.js";

interface PermissionsResource {
  permissions: Record<string, { description?: unknown }>;
}

/** Authz.Permissions — the closed permission vocabulary, published as its reading `permissions`. */
class Permissions implements ResourceInstance, PermissionCatalog {
  constructor(private readonly permissions: PermissionsResource["permissions"]) {}

  permissionNames(): readonly string[] {
    return Object.keys(this.permissions);
  }

  snapshot(): Record<string, unknown> {
    return { permissions: this.permissions };
  }
}

export async function create(resource: PermissionsResource): Promise<Permissions> {
  return new Permissions(resource.permissions);
}

export function register(): void {}
