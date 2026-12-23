import * as path from "path";
import { fileURLToPath } from "url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * What a holder is handed at a reference slot whose every use dispatches
 * (`kernel/specs/controller-protocol.md` §7.1): the resource's identity and its
 * role's entry points, and the live instance's answer, recorded, for any other
 * member read through it.
 */
const here = path.dirname(fileURLToPath(import.meta.url));

/** A kernel over a fixture, what it wrote, and the undeclared reads it logged. */
async function booted(fixture: string) {
  const written = { stdout: "", stderr: "" };
  const into = (stream: "stdout" | "stderr") =>
    ({ write: (chunk: string) => void (written[stream] += String(chunk)) }) as unknown as NodeJS.WritableStream;
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, stdout: into("stdout"), stderr: into("stderr") });
  await kernel.load(path.resolve(here, "__fixtures__", fixture, "telo.yaml"));
  await kernel.boot();
  const logged = () =>
    written.stderr
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { event_name?: string; level: string; msg: string })
      .filter((record) => record.event_name === "telo.ref.use_undeclared")
      .map(({ level, msg }) => ({ level, msg }));
  return { kernel, written, logged };
}

describe("a dispatch-only reference slot", () => {
  let app: Awaited<ReturnType<typeof booted>>;
  beforeAll(async () => {
    app = await booted("dispatch-handle");
  });
  afterAll(() => app.kernel.teardown());

  const ask = async (question: string, name = "gate", kind = "Gate") =>
    ((await app.kernel.invoke({ kind: `DispatchHandle.${kind}`, name }, { ask: question })) as { answer: unknown }).answer;

  /** What is logged of undeclared reads while `body` runs. */
  const loggedBy = async (body: () => Promise<unknown>) => {
    const before = app.logged().length;
    await body();
    return app.logged().slice(before).map(({ msg }) => msg);
  };

  it("dispatches the target through its entry point and through the kernel", async () => {
    expect(await ask("direct")).toEqual({ ok: true });
    expect(await ask("resolved")).toEqual({ ok: false });
  });

  it("answers any other member from the live instance, its methods bound to it", async () => {
    expect(await ask("read", "consulting")).toEqual({
      field: "https://consulted.example.com",
      snapshot: { issuer: "https://consulted.example.com" },
      privateField: "ed25519",
      tested: true,
      isVerifying: true,
    });
    expect(await ask("enumerated", "enumerating")).toEqual({ issuer: "https://spread.example.com" });
    expect(await ask("written", "writing")).toBe("https://written.example.com");
  });

  it("records each member once, for every controller holding the target and no boot entry", async () => {
    await ask("read", "consulting");
    await ask("read", "consulting");
    const read = app.logged().filter(({ msg }) => msg.includes("read outside") && !msg.includes("every member"));
    const both = "Self.Gate checks[0].verifier and Self.Gate fallback are dispatch-only references to one resource;";
    expect(read.sort((a, b) => (a.msg < b.msg ? -1 : 1))).toEqual(
      ["algorithm", "issuer", "snapshot"].map((member) => ({
        level: "DEBUG",
        msg: `${both} "${member}" is read outside dispatch. Add \`dependency\` to the \`use\` of the slot whose controller reads it.`,
      })),
    );
  });

  it("holds the instance where the slot also depends on its target", async () => {
    expect(await ask("heldAs")).toEqual({ fallback: "handle", read: "instance" });
  });

  it("holds what a template forwards as the receiving slot says, not as the forwarding one does", async () => {
    expect(await ask("heldAs", "wrapped", "Wrapped")).toEqual({ fallback: "handle", read: "instance" });
  });

  it("holds a reference resolved from create() as injection would", async () => {
    expect(await ask("heldAtCreate")).toBe(true);
    expect(await ask("resolvedAtCreate")).toEqual({ ok: true });
  });

  it("is one value for one target, so a holder may compare or key by it", async () => {
    expect(await ask("same")).toEqual({ slots: true, keyed: "found" });
  });

  it("records nothing for what is asked of any value", async () => {
    const probed = async () =>
      expect(await ask("probed")).toEqual({
        awaited: true,
        text: "[object Object]",
        writesItsJson: "undefined",
        inspected: "string",
        isVerifying: true,
        enteredThrough: ["invoke"],
      });
    expect(await loggedBy(probed)).toEqual([]);
  });

  it("records nothing the runtime reads handing a target on through a step and a slot that also takes a value", async () => {
    const relayed = async () => expect(await ask("", "relayed", "Relayed")).toEqual({ checked: { ok: true }, weighted: ["plain", 3] });
    expect(await loggedBy(relayed)).toEqual([]);
  });
});

describe("a published module reading a target its slot only dispatches", () => {
  it("boots, answers a request that reads it, and says so once at debug", async () => {
    const { kernel, written, logged } = await booted("published-gateway");
    try {
      await kernel.runTargets();
      const request = (authorization: string) => fetch(`${written.stdout}/account`, { headers: { authorization } });
      expect((await request("good")).status).toBe(200);
      expect(logged()).toEqual([]);
      for (let i = 0; i < 2; i++) {
        const refused = await request("bad");
        expect(refused.status).toBe(401);
        expect(refused.headers.get("www-authenticate")).toBe("https://id.example.com");
      }
      expect(logged()).toEqual([
        {
          level: "DEBUG",
          msg:
            'Acme.Gateway routes[0].verifier is a dispatch-only reference; "snapshot" is read outside dispatch. ' +
            "Add `dependency` to its `use`.",
        },
      ]);
    } finally {
      await kernel.teardown();
    }
  });
});
