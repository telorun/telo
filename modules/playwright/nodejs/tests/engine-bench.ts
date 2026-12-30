import {
  Journal,
  type JournalStore,
  MemoryJournalStoreController,
} from "@telorun/record-stream";
import {
  type InvokeContext,
  ManualClock,
  type Meter,
  type MetricAttributes,
  NOOP_LOGGER,
  type ResourceContext,
  UNCANCELLABLE_CONTEXT,
  celTimestampFromMillis,
} from "@telorun/sdk";
import { type MemoryPage, MemoryBrowser, MemoryWeb } from "../../tests/__fixtures__/memory-host/nodejs/src/memory-browser.js";
import {
  type OperationInputs,
  type OperationName,
  SessionEngine,
  type SessionEngineSettings,
  type SessionOptions,
  mintSessionId,
} from "../src/index.js";
import { FaultLink } from "./fault-link.js";

export const WRITER_TIMEOUT_MS = 30_000;
const STARTED_AT = 1_700_000_000_000;
const KEY = new Uint8Array(32).fill(7);

/** Pages of a small shop: a catalog link, a note field and an upload. */
export const SHOP = "https://shop.example/";
export const CATALOG = "https://shop.example/catalog";
export const shop = (): Record<string, MemoryPage> => ({
  [SHOP]: {
    title: "Shop",
    text: "Welcome to the shop",
    elements: [{ target: "#catalog", text: "Catalog", href: CATALOG }, { target: "#note" }, { target: "#file" }],
    scripts: { "() => 1": 1, "() => undefined": undefined, "() => big": "x".repeat(100) },
  },
  [CATALOG]: { title: "Catalog", text: "Everything we sell", elements: [{ target: "#buy", text: "Buy" }] },
});

/** What one replica reaches the store through. */
export class StoreLink extends FaultLink<keyof JournalStore> {
  readonly store: JournalStore;

  constructor(backing: JournalStore) {
    super();
    this.store = new Proxy(backing, {
      get: (target, property) => {
        const member = Reflect.get(target, property) as (...args: unknown[]) => Promise<unknown>;
        return (...args: unknown[]) => this.pass(property as keyof JournalStore, () => member.apply(target, args));
      },
    });
  }
}

class StoreJournal extends Journal {
  constructor(private readonly backing: JournalStore) {
    super({ markerRetentionMs: 24 * 3_600_000, writerTimeoutMs: WRITER_TIMEOUT_MS });
  }

  protected get store(): JournalStore {
    return this.backing;
  }
}

/** Measurements by instrument name. */
export type Measurements = Array<{ name: string; value: number; attributes?: MetricAttributes }>;

function meterInto(measurements: Measurements): Meter {
  const instrument = (name: string) => {
    const measure = (value: number, attributes?: MetricAttributes) =>
      void measurements.push({ name, value, ...(attributes ? { attributes } : {}) });
    return { add: measure, record: measure };
  };
  return {
    createCounter: instrument,
    createUpDownCounter: instrument,
    createHistogram: instrument,
  } as unknown as Meter;
}

/** One process running a host over the shared store. */
export class Replica {
  readonly measurements: Measurements = [];
  readonly warnings: Array<{ message: string; attributes?: Record<string, unknown> }> = [];
  readonly notices: Array<{ message: string; attributes?: Record<string, unknown> }> = [];
  readonly spans: Array<{ label?: string; outcome: string; attributes: Record<string, unknown> }> = [];
  readonly engine: SessionEngine;
  readonly browser: MemoryBrowser;
  readonly link: StoreLink;
  readonly journal: Journal;

