import {
  isAssignmentStore,
  type Actor,
  type AdministeredPolicy,
  type AssignmentFilter,
  type AssignmentStore,
  type StoredAssignment,
} from "@telorun/authz";
import { InvokeError, isCancellationError, isSuspension, type InvokeContext } from "@telorun/sdk";

const PAGE = 100;

/** The stored assignments of a policy: every assignment lookup that can also be written. */
export class StoredAssignments {
  private readonly stores: readonly AssignmentStore[];

  constructor(
    policy: AdministeredPolicy,
    private readonly describe: string,
  ) {
    this.stores = policy.assignmentLookups().filter(isAssignmentStore);
  }

  /** Whether any store holds an assignment of `role`, to anybody of any issuer. */
  async holds(role: string, invokeCtx?: InvokeContext): Promise<boolean> {
    for (const store of this.stores) {
      const page = await this.page(store, { role }, 1, undefined, invokeCtx);
      if (page.assignments.length > 0) return true;
    }
    return false;
  }

  /** Writes an assignment to the first store; false when it held it already. */
  async grant(subject: string, role: string, by: Actor, invokeCtx?: InvokeContext): Promise<boolean> {
    const answer = await this.call(() => this.stores[0].assign({ issuer: null, subject, role, by }, invokeCtx));
    if (answer?.outcome === "assigned") return true;
    if (answer?.outcome === "held") return false;
    throw this.inconsistent(answer, "an assign");
  }

  /** Takes every assignment of one of the application's own users out of every store. */
  async removeAll(subject: string, invokeCtx?: InvokeContext): Promise<void> {
    for (const store of this.stores) {
      // Read to the end before anything is removed, so no removal moves a page.
      const roles: string[] = [];
      let after: string | undefined;
      do {
        const page = await this.page(store, { issuer: null, subject }, PAGE, after, invokeCtx);
        roles.push(...page.assignments.map((assignment) => assignment.role));
        after = page.next;
      } while (after !== undefined);
      for (const role of roles) {
        const answer = await this.call(() => store.unassign({ issuer: null, subject, role }, invokeCtx));
        if (answer?.outcome !== "unassigned" && answer?.outcome !== "absent") throw this.inconsistent(answer, "an unassign");
      }
    }
  }

  private async page(
    store: AssignmentStore,
    filter: AssignmentFilter,
    limit: number,
    after: string | undefined,
    invokeCtx?: InvokeContext,
  ): Promise<{ assignments: readonly StoredAssignment[]; next?: string }> {
    const answer = await this.call(() =>
      store.listAssignments({ filter, limit, ...(after === undefined ? {} : { after }) }, invokeCtx),
    );
    if (
      answer?.outcome !== "page" ||
      !Array.isArray(answer.assignments) ||
      !answer.assignments.every((assignment) => typeof assignment?.role === "string") ||
      (answer.next !== undefined && (typeof answer.next !== "string" || answer.next === after))
    ) {
      throw this.inconsistent(answer, "a listing");
    }
    return answer;
  }

  /** A failure of the storage is raised under the code `authz` raises it by. */
  private async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (isCancellationError(err) || isSuspension(err)) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      throw new InvokeError("ERR_AUTHZ_STORE_UNAVAILABLE", `${this.describe}: an assignment store failed — ${reason}`, undefined, {
        cause: err,
      });
    }
  }

  private inconsistent(answer: unknown, of: string): InvokeError {
    return new InvokeError(
      "ERR_AUTHZ_STORE_INCONSISTENT",
      `${this.describe}: an assignment store answered ${JSON.stringify(answer)} for ${of}, which its contract rules out.`,
    );
  }
}
