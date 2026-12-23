import { RuntimeError, type RuntimeFailure } from "@telorun/sdk";
import type { ReconcileOutcome } from "./reconcile.js";

/** What a child application answers when asked to prepare a reconcile: nothing,
 *  having prepared and held it, or why it holds none. */
export type ReconcilePreparation =
  | Record<string, never>
  | { readonly restartRequired: string }
  | { readonly failure: RuntimeFailure };

/** What a child application answers when told to apply what it prepared: what it
 *  replaced, or the failure after which it must be started anew. */
export type ReconcileApplication =
  | { readonly reinitialized: readonly string[]; readonly removed: readonly string[] }
  | { readonly failure: RuntimeFailure };

/** Raised out of a reconcile whose preparation was discarded; nothing changed. */
class ReconcileDiscarded extends Error {}

/**
 * Where a child application's reconcile waits between its build and its swap,
 * until the kernel that started it says apply or discard.
 */
export class ReconcileGate {
  private arrive!: () => void;
  private pass!: () => void;
  private refuse!: (reason: Error) => void;
  /** Settles once the reconcile waits here. */
  readonly reached = new Promise<void>((resolve) => (this.arrive = resolve));
  private readonly passed = new Promise<void>((resolve, reject) => {
    this.pass = resolve;
    this.refuse = reject;
  });

  constructor() {
    // A discard before the reconcile gets here has nobody waiting for it yet.
    this.passed.catch(() => undefined);
  }

  /** Waits here the first time; throws when what was prepared is discarded. */
  async hold(): Promise<void> {
    this.arrive();
    await this.passed;
  }

  apply(): void {
    this.pass();
  }

  discard(): void {
    this.refuse(new ReconcileDiscarded("the prepared reconcile was discarded"));
  }
}

/** What a {@link ReconciledChild} asks of the kernel it reconciles. */
export interface ReconcilableKernel {
  /** Whether the kernel has started to stop. */
  readonly stopping: boolean;
  /** `Kernel.reconcile()`, waiting at `gate` between its build and its swap. */
  reconcileThrough(gate: ReconcileGate): Promise<ReconcileOutcome>;
  /** What a reconcile threw, every entry it can place in a file located there. */
  reconcileFailure(error: unknown): RuntimeFailure;
}

/** Never settles: a child that is stopping answers nothing, and its run's end is
 *  what whoever asked learns instead. */
const unanswered = <T>(): Promise<T> => new Promise<T>(() => undefined);

/**
 * The child's side of the two-phase reconcile (`kernel/specs/runtime-seam.md`
 * §4), the same in a process of the child's own and in its parent's. Its caller
 * keeps the order of the messages (`reconcile-exchange.ts`).
 */
export class ReconciledChild {
  private open: { readonly gate: ReconcileGate; readonly outcome: Promise<ReconcileOutcome>; readonly settled: Promise<void> } | undefined;

  constructor(private readonly kernel: ReconcilableKernel) {}

  async prepare(): Promise<ReconcilePreparation> {
    const gate = new ReconcileGate();
    const outcome = this.kernel.reconcileThrough(gate);
    const settled = outcome.then(
      () => undefined,
      () => undefined,
    );
    const mine = (this.open = { gate, outcome, settled });
    const ended = await Promise.race([
      gate.reached.then(() => undefined),
      outcome.then(
        (done) => ({ done }),
        (error: unknown) => ({ error }),
      ),
    ]);
    if (this.kernel.stopping) return unanswered();
    if (!ended) return {};
    if (this.open === mine) this.open = undefined;
    if ("error" in ended) {
      // Dropped before it was answered: nothing is held, and the discard says so.
      return ended.error instanceof ReconcileDiscarded ? {} : { failure: this.kernel.reconcileFailure(ended.error) };
    }
    const { restartRequired } = ended.done;
    if (restartRequired === undefined) throw new RuntimeError("ERR_FATAL", "a reconcile finished without waiting to be applied");
    return { restartRequired };
  }

  async apply(): Promise<ReconcileApplication> {
    const { gate, outcome } = this.open!;
    this.open = undefined;
    gate.apply();
    try {
      const { reinitialized, removed, restartRequired } = await outcome;
      if (restartRequired === undefined) return { reinitialized, removed };
      return { failure: { message: restartRequired } };
    } catch (error) {
      if (this.kernel.stopping) return unanswered();
      return { failure: this.kernel.reconcileFailure(error) };
    }
  }

  /** Drops what is held; also a preparation still under way. */
  async discard(): Promise<void> {
    const held = this.open;
    this.open = undefined;
    held?.gate.discard();
    await held?.settled;
  }
}
