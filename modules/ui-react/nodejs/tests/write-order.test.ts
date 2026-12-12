import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AddressWire, Refresh } from "../src/browser/address-wire.js";
import { addressReads, resolveRefresh, resolveRequest } from "../src/browser/address-wire.js";
import { writeNames, writesConflict, WriteOrder, type Sent, type Unsent, type WriteDescription } from "../src/browser/write-order.js";
import { rootsOf } from "./delegated-support.js";

interface Wire {
  method: string;
  url: AddressWire;
  invalidates: AddressWire[];
  record?: string;
}
interface Resolved {
  method: string;
  url: string;
  invalidates?: string[];
  record?: string;
  also?: string[];
}
type Step = ({ make: string } | { answer: string; status?: number | null; unsent?: boolean; bodyRefused?: boolean }) & { sent?: string[]; dropped?: string[]; announced?: string[] };
type Row =
  | { name: string; kind: "names"; write: Wire; roots: Record<string, unknown>; names: Refresh[] }
  | { name: string; kind: "conflict"; a: Refresh[]; b: Refresh[]; conflict: boolean }
  | { name: string; kind: "order"; writes: Record<string, Resolved>; steps: Step[] };

/** `ui`'s conformance rows: what a write names, when two conflict, and the order writes are sent, dropped and announced in. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/write-order.json", import.meta.url), "utf8")) as { rows: Row[] };

/** A write of an `order` row: its paths are literal, so a `*` / `**` segment of an `invalidates` entry is a pattern. */
const described = (write: Resolved): WriteDescription => ({
  method: write.method,
  target: write.url,
  invalidates: (write.invalidates ?? []).map((path) => ({ path, wildcard: path.split("/").some((segment) => segment === "*" || segment === "**") })),
  ...(write.record === undefined ? {} : { record: write.record }),
  ...(write.also === undefined ? {} : { also: write.also }),
});

async function runOrder(row: Extract<Row, { kind: "order" }>): Promise<void> {
  let sent: string[] = [];
  let dropped: string[] = [];
  let announced: string[] = [];
  // A write waits for the reads of its path in flight: the test ends that wait itself.
  const reads: { gate: Promise<void>; open(): void }[] = [];
  const order = new WriteOrder({
    announce: (path) => void announced.push(path.path),
    readsSettled: () => {
      let open!: () => void;
      const gate = new Promise<void>((resolve) => (open = resolve));
      reads.push({ gate, open });
      return gate;
    },
  });
  const answers = new Map<string, (status: number | null | "unsent") => void>();
  const submitted = new Map<string, Promise<void>>();
  const endReads = async () => {
    for (const read of reads.splice(0)) {
      read.open();
      await read.gate;
    }
  };
  for (const [index, step] of row.steps.entries()) {
    [sent, dropped, announced] = [[], [], []];
    if ("make" in step) {
      const name = step.make;
      submitted.set(
        name,
        order
          .submit(described(row.writes[name]), () => {
            sent.push(name);
            return new Promise<Sent<undefined> | Unsent<undefined>>((resolve) =>
              answers.set(name, (status) => resolve(status === "unsent" ? { unsent: true, value: undefined } : { status: status ?? undefined, value: undefined })),
            );
          })
          .then((written) => void (written.sent || "value" in written || dropped.push(name))),
      );
    } else {
      const answer = answers.get(step.answer);
      const answered = submitted.get(step.answer);
      if (!answer || !answered) throw new Error(`step ${index} answers ${step.answer}, which was not sent`);
      answer(step.unsent ? "unsent" : (step.status ?? null));
      // Its answer settles the writes behind it: they are dropped, or released to wait for their reads.
      await answered;
    }
    await endReads();
    // Writes are sent in the order made; which are dropped and what is announced are sets.
    expect({ sent, dropped: dropped.sort(), announced: announced.sort() }, `step ${index}`).toEqual({
      sent: step.sent ?? [],
      dropped: [...(step.dropped ?? [])].sort(),
      announced: [...(step.announced ?? [])].sort(),
    });
  }
}

describe("the write-order conformance rows", () => {
  for (const row of rows) {
    it(row.name, async () => {
      if (row.kind === "names") {
        const roots = rootsOf(row.roots);
        const url = resolveRequest(row.write.url, roots, "test");
        if (!url.ok) throw new Error(`the row's url does not resolve: ${url.error.message}`);
        const invalidates = row.write.invalidates.filter((each) => !addressReads(each, "result")).flatMap((each) => resolveRefresh(each, roots, "test") ?? []);
        return expect(writeNames({ method: row.write.method, target: url.address, invalidates, ...(row.write.record === undefined ? {} : { record: row.write.record }) })).toEqual(row.names);
      }
      if (row.kind === "conflict") return expect([writesConflict(row.a, row.b), writesConflict(row.b, row.a)]).toEqual([row.conflict, row.conflict]);
      await runOrder(row);
    });
  }
});
