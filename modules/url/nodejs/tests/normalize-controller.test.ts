import { readUrlText, writeUrlText, type FunctionContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { Normalize } from "../src/normalize-controller.js";

async function normalizer(config: Record<string, unknown> = {}) {
  const instance = await Normalize.create(
    { kind: "Url.Normalize", metadata: { name: "n" }, ...config },
    {} as FunctionContext,
  );
  return (url: string) => writeUrlText(instance.call({ url }));
}

describe("Normalize", () => {
  it("applies RFC 3986 normalization, the default policy and a remove pattern", async () => {
    const normalize = await normalizer({ query: { remove: ["^utm_"] } });
    expect(normalize("HTTP://Acme.example:80/a/./b/../c?utm_source=x&b=2&a=1#top")).toBe(
      "http://acme.example/a/c?a=1&b=2",
    );
  });

  it("undoes the escape of an unreserved character and upper-cases the other escapes", async () => {
    const normalize = await normalizer();
    expect(normalize("https://acme.example/%7Euser/a%2fb?q=%7e%3d")).toBe("https://acme.example/~user/a%2Fb?q=~%3D");
  });

  it("keeps the fragment and the order of the query when told to", async () => {
    const normalize = await normalizer({ removeFragment: false, sortQuery: false });
    expect(normalize("https://acme.example/?b=2&a=1#top")).toBe("https://acme.example/?b=2&a=1#top");
  });

  it("keeps the values of one parameter in the order read when sorting", async () => {
    const normalize = await normalizer();
    expect(normalize("https://acme.example/?b=2&a=z&a=y&b=1")).toBe("https://acme.example/?a=z&a=y&b=2&b=1");
  });

  it("keeps only the parameters `keep` matches, then removes what `remove` matches", async () => {
    const normalize = await normalizer({ query: { keep: ["^(id|page|ref)$"], remove: ["^ref$"] } });
    expect(normalize("https://acme.example/p?page=2&sid=9&ref=x&id=7")).toBe("https://acme.example/p?id=7&page=2");
  });

  it("matches a parameter name as a form decodes it and drops an emptied query", async () => {
    const normalize = await normalizer({ query: { remove: ["^utm source$"] } });
    expect(normalize("https://acme.example/p?utm+source=x#f")).toBe("https://acme.example/p");
  });

  it("takes a URL value as well as text, and refuses text that is not a URL", async () => {
    const instance = await Normalize.create({ kind: "Url.Normalize", metadata: { name: "n" } }, {} as FunctionContext);
    const value = (readUrlText("HTTPS://Acme.example/%41") as { value: never }).value;
    expect(writeUrlText(instance.call({ url: value }))).toBe("https://acme.example/A");
    expect(() => instance.call({ url: "not a url" })).toThrow(/not a URL/);
  });
});
