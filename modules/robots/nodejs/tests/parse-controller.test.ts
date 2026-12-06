import { describe, expect, it } from "vitest";
import { create } from "../src/parse-controller.js";

/** A byte stream that records how much of it was pulled. */
function source(chunks: string[]) {
  const state = { pulled: 0 };
  const iterable = {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        state.pulled++;
        yield new TextEncoder().encode(chunk);
      }
    },
  };
  return { iterable, state };
}

describe("Robots.Parse over a byte stream", () => {
  it("reads only the prefix up to maxBytes and reports the cut", async () => {
    const { iterable, state } = source(["User-agent: *\n", "Disallow: /a\n", "Disallow: /b\n", "Disallow: /c\n", "Disallow: /d\n"]);
    const parse = create({ maxBytes: 28 } as never);
    const rules = await parse.invoke({ text: iterable });
    expect(rules.truncated).toBe(true);
    expect(rules.groups).toEqual([{ userAgents: ["*"], allow: [], disallow: ["/a"], crawlDelay: null }]);
    expect(state.pulled).toBe(3);
  });

  it("is not truncated by a stream of exactly maxBytes", async () => {
    const { iterable } = source(["User-agent: *\n", "Disallow: /a"]);
    const rules = await create({ maxBytes: 26 } as never).invoke({ text: iterable });
    expect(rules.truncated).toBe(false);
    expect(rules.groups[0].disallow).toEqual(["/a"]);
  });
});
