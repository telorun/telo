import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  pageRequest,
  reloadRequests,
  valuesRequest,
  type CollectionRequest,
  type ListingReads,
  type ReadPosition,
  type RelatedSource,
} from "../src/listing-requests.js";
import type { ReadPlan } from "../src/read-plan.js";
import { barParams, type BarField, type BarHolding } from "../src/filter-params.js";

interface Row {
  name: string;
  listing: ListingReads & { paging: string };
  reads: ReadPlan;
  read: ReadPosition;
  event: "open" | "more" | "reload" | "values";
  /** The last read was refused as one the viewer may no longer see. */
  refused?: boolean;
  loaded?: string[];
  answers?: (string | null)[];
  relations?: Record<string, RelatedSource>;
  requests: CollectionRequest[];
}

interface BarRow {
  name: string;
  now: string;
  timeZone: string;
  /** What the viewer's device reports, which nothing may read. */
  device?: { now: string; timeZone: string };
  fields: BarField[];
  holding: BarHolding;
  params: [string, string][];
}

const { rows, bars } = JSON.parse(readFileSync(new URL("../../conformance/listing-reads.json", import.meta.url), "utf8")) as {
  rows: Row[];
  bars: BarRow[];
};

function requested(row: Row): CollectionRequest[] {
  switch (row.event) {
    case "open":
      return [pageRequest(row.listing, row.reads, row.read)];
    case "more":
      return [pageRequest(row.listing, row.reads, row.read, row.loaded!.at(-1))];
    case "reload":
      return reloadRequests(row.listing, row.reads, row.read, row.loaded!.length, row.answers ?? [], row.refused ? { paged: row.listing.paging === "pages" } : undefined);
    case "values": {
      const request = valuesRequest(row.listing, row.reads, row.relations ?? {});
      return request ? [request] : [];
    }
  }
}

describe("the requests a listing's read plan sends", () => {
  it.each(rows)("$name", (row) => {
    expect(requested(row)).toEqual(row.requests);
  });
});

describe("the parameters a bar's held values send at a sequence's first page", () => {
  it.each(bars)("$name", (row) => {
    // The device's clock and zone are set, so an answer reading them fails the row.
    const zone = process.env.TZ;
    if (row.device) {
      vi.useFakeTimers({ now: Date.parse(row.device.now), toFake: ["Date"] });
      process.env.TZ = row.device.timeZone;
    }
    try {
      expect(barParams(row.fields, row.holding, { now: row.now, timeZone: row.timeZone })).toEqual(row.params);
    } finally {
      vi.useRealTimers();
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
