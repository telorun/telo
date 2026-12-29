import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { createCancellationSource, deriveContext, integerInput, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { boundsReads, isSqlConnection, SqlFragments, type SqlBoundedReadConnection, type SqlConnection } from "@telorun/sql";

/** How long a wait on the server may take before it fails. */
const DEADLINE_MS = 30_000;

/** An endless read the server's activity can be searched for. */
const endless = (marker: string) =>
  new SqlFragments().text(
    `WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM n) SELECT COUNT(*) AS ${marker} FROM n`,
  );

class Observer {
  constructor(private readonly connection: SqlConnection, private readonly ctx: ResourceContext) {}

  async #running(marker: string): Promise<number> {
    const { rows } = await this.connection.executeUncommitted<{ total: number }>(
      "SELECT COUNT(*)::int AS total FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND query LIKE $1",
      [`%${marker}%`],
    );
    return rows[0].total;
  }

  /** Waits until the server runs `expected` statements holding the marker. */
  async until(marker: string, expected: number): Promise<number> {
    const { clock } = this.ctx;
    const startedAt = clock.monotonicNow();
    for (;;) {
      const running = await this.#running(marker);
      if (running === expected) return running;
      if (clock.monotonicNow() - startedAt > DEADLINE_MS) {
        throw new Error(`Waited ${DEADLINE_MS}ms for ${expected} running '${marker}'; the server still ran ${running}.`);
      }
      await new Promise<void>((resolve) => clock.schedule(20, resolve));
    }
  }
}

interface Slots {
  connection: unknown;
  observer: unknown;
}

function sidesOf(resource: Slots, ctx: ResourceContext) {
  return {
    connection: ctx.resolveRef(resource.connection as SqlBoundedReadConnection, boundsReads, () => "connection", "Sql.Connection that bounds reads"),
    observer: new Observer(ctx.resolveRef(resource.observer as SqlConnection, isSqlConnection, () => "observer", "Sql.Connection"), ctx),
  };
}

export const CancelRunning = {
  async create(resource: Slots, resourceCtx: ResourceContext) {
    const { connection, observer } = sidesOf(resource, resourceCtx);
    return {
      async invoke(_: unknown, ctx: InvokeContext) {
        const source = createCancellationSource(resourceCtx.clock);
        const read = connection
          .executeBoundedRead(endless("cancelled_read"), DEADLINE_MS * 4, deriveContext(ctx, { cancellation: source.token }))
          .then(() => "ended", (error: { code?: string }) => error.code);
        const running = await observer.until("cancelled_read", 1);
        source.cancel("the caller left");
        const ended = await read;
        return { running, ended, left: await observer.until("cancelled_read", 0) };
      },
    };
  },
};

class RelayInstance {
  readonly #sockets = new Set<Socket>();
  #accepted = 0;
  #silent = false;

  constructor(private readonly host: string, private readonly port: number) {}

  init(ctx: ResourceContext) {
    return ctx.effect("relay", async () => {
      const server = createServer((near) => {
        this.#accepted++;
        const far = connect(this.port, this.host);
        for (const [from, to] of [[near, far], [far, near]] as const) {
          this.#sockets.add(from);
          from.on("data", (bytes) => to.write(bytes));
          from.on("error", () => to.destroy());
          from.on("close", () => {
            this.#sockets.delete(from);
            to.destroy();
          });
          if (this.#silent) from.pause();
        }
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      await ctx.setStatus({ port: (server.address() as AddressInfo).port });
      return {
        result: undefined,
        inverse: async () => {
          for (const socket of this.#sockets) socket.destroy();
          await new Promise((resolve) => server.close(resolve));
        },
      };
    });
  }

  get accepted(): number {
    return this.#accepted;
  }

  silence(): void {
    this.#silent = true;
    for (const socket of this.#sockets) socket.pause();
  }

  speak(): void {
    this.#silent = false;
    for (const socket of this.#sockets) socket.resume();
  }

  provide() {
    return {};
  }

  snapshot() {
    return {};
  }
}

export const Relay = {
  async create(resource: { host: string; port: number | bigint }) {
    return new RelayInstance(resource.host, integerInput(resource.port)!);
  },
};

export const FallSilent = {
  async create(resource: Slots & { relay: unknown }, resourceCtx: ResourceContext) {
    const { connection, observer } = sidesOf(resource, resourceCtx);
    const relay = resourceCtx.resolveRef(
      resource.relay as RelayInstance,
      (value: unknown): value is RelayInstance => typeof (value as RelayInstance | undefined)?.silence === "function",
      () => "relay",
      "Relay",
    );
    return {
      async invoke(inputs: { callerLeaves?: boolean }, ctx: InvokeContext) {
        const before = relay.accepted;
        const source = createCancellationSource(resourceCtx.clock);
        const read = connection
          .executeBoundedRead(endless("silenced_read"), 2_000, deriveContext(ctx, { cancellation: source.token }))
          .then((result) => (result.timedOut ? "timedOut" : "rows"), (error: { code?: string }) => error.code);
        await observer.until("silenced_read", 1);
        relay.silence();
        if (inputs.callerLeaves) {
          source.cancel("the caller left");
          const ended = await read;
          relay.speak();
          return { ended };
        }
        const ended = await read;
        relay.speak();
        // The dropped connection is closed for good, so the next statement opens another.
        const next = await connection
          .execute("SELECT 1 AS one", [], undefined, ctx)
          .then(({ rows }) => rows as unknown[] | null, () => null);
        return { ended, next, reconnected: relay.accepted - before };
      },
    };
  },
};
