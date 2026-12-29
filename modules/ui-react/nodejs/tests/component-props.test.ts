import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deliveredProps, propsByReading, type ComponentProps } from "../src/browser/component-props.js";
import { rootsOf } from "./delegated-support.js";

type Received = Record<string, unknown>;

interface PropsRow {
  name: string;
  carried: ComponentProps;
  roots: Record<string, unknown>;
  records?: Record<string, unknown>[];
  delivered: Received | { once: Received; records: Received[] };
}

/** `ui`'s conformance rows: what a component receives for each of its properties. */
const { props } = JSON.parse(readFileSync(new URL("../../../ui/conformance/addresses.json", import.meta.url), "utf8")) as { props: PropsRow[] };

describe("addresses.json props", () => {
  it.each(props.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const received = (own: ComponentProps, more: Record<string, unknown> = {}) => deliveredProps(own, rootsOf({ ...row.roots, ...more }), "Acme").props;
    if (row.records === undefined) {
      expect(received(row.carried)).toEqual(row.delivered);
      return;
    }
    const { once, perRecord } = propsByReading(row.carried);
    expect({ once: received(once), records: row.records.map((record) => received(perRecord, { row: record })) }).toEqual(row.delivered);
  });
});
