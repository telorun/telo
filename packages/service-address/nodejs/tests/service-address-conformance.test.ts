import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InvalidAddressError, normalizeAddress, sameAddress } from "../src/index.js";

const vectors = JSON.parse(readFileSync(new URL("../../conformance/service-address.json", import.meta.url), "utf8")) as {
  addresses: { text: string; normalized?: string; refused?: boolean }[];
  same: { left: string; right: string; same: boolean }[];
};

describe("service address conformance (packages/service-address/conformance/service-address.json)", () => {
  it.each(vectors.addresses)("$text", ({ text, normalized, refused }) => {
    if (refused) return void expect(() => normalizeAddress(text)).toThrow(InvalidAddressError);
    expect(normalizeAddress(text)).toBe(normalized);
  });

  it.each(vectors.same)("$left and $right", ({ left, right, same }) => expect(sameAddress(left, right)).toBe(same));
});
