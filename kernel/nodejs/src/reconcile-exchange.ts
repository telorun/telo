/**
 * What a kernel asks a child application it started when a cycle reconciles the
 * tree (`kernel/specs/runtime-seam.md` §4), and in what order: prepare, then
 * either apply or discard. The runtime link holds both its ends to it, and the
 * child built in its parent's process is held to it the same way.
 */

export const PREPARE_RECONCILE = "Runtime.PrepareReconcile";
export const APPLY_RECONCILE = "Runtime.ApplyReconcile";
export const DISCARD_RECONCILE = "Runtime.DiscardReconcile";

export type ReconcileMessage = typeof PREPARE_RECONCILE | typeof APPLY_RECONCILE | typeof DISCARD_RECONCILE;

export function isReconcileMessage(type: string): type is ReconcileMessage {
  return type === PREPARE_RECONCILE || type === APPLY_RECONCILE || type === DISCARD_RECONCILE;
}

/** Where one run's exchange stands. */
export class ReconcileExchange {
  private at: "idle" | "preparing" | "held" | "applying" | "discarding" = "idle";
  /** A discard was asked before the prepare it drops was answered. */
  private dropping = false;

  /** Why `type` cannot be asked now; one that can is taken as asked. */
  ask(type: ReconcileMessage): string | undefined {
    if (type === PREPARE_RECONCILE) {
      if (this.at !== "idle") return `'${type}' came while a reconcile of this run is outstanding or held`;
      this.at = "preparing";
    } else if (type === APPLY_RECONCILE) {
      if (this.at !== "held") return `'${type}' came with nothing prepared`;
      this.at = "applying";
    } else if (this.at === "held") this.at = "discarding";
    else if (this.at === "preparing") this.dropping = true;
    return undefined;
  }

  /** `type` was answered: `answer` is what it answered, undefined for an error. */
  answered(type: string, answer: unknown): void {
    if (type === PREPARE_RECONCILE) {
      const holds = typeof answer === "object" && answer !== null && Object.keys(answer).length === 0;
      this.at = this.dropping ? "discarding" : holds ? "held" : "idle";
      this.dropping = false;
    } else if (type === APPLY_RECONCILE || (type === DISCARD_RECONCILE && this.at === "discarding")) this.at = "idle";
  }
}