  constructor(
    readonly clock: ManualClock,
    readonly web: MemoryWeb,
    store: JournalStore,
    settings: Partial<SessionEngineSettings> & { inMemory?: boolean; browserEngine?: string } = {},
  ) {
    const { inMemory, browserEngine, ...rest } = settings;
    this.link = new StoreLink(store);
    this.journal = new StoreJournal(this.link.store);
    this.browser = new MemoryBrowser(web, clock, browserEngine);
    const ctx = {
      clock,
      now: () => celTimestampFromMillis(clock.now()),
      log: {
        ...NOOP_LOGGER,
        warn: (message: string, attributes?: Record<string, unknown>) => void this.warnings.push({ message, attributes }),
        info: (message: string, attributes?: Record<string, unknown>) => void this.notices.push({ message, attributes }),
      },
      controllerMeter: meterInto(this.measurements),
      rootContext: () => UNCANCELLABLE_CONTEXT,
      runDetached: (fn: () => Promise<unknown>) => void fn(),
      openSpan: async (_base: unknown, { label, attributes }: { label?: string; attributes?: Record<string, unknown> }) => ({
        context: UNCANCELLABLE_CONTEXT,
        settle: async (outcome: string, detail?: { attributes?: Record<string, unknown> }) =>
          void this.spans.push({ label, outcome, attributes: { ...attributes, ...detail?.attributes } }),
      }),
    } as unknown as ResourceContext;
    this.engine = new SessionEngine(ctx, {
      host: { kind: "Acme.Host", name: "browser" },
      driver: this.browser,
      ...(inMemory ? {} : { journal: this.journal, encryptionKey: KEY }),
      maxUploadBytes: 10,
      timeoutMs: 30_000,
      ...rest,
    });
  }

  async open(options: SessionOptions = {}, session = mintSessionId()): Promise<string> {
    await this.engine.open({ session, options }, UNCANCELLABLE_CONTEXT);
    return session;
  }

  close(session: string): Promise<void> {
    return this.engine.close({ session }, UNCANCELLABLE_CONTEXT);
  }

  perform<O extends OperationName>(
    session: string,
    operation: O,
    inputs: OperationInputs<O>,
    { replay, ctx = UNCANCELLABLE_CONTEXT }: { replay?: boolean; ctx?: InvokeContext } = {},
  ) {
    return this.engine.perform({ session, operation, inputs, replay }, ctx);
  }
}

/** One store and one web, and the processes over them. Time moves only by {@link advance}. */
export class Bench {
  readonly web: MemoryWeb;
  private readonly running: Replica[] = [];

  private constructor(
    readonly store: JournalStore,
    private readonly storeClock: ManualClock,
    pages: Record<string, MemoryPage>,
  ) {
    this.web = new MemoryWeb(pages);
  }

  static async create(pages = shop()): Promise<Bench> {
    const clock = new ManualClock(STARTED_AT);
    const ctx = { clock, now: () => celTimestampFromMillis(clock.now()) } as unknown as ResourceContext;
    return new Bench(await MemoryJournalStoreController.create({}, ctx), clock, pages);
  }

  replica(settings?: ConstructorParameters<typeof Replica>[3]): Replica {
    const replica = new Replica(new ManualClock(this.storeClock.now()), this.web, this.store, settings);
    this.running.push(replica);
    return replica;
  }

  /** The process is gone: its timers never fire again and nothing it holds is released. */
  kill(replica: Replica): void {
    this.running.splice(this.running.indexOf(replica), 1);
  }

  /** Let `ms` pass everywhere, in steps a heartbeat fits between. */
  async advance(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 5_000) {
      const step = Math.min(left, 5_000);
      this.storeClock.advance(step);
      for (const { clock } of this.running) clock.advance(step);
      await quiet();
    }
  }

  /** Every key and record the store holds, as text. */
  async stored(): Promise<string> {
    const { headers } = await this.store.scan(0, null, 1_000);
    const pages = await Promise.all(headers.map(({ key }) => this.store.read(key, 0, 1_000)));
    return JSON.stringify([headers, pages]);
  }
}

/** Everything the last move set off has run: nothing here waits on anything but promises. */
export function quiet(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
