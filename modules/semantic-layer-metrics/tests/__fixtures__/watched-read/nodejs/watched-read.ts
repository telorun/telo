import type { InvokeContext, ResourceContext } from "@telorun/sdk";

/** How long the server may take to show the statement, or to drop it. */
const DEADLINE_MS = 30_000;

interface Observer {
  executeUncommitted<T>(sql: string, params: unknown[]): Promise<{ rows: T[] }>;
}

const isObserver = (value: unknown): value is Observer =>
  typeof (value as Observer | undefined)?.executeUncommitted === "function";

export const Watch = {
  async create(resource: { ask: unknown; observer: unknown; naming: string }, ctx: ResourceContext) {
    const ask = ctx.ensureKindRef(resource.ask);
    const observer = ctx.resolveRef(resource.observer as Observer, isObserver, () => "observer", "Sql.Connection");
    const running = async () => {
      const { rows } = await observer.executeUncommitted<{ total: number }>(
        "SELECT COUNT(*)::int AS total FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND query LIKE $1",
        [`%${resource.naming}%`],
      );
      return rows[0]!.total;
    };
    const seen = async (wanted: (total: number) => boolean, over: () => boolean) => {
      const startedAt = ctx.clock.monotonicNow();
      for (;;) {
        const total = await running();
        if (wanted(total) || over() || ctx.clock.monotonicNow() - startedAt > DEADLINE_MS) return total;
        await new Promise<void>((resolve) => ctx.clock.schedule(20, resolve));
      }
    };
    return {
      async invoke(_: unknown, invokeCtx?: InvokeContext) {
        let answered = false;
        const ended = ctx
          .invoke(ask.kind, ask.name, {}, { holderInputs: { principal: null }, ctx: invokeCtx })
          .then(
            () => "answered",
            (error: { code?: string }) => error.code ?? "failed",
          )
          .finally(() => {
            answered = true;
          });
        const ran = await seen((total) => total > 0, () => answered);
        const code = await ended;
        return { ran, ended: code, left: await seen((total) => total === 0, () => false) };
      },
      snapshot: () => ({}),
    };
  },
};
