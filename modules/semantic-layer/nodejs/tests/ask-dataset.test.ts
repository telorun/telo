import type { CacheStore } from "@telorun/cache";
import { createCancellationSource, InvokeError, ManualClock, type InvokeContext, type Logger } from "@telorun/sdk";
import { expect, it } from "vitest";
import { askDataset, type AskingHost, type DatasetQuestion } from "../src/ask-dataset.js";
import { computedQuestion } from "../src/computed-question.js";
import type { Dataset, DatasetSettings, WrittenFilter } from "../src/dataset-contract.js";
import { AnswerWrites } from "../src/store-wait.js";

const HOUR = 3_600_000;

/** Holds one record an hour of the first day; each statement takes some of the clock. */
class HourlyDataset implements Dataset {
  readonly given: number[] = [];

  constructor(private readonly clock: ManualClock, private readonly takesMs: number, private readonly name = "sales") {}

  settings(): DatasetSettings {
    return {
      name: this.name,
      dimensions: { at: { type: "instant" } },
      measures: { orders: { type: "integer", computed: "source", empty: 0 } },
      limits: { rows: 100, timeBuckets: 100, dimensions: 8, measures: 20, durationMs: 1_000 },
    };
  }

  restriction(): WrittenFilter[] {
    return [];
  }

  async range({ timeoutMs }: { timeoutMs: number }) {
    this.#spend(timeoutMs);
    return { range: { minimum: 0, maximum: 23 * HOUR } };
  }

  async read({ dimensions, timeoutMs }: { dimensions: readonly { buckets?: readonly number[] }[]; timeoutMs: number }) {
    this.#spend(timeoutMs);
    return { rows: (dimensions[0].buckets ?? []).slice(0, -1).map((at) => ({ at, orders: 1 })) };
  }

  #spend(timeoutMs: number) {
    this.given.push(timeoutMs);
    this.clock.advance(this.takesMs);
  }
}

const log = { warn: () => {} } as unknown as Logger;
const hostOf = (clock: ManualClock): AskingHost => ({ clock, log, resolveTimeZone: () => "UTC", zoneAttributes: () => [] });
const from = (value: string): WrittenFilter => ({ dimension: "at", operator: "gte", value });
const before = (value: string): WrittenFilter => ({ dimension: "at", operator: "lt", value });
const hourly = { dimensions: ["at"], measures: ["orders"], grains: { at: "hour" } } as const;

it("one deadline spans every statement of a question", async () => {
  const clock = new ManualClock(0);
  const dataset = new HourlyDataset(clock, 400);
  const answer = await askDataset(dataset, hourly, { principal: null }, hostOf(clock));
  expect(answer.rows).toHaveLength(24);
  expect(dataset.given).toEqual([1_000, 600]);

  const slower = new HourlyDataset(clock, 1_000);
  await expect(askDataset(slower, hourly, { principal: null }, hostOf(clock))).rejects.toThrow(
    new InvokeError("ERR_SEMANTIC_LAYER_TIMEOUT", "The dataset sales did not answer within its limit of 1 s."),
  );
  expect(slower.given).toEqual([1_000]);
});

it.each<[string, DatasetQuestion, { min: string | null; max: string | null }]>([
  ["whole buckets", { grains: { at: "month" }, filters: [from("2026-03-10"), before("2026-04-20")] }, { min: "2026-03-01T00:00:00Z", max: "2026-05-01T00:00:00Z" }],
  ["a bucket's own ends", { grains: { at: "month" }, filters: [from("2026-03-01"), before("2026-04-01")] }, { min: "2026-03-01T00:00:00Z", max: "2026-04-01T00:00:00Z" }],
  ["the filters' own ends with no grain", { filters: [from("2026-03-10T08:30:00Z")] }, { min: "2026-03-10T08:30:00Z", max: null }],
  ["no end where nothing is asked for", { grains: { at: "hour" }, filters: [from("2026-03-10"), before("2026-03-10")] }, { min: null, max: null }],
])("answers the period asked for, not the restriction's: %s", async (_name, question, domain) => {
  const clock = new ManualClock(0);
  const dataset = new HourlyDataset(clock, 0);
  dataset.restriction = () => [before("2026-03-20")];
  const answer = await askDataset(dataset, { dimensions: ["at"], ...question }, { principal: null }, hostOf(clock));
  expect(answer.domains).toEqual({ at: domain });
});

it("shows no instant outside the years 1 to 9999", async () => {
  const clock = new ManualClock(0);
  const ask = (grain: "week" | "year", ...filters: WrittenFilter[]) =>
    askDataset(new HourlyDataset(clock, 0), { ...hourly, grains: { at: grain }, filters }, { principal: null, weekStart: "sunday" }, hostOf(clock));
  // The Sunday before 3 January of year 1 lies in the year before it.
  const first = await ask("week", from("0001-01-03"), before("0001-01-10"));
  expect(first.rows.map((row) => row.at)).toEqual(["0001-01-01T00:00:00Z", "0001-01-07T00:00:00Z"]);
  expect(first.domains).toEqual({ at: { min: "0001-01-01T00:00:00Z", max: "0001-01-14T00:00:00Z" } });
  expect((await ask("year", from("9999-02-01"), before("9999-03-01"))).domains).toEqual({ at: { min: "9999-01-01T00:00:00Z", max: null } });
});

it("answers no period where no time is asked for", async () => {
  const clock = new ManualClock(0);
  expect(await askDataset(new HourlyDataset(clock, 0), {}, { principal: null }, hostOf(clock))).not.toHaveProperty("domains");
});

