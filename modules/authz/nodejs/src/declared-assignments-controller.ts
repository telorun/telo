import type { ResourceInstance } from "@telorun/sdk";
import type { AssignmentLookup, Subject } from "./lookup-contract.js";

interface DeclaredAssignmentsResource {
  issuer?: string;
  subjects: Record<string, string[]>;
}

/** Authz.DeclaredAssignments — assignments written in the manifest, for one issuer (null when omitted). */
class DeclaredAssignments implements ResourceInstance, AssignmentLookup {
  constructor(
    private readonly issuer: string | null,
    private readonly subjects: ReadonlyMap<string, readonly string[]>,
    private readonly declared: DeclaredAssignmentsResource,
  ) {}

  async rolesOf(subject: Subject): Promise<{ outcome: "answered"; roles: readonly string[] }> {
    const roles = subject.issuer === this.issuer ? this.subjects.get(subject.subject) : undefined;
    return { outcome: "answered", roles: roles ?? [] };
  }

  snapshot(): Record<string, unknown> {
    return {
      ...(this.declared.issuer === undefined ? {} : { issuer: this.declared.issuer }),
      subjects: this.declared.subjects,
    };
  }
}

export async function create(resource: DeclaredAssignmentsResource): Promise<DeclaredAssignments> {
  return new DeclaredAssignments(
    resource.issuer ?? null,
    new Map(Object.entries(resource.subjects).map(([subject, roles]) => [subject, [...roles]])),
    resource,
  );
}

export function register(): void {}
