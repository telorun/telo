import { schemaPattern } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OriginRules } from "../src/origin-rules.js";

// Tested directly: a table of spellings, and the host's refusal, which the manifest's own
// check keeps any manifest from reaching.

/** What the manifest holds every entry to, read by the engine that judges it: the
 *  schema's outline and, for each list, the rule's exact spelling. */
const manifest = readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8");
const [, outline] = /name: OriginPattern }\n(?:#.*\n)*schema:\n  type: string\n  pattern: (".*")\n/.exec(manifest)!;
const [allowed, blocked] = [...manifest.matchAll(/this\.matches\(r'(.*)'\)/g)].map(([, exact]) => schemaPattern(exact!, "u"));
const loose = schemaPattern(JSON.parse(outline!) as string, "u");
const declared = { test: (entry: string): boolean => loose.test(entry) && allowed!.test(entry) };

describe("an origin entry", () => {
  it("is held to one spelling in both lists", () => {
    expect(blocked!.toString()).toBe(allowed!.toString());
  });

  it.each([
    "https://shop.example",
    "http://shop.example.",
    "http://localhost:8080",
    "https://*.example.com",
    "https://*.example.com:8443",
    "https://a_b.xn--bcher-kva.example",
    "http://127.0.0.1:0",
    "http://[::]",
    "http://[::1]:65535",
    "http://[2001:DB8::8:800:200C:417A]",
    "http://[1:2:3:4:5:6:7:8]",
    "http://[::ffff:192.168.0.1]",
    "http://shop.example:00080",
  ])("is accepted by the manifest and the host alike: %s", (origin) => {
    expect(declared.test(origin)).toBe(true);
    expect(() => new OriginRules([origin], undefined)).not.toThrow();
  });

  it.each([
    "shop.example",
    "ftp://shop.example",
    "https://shop.example/",
    "https://shop.example/checkout",
    "https://shop.example?x=1",
    "https://user@shop.example",
    "https://shop.example:",
    "https://shop.example:65536",
    "https://shop.example:99999",
    "https://shop..example",
    "https://bücher.example",
    "https://\u05d0a.example",
    "https://*",
    "https://*.",
    "https://shop.*.example",
    "https://*.127.0.0.1",
    "https://1.2.3.999",
    "https://shop.123",
    "https://shop example",
    "https://shop%41.example",
    "https://[shop",
    "https://[shop]",
    "https://[::1",
    "https://[:::]",
    "https://[1:2:3]",
    "https://[1:2:3:4:5:6:7:8:9]",
    "https://[::1%25eth0]",
    "https://*.[::1]",
  ])("is refused by both, the host naming the key and the entry: %s", (origin) => {
    expect(declared.test(origin)).toBe(false);
    expect(() => new OriginRules(["https://ok.example", origin], undefined)).toThrow(
      expect.objectContaining({ code: "ERR_INVALID_VALUE", message: expect.stringContaining(`'allowedOrigins[1]' "${origin}"`) }),
    );
  });
});
