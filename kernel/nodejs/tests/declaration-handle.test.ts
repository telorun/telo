import { describe, expect, it } from "vitest";
import { runningFixture } from "./reconciled-app.js";

/**
 * `ctx.declarationHandle`: one opaque text per declaration, for the declaration
 * a lookup returned and the instance created from it alike.
 */
type Read = { early: string; declared: string; live: string; refused: string };

describe("ctx.declarationHandle", () => {
  it("names one declaration the same before and after it is created, and each declaration apart", async () => {
    const app = await runningFixture("declaration-handle");
    const read = (name: string) => app.kernel.invoke(`Acme.Reader.${name}`, {}) as Promise<Read>;
    const early = await read("early");
    const both = await read("both");
    expect(early.early).not.toBe("");
    expect(early.declared).toBe(early.early);
    expect(both.live).toBe(early.early);
    expect(both.declared).toBe(both.live);

    const inline = await read("inline");
    expect(inline.declared).toBe(inline.live);
    expect(inline.declared).not.toBe(both.declared);

    // An inheriting resource answers its own declaration, not its parent's.
    const child = await read("child");
    expect(child.declared).toBe(child.live);
    expect(child.declared).not.toBe(both.declared);

    // A library's exported instance, reached through an alias, once per isolated import.
    const first = await read("first");
    const second = await read("second");
    expect(first.declared).toBe(first.live);
    expect(second.declared).toBe(second.live);
    expect(first.declared).not.toBe(second.declared);

    expect(both.refused).toBe("ERR_REF_UNRESOLVED");
  }, 60_000);

  it("names the same-named entry of two template instances and of two scope runs apart", async () => {
    const app = await runningFixture("declaration-handle");
    const pairA = (await app.kernel.invoke("Acme.Pair.pairA", {})) as Read;
    const pairB = (await app.kernel.invoke("Acme.Pair.pairB", {})) as Read;
    expect(pairA.declared).toBe(pairA.live);
    expect(pairA.declared).not.toBe(pairB.declared);

    const run = () => app.kernel.invoke("Telo.Sequence.scoped", {}) as Promise<Pick<Read, "declared" | "live">>;
    const one = await run();
    const two = await run();
    expect(one.declared).toBe(one.live);
    expect(one.declared).not.toBe(two.declared);
  }, 60_000);

  it("is replaced with the declaration a use: schema slot names when that declaration is edited", async () => {
    const app = await runningFixture("declaration-handle");
    const outcome = await app.reconcile(["note: a", "note: b"]);
    expect(outcome.reinitialized).toEqual(expect.arrayContaining(["Acme.Page/later", "Acme.Reader/early", "Acme.Reader/both"]));
  }, 60_000);
});
