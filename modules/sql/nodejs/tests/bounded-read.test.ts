import { createCancellationSource, ManualClock } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { BoundedReadLimit, type SqlBoundedReadResult } from "../src/bounded-read.js";

/** Something a read waits for, handed over when the test says so. */
function held() {
  let arrive!: () => void;
  let fail!: (error: Error) => void;
  const arrival = new Promise<void>((resolve, reject) => {
    arrive = resolve;
    fail = reject;
  });
  const record = { arrive, fail, read: false, givenBack: false, late: [] as unknown[] };
  const run = (limit: BoundedReadLimit) =>
    limit.run<void, number>(
      async (use) => {
        await arrival;
        await use();
        record.givenBack = true;
      },
      async (): Promise<SqlBoundedReadResult<number>> => {
        record.read = true;
        return { timedOut: false, rows: [1] };
      },
      (error) => record.late.push(error),
    );
  return Object.assign(record, { run });
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("BoundedReadLimit", () => {
  it("counts the wait for a connection, and gives back unused one that comes too late", async () => {
    const clock = new ManualClock();
    const connection = held();
    const read = connection.run(new BoundedReadLimit(clock, 200));

    clock.advance(200);
    await expect(read).resolves.toEqual({ timedOut: true });

    connection.arrive();
    await settled();
    expect(connection).toMatchObject({ read: false, givenBack: true, late: [] });
  });

  it("stops waiting when the caller leaves", async () => {
    const clock = new ManualClock();
    const source = createCancellationSource(clock);
    const connection = held();
    const read = connection.run(new BoundedReadLimit(clock, 200, source.context));

    source.cancel("gone");
    await expect(read).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });

    connection.arrive();
    await settled();
    expect(connection.read).toBe(false);
  });

  it("reports a connection that failed after the read gave up waiting for it", async () => {
    const clock = new ManualClock();
    const connection = held();
    const read = connection.run(new BoundedReadLimit(clock, 200));
    clock.advance(200);
    await read;

    const failure = new Error("refused");
    connection.fail(failure);
    await settled();
    expect(connection.late).toEqual([failure]);
  });

  it("fails the read with what kept it from a connection", async () => {
    const connection = held();
    const read = connection.run(new BoundedReadLimit(new ManualClock(), 200));
    connection.fail(new Error("refused"));
    await expect(read).rejects.toThrow("refused");
  });

  it("refuses a limit that is no limit", () => {
    expect(() => new BoundedReadLimit(new ManualClock(), Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