it("answers the zone its days begin in beside the rows", async () => {
  const clock = new ManualClock(0);
  const ask = (timeZone?: string) => askDataset(new HourlyDataset(clock, 0), hourly, { principal: null, timeZone }, hostOf(clock));
  expect((await ask("Asia/Tokyo")).timeZone).toBe("Asia/Tokyo");
  expect((await ask()).timeZone).toBe("UTC");
});

it.each([
  [{ dimensions: ["region"] }, "'region' is none of the dimensions of sales. It has at."],
  [{ dimensions: ["at"], sort: [{ property: "orders" }] }, "'sort' names 'orders', which the question does not ask for."],
  [{ measures: ["orders"], grains: { at: "day" } }, "'grains' names 'at', which the question does not group by or which holds no time."],
  [
    { dimensions: ["at"], comparison: { dimension: "at", offset: { unit: "month", count: 1 } } },
    "'comparison' names 'at', which the question groups by as single instants, so nothing stands beside them. Give it a grain, such as 'day'.",
  ],
] as const)("refuses a question no rule saw: %j", async (question, message) => {
  const clock = new ManualClock(0);
  await expect(askDataset(new HourlyDataset(clock, 0), question, { principal: null }, hostOf(clock))).rejects.toThrow(
    expect.objectContaining({ code: "ERR_INPUT_INVALID", message }),
  );
});

const never = () => new Promise<never>(() => {});
const storeOf = (calls: Partial<CacheStore>): CacheStore => ({
  get: async () => ({ state: "miss", value: null, age: null }),
  set: async () => {},
  delete: async () => {},
  increment: async (_key, delta) => delta,
  ...calls,
});

/** A dataset keeping its answers in `store`. */
function cached(clock: ManualClock, store: CacheStore) {
  const dataset = new HourlyDataset(clock, 0);
  const writes = new AnswerWrites(store, 60_000, clock, log);
  const settings: DatasetSettings = { ...dataset.settings(), cache: { store, identity: "sales", keep: (key, answer) => writes.keep(key, answer) } };
  dataset.settings = () => settings;
  return { dataset, writes };
}

it("a silent cache store takes a tenth of the question's time, and is given no answer", async () => {
  const clock = new ManualClock(0);
  let given = 0;
  const { dataset } = cached(clock, storeOf({ get: never, set: async () => void given++ }));
  const answer = askDataset(dataset, hourly, { principal: null }, hostOf(clock));
  clock.advance(100);
  expect((await answer).rows).toHaveLength(24);
  expect(dataset.given).toEqual([900, 900]);
  expect([given, clock.timerCount()]).toEqual([0, 0]);
});

it("a caller leaving ends the question while the cache store is silent", async () => {
  const clock = new ManualClock(0);
  const { dataset } = cached(clock, storeOf({ get: never }));
  const caller = createCancellationSource(clock);
  const answer = askDataset(dataset, hourly, { principal: null }, hostOf(clock), { cancellation: caller.token } as InvokeContext);
  caller.cancel("the caller left");
  await expect(answer).rejects.toThrow(expect.objectContaining({ code: "ERR_INVOKE_CANCELLED", message: "the caller left" }));
  expect([dataset.given, clock.timerCount()]).toEqual([[], 0]);
});

it("an answer is not held back by its write, which the dataset's end waits for", async () => {
  const clock = new ManualClock(0);
  let written = () => {};
  const { dataset, writes } = cached(clock, storeOf({ set: () => new Promise((resolve) => (written = resolve)) }));
  expect((await askDataset(dataset, hourly, { principal: null }, hostOf(clock))).rows).toHaveLength(24);
  let ended = false;
  const end = writes.settled().then(() => (ended = true));
  expect(ended).toBe(false);
  written();
  await end;
  expect(clock.timerCount()).toBe(0);

  // One that is never written is given up on.
  await askDataset(dataset, hourly, { principal: null }, hostOf(clock));
  const given = writes.settled();
  clock.advance(1_000);
  await given;
  expect(clock.timerCount()).toBe(0);
});

it.each<[string, DatasetQuestion, string]>([
  ["/limit", { limit: -1 }, "The limit is -1, and at least one row is asked for."],
  ["/limit", { limit: 0n }, "The limit is 0, and at least one row is asked for."],
  ["/limit", { limit: 1.5 }, "The limit is 1.5, and at least one row is asked for."],
  ["/limit", { limit: "ten" as never }, 'The limit is "ten", and at least one row is asked for.'],
  ["/grains/at", { grains: { at: "fortnight" as never } }, `The grain of 'at' is "fortnight", which is none of minute, hour, day, week, month, quarter, year, auto.`],
])("refuses a computed limit or grain that fits no question: %s", async (pointer, question, message) => {
  const clock = new ManualClock(0);
  const dataset = new HourlyDataset(clock, 0);
  await expect(askDataset(dataset, { ...hourly, ...question }, { principal: null }, hostOf(clock))).rejects.toThrow(
    expect.objectContaining({ code: "ERR_INPUT_INVALID", message, data: { issues: [expect.objectContaining({ pointer })] } }),
  );
  expect(dataset.given).toEqual([]);
});

it("a computed limit or grain that is null is as one left out", () => {
  expect(computedQuestion({ dimensions: ["at"], grains: { at: null as never }, limit: null })).toEqual({ dimensions: ["at"] });
  expect(computedQuestion({ grains: { at: "day" }, limit: 5n })).toEqual({ grains: { at: "day" }, limit: 5 });
});
