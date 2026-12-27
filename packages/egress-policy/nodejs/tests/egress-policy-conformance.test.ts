import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  DestinationEntryError,
  DestinationList,
  isPublicAddress,
  literalAddress,
  localhostAddresses,
  type WrittenVerdict,
} from "../src/index.js";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

const vectors: {
  addresses: { range: string; address: string; public: boolean }[];
  hosts: { host: string; address: string | null }[];
  destinations: { name: string; entries: string[]; host: string; port: number; addresses: string[]; refused: string | null }[];
  written: ({ entries: string[]; host: string; port: number } & WrittenVerdict)[];
  refusedEntries: string[];
} = read("../../conformance/egress-policy.json");

const localhost: { rows: { id: string; name: string; addresses: string[] | null }[] } = read(
  "../../../../kernel/localhost-resolution-conformance/vectors.json",
);

describe("egress policy conformance (packages/egress-policy/conformance/egress-policy.json)", () => {
  for (const { range, address, public: expected } of vectors.addresses) {
    it(`${range}: '${address}' is ${expected ? "" : "not "}public`, () => {
      expect(isPublicAddress(address)).toBe(expected);
    });
  }

  for (const { host, address } of vectors.hosts) {
    it(`'${host}' is written as ${address ?? "a name"}`, () => {
      expect(literalAddress(host) ?? null).toBe(address);
    });
  }

  for (const { name, entries, host, port, addresses, refused } of vectors.destinations) {
    it(name, () => {
      expect(DestinationList.of(entries).refusedAddress({ host, port }, addresses) ?? null).toBe(refused);
    });
  }

  for (const { entries, host, port, ...verdict } of vectors.written) {
    it(`[${entries}] judges ${host}:${port} as written: ${verdict.verdict}`, () => {
      expect(DestinationList.of(entries).judgeWritten({ host, port })).toEqual(verdict);
    });
  }

  for (const entry of vectors.refusedEntries) {
    it(`'${entry}' is no entry`, () => {
      expect(() => DestinationList.of(["public", entry])).toThrow(DestinationEntryError);
    });
  }

  it("a list without an entry is refused", () => {
    expect(() => DestinationList.of([])).toThrow(TypeError);
  });
});

describe("localhost names (kernel/localhost-resolution-conformance/vectors.json)", () => {
  for (const { id, name, addresses } of localhost.rows) {
    it(id, () => {
      expect(localhostAddresses(name) ?? null).toEqual(addresses);
    });
  }
});
