import { describe, expect, it } from "vitest";
import { PageIdentity, visitorStorageKey, type IdentityClock, type IdentityEnvironment, type TokenParent, type VisitorAddresses } from "../src/browser/identity.js";

const ORIGIN = "https://chat.example.com";
const START = Date.parse("2030-01-01T00:00:00Z");
const HOUR = 3_600_000;

/** A clock the test moves. */
function manualClock() {
  let now = START;
  const timers = new Set<{ at: number; run: () => void }>();
  const clock: IdentityClock = {
    now: () => now,
    after: (ms, run) => {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  return {
    clock,
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  };
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  } as Storage;
}

/** An embedding page answering each ask with the next of `answers`: a message body, or nothing at all for `"silent"`. */
function embeddingPage(...answers: unknown[]) {
  const asked: unknown[] = [];
  const parent: TokenParent = {
    postMessage(message, _origin, transfer) {
      asked.push(message);
      const port = transfer[0] as MessagePort;
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer !== "silent") port.postMessage(answer);
    },
  };
  return { parent, asked };
}

/** Lets the messages between ports be delivered. */
const delivered = async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
};

interface Posted {
  url: string;
  authorization: string | null;
  body: any;
}

/** The application's issuing and claim routes: each issue mints `v1`, `v2`, … living an hour, unless the test answers otherwise. */
function application(clock: IdentityClock, options: { issue?: () => Response | Promise<Response> | undefined; claim?: () => Response | Promise<Response> } = {}) {
  const posted: Posted[] = [];
  let minted = 0;
  const fetch: IdentityEnvironment["fetch"] = async (url, init) => {
    posted.push({ url, authorization: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
    if (url.endsWith("/claim")) return options.claim?.() ?? Response.json({ claimed: true });
    const forced = await options.issue?.();
    if (forced) return forced;
    minted += 1;
    return Response.json({ token: `v${minted}`, subject: "s", expiresAt: new Date(clock.now() + HOUR).toISOString() });
  };
  return { fetch, posted };
}

const VISITOR: VisitorAddresses = { issue: "/api/visitor", claim: "/api/account/claim" };

function page(
  options: {
    mount?: string;
    parent?: TokenParent;
    visitor?: VisitorAddresses;
    storage?: () => Storage | undefined;
    stored?: { token: string; expiresAt: number; issuedAt: number };
    routes?: Parameters<typeof application>[1];
  } = {},
) {
  const time = manualClock();
  const storage = memoryStorage();
  const mount = options.mount ?? "";
  if (options.stored) storage.setItem(visitorStorageKey(mount), JSON.stringify(options.stored));
  const routes = application(time.clock, options.routes);
  const reports: string[] = [];
  const identity = new PageIdentity(mount, {
    ...(options.parent ? { tokens: options.parent } : {}),
    base: () => `${ORIGIN}${mount}/`,
    storage: options.storage ?? (() => storage),
    fetch: routes.fetch,
    clock: time.clock,
    report: (message) => reports.push(message),
  });
  /** Send one request, answered by `statuses` in turn (200 once they run out). */
  const sent: { address: string; authorization: string | undefined }[] = [];
  const request = async (address: string, ...statuses: number[]) => {
    const response = await identity.authorized(address, async (authorization) => {
      sent.push({ address, authorization });
      return new Response("{}", { status: statuses.shift() ?? 200 });
    });
    return response;
  };
  const authorizations = () => sent.map((each) => each.authorization);
  const kept = () => storage.getItem(visitorStorageKey(mount));
  return { identity, request, sent, authorizations, kept, reports, posted: routes.posted, advance: time.advance, configure: () => identity.configure(options.visitor) };
}

const unavailable = { code: "ERR_UI_HOST_TOKEN_UNAVAILABLE", message: "The site showing this page did not say who is signed in." };

describe("the host's token", () => {
  it("asks nothing and waits for nothing without an embedding page that answers", async () => {
    const shown = page();
    shown.configure();
    await shown.request("/api/notes");
    expect(shown.authorizations()).toEqual([undefined]);
  });

  it("asks at load, holds every request carrying a credential until the answer, and is that user on its own documents too", async () => {
    let port: MessagePort | undefined;
    const asked: unknown[] = [];
    const shown = page({
      parent: {
        postMessage: (message, _origin, transfer) => {
          asked.push(message);
          port = transfer[0] as MessagePort;
        },
      },
      visitor: VISITOR,
    });
    expect(asked).toEqual([{ type: "telo:token-request" }]);
    const document = shown.request("/_telo/ui/app");
    await delivered();
    expect(shown.sent).toEqual([]);
    port!.postMessage({ token: "h1" });
    await document;
    shown.configure();
    await shown.request("/_telo/ui/page?path=/");
    await shown.request("/api/notes");
    expect(shown.authorizations()).toEqual(["Bearer h1", "Bearer h1", "Bearer h1"]);
    expect(shown.posted).toEqual([]);
  });

  it("sends no credential outside the application's own mount and origin", async () => {
    const shown = page({ mount: "/admin", parent: embeddingPage({ token: "h1" }).parent });
    for (const address of ["/admin/api/notes", "/admin", "/administrators", "/api/notes", "https://other.example.com/admin/api"]) {
      await shown.request(address);
    }
    expect(shown.authorizations()).toEqual(["Bearer h1", "Bearer h1", undefined, undefined, undefined]);
  });

  it("is a visitor when the answer at load is null, or sends cookies where the application declares none", async () => {
    const visiting = page({ parent: embeddingPage({ token: null }).parent, visitor: VISITOR });
    await visiting.request("/_telo/ui/app");
    visiting.configure();
    await visiting.request("/api/notes");
    expect(visiting.authorizations()).toEqual([undefined, "Visitor v1"]);
    const plain = page({ parent: embeddingPage({ token: null }).parent });
    await plain.request("/api/notes", 401);
    expect(plain.authorizations()).toEqual([undefined]);
  });

  it.each([
    ["answers without a token", {}],
    ["answers something that is no token", { token: 7 }],
    ["gives no answer within ten seconds", "silent"],
  ])("fails as unavailable at load when the embedding page %s, never a visitor, until asked again", async (_case, answer) => {
    const host = embeddingPage(answer, { token: "h2" });
    const shown = page({ parent: host.parent, visitor: VISITOR });
    const document = shown.request("/_telo/ui/app");
    const refused = expect(document).rejects.toMatchObject(unavailable);
    await delivered();
    shown.advance(9_999);
    shown.advance(1);
    await refused;
    await expect(shown.request("/_telo/ui/app")).rejects.toMatchObject(unavailable);
    expect([shown.sent, shown.posted]).toEqual([[], []]);
    shown.identity.retryLoad();
    await shown.request("/_telo/ui/app");
    expect(shown.authorizations()).toEqual(["Bearer h2"]);
  });

  it("asks again after a 401 and retries once, one ask serving every request refused at once", async () => {
    const host = embeddingPage({ token: "h1" }, { token: "h2" });
    const shown = page({ parent: host.parent });
    const [first, second] = await Promise.all([shown.request("/api/a", 401), shown.request("/api/b", 401)]);
    expect([first.status, second.status, host.asked.length]).toEqual([200, 200, 2]);
    expect(shown.authorizations()).toEqual(["Bearer h1", "Bearer h1", "Bearer h2", "Bearer h2"]);
  });

  it("answers the server's own refusal when the renewed token is refused too, or nobody is signed in", async () => {
    const refused = page({ parent: embeddingPage({ token: "h1" }, { token: "h2" }).parent });
    expect((await refused.request("/api/a", 401, 401, 200)).status).toBe(401);
    expect(refused.authorizations()).toEqual(["Bearer h1", "Bearer h2"]);
    const signedOut = page({ parent: embeddingPage({ token: "h1" }, { token: null }).parent, visitor: VISITOR });
    await signedOut.request("/_telo/ui/app");
    signedOut.configure();
    expect((await signedOut.request("/api/a", 401)).status).toBe(401);
    // Still that user, never a visitor.
    await signedOut.request("/api/a");
    expect(signedOut.authorizations()).toEqual(["Bearer h1", "Bearer h1", "Bearer h1"]);
  });

  it("fails a request as unavailable when the ask after its 401 gets no usable answer", async () => {
    const shown = page({ parent: embeddingPage({ token: "h1" }, {}).parent });
    await expect(shown.request("/api/a", 401)).rejects.toMatchObject({ ...unavailable, text: { key: "requestUnauthorized" } });
  });
});

describe("the visitor token", () => {
  const held = (token: string, issuedAgo: number, lives = HOUR) => ({ token, issuedAt: START - issuedAgo, expiresAt: START - issuedAgo + lives });

  it("issues nothing and sends none at load or on a document", async () => {
    const shown = page({ visitor: VISITOR, stored: held("kept", 0) });
    shown.configure();
    for (const document of ["app", "page?path=/", "layout?id=x", "page/locations?path=/", "layout/locations?id=x"]) await shown.request(`/_telo/ui/${document}`);
    expect(shown.authorizations()).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(shown.posted).toEqual([]);
  });

  it("uses the stored token, and waits for an issued one with none or an expired one", async () => {
    const stored = page({ visitor: VISITOR, stored: held("kept", 0) });
    stored.configure();
    await stored.request("/api/a");
    expect([stored.authorizations(), stored.posted]).toEqual([["Visitor kept"], []]);
    const fresh = page({ visitor: VISITOR });
    fresh.configure();
    await fresh.request("/api/a");
    expect([fresh.authorizations(), fresh.posted.map((each) => [each.url, each.authorization, each.body])]).toEqual([
      ["Visitor v1"],
      [["/api/visitor", null, { token: null }]],
    ]);
    expect(JSON.parse(fresh.kept()!).token).toBe("v1");
    const expired = page({ visitor: VISITOR, stored: held("old", 2 * HOUR) });
    expired.configure();
    await expired.request("/api/a");
    expect([expired.authorizations(), expired.posted[0]!.body]).toEqual([["Visitor v1"], { token: "old" }]);
  });

  it("renews past halfway without the request waiting, one issuing call at a time", async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const shown = page({
      visitor: VISITOR,
      stored: held("kept", HOUR / 2 + 1),
      routes: { issue: () => waiting.then(() => Response.json({ token: "renewed", expiresAt: new Date(START + HOUR).toISOString() })) },
    });
    shown.configure();
    await Promise.all([shown.request("/api/a"), shown.request("/api/b")]);
    expect([shown.authorizations(), shown.posted.map((each) => each.body)]).toEqual([["Visitor kept", "Visitor kept"], [{ token: "kept" }]]);
    release();
    await delivered();
    await shown.request("/api/c");
    expect(shown.authorizations()[2]).toBe("Visitor renewed");
  });

  it("issues once after a 401, retries once, then answers the refusal", async () => {
    const shown = page({ visitor: VISITOR, stored: held("kept", 0) });
    shown.configure();
    expect((await shown.request("/api/a", 401, 401, 200)).status).toBe(401);
    expect([shown.authorizations(), shown.posted.map((each) => each.body)]).toEqual([["Visitor kept", "Visitor v1"], [{ token: "kept" }]]);
  });

  it.each([429, 503])("keeps a valid token when the issuing route answers %i, and otherwise answers that without asking before Retry-After", async (status) => {
    const answer = () => Response.json({ code: "ERR_X" }, { status, headers: { "retry-after": "60" } });
    const valid = page({ visitor: VISITOR, stored: held("kept", HOUR / 2 + 1), routes: { issue: answer } });
    valid.configure();
    await valid.request("/api/a");
    await delivered();
    await valid.request("/api/a");
    expect([valid.authorizations(), valid.posted.length]).toEqual([["Visitor kept", "Visitor kept"], 1]);
    const none = page({ visitor: VISITOR, routes: { issue: answer } });
    none.configure();
    const first = await none.request("/api/a");
    none.advance(59_000);
    const second = await none.request("/api/a");
    expect([first.status, await first.json(), second.status, await second.json(), none.posted.length, none.sent]).toEqual([status, { code: "ERR_X" }, status, { code: "ERR_X" }, 1, []]);
    none.advance(1_000);
    await none.request("/api/a");
    expect(none.posted.length).toBe(2);
  });

  it("keeps the token in memory when the browser refuses storage", async () => {
    const shown = page({
      visitor: VISITOR,
      storage: () => {
        throw new Error("SecurityError");
      },
    });
    shown.configure();
    await shown.request("/api/a");
    await shown.request("/api/a");
    expect([shown.authorizations(), shown.posted.length]).toEqual([["Visitor v1", "Visitor v1"], 1]);
  });

  it("says whether the page holds a token and whether the caller is still nobody", async () => {
    const shown = page({ visitor: VISITOR });
    shown.configure();
    expect([shown.identity.holdsToken(), shown.identity.unidentified()]).toEqual([false, true]);
    await shown.request("/api/a");
    expect([shown.identity.holdsToken(), shown.identity.unidentified()]).toEqual([true, false]);
    const cookies = page();
    cookies.configure();
    expect([cookies.identity.holdsToken(), cookies.identity.unidentified()]).toEqual([false, false]);
  });
});

describe("claiming at sign-in", () => {
  const stored = { token: "kept", issuedAt: START, expiresAt: START + HOUR };
  const signedIn = () => embeddingPage({ token: "h1" }).parent;

  it("posts the visitor token under the host's before any request but documents, and drops it on a 200", async () => {
    let release!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => (release = resolve));
    const shown = page({ parent: signedIn(), visitor: VISITOR, stored, routes: { claim: () => waiting } });
    await shown.request("/_telo/ui/app");
    shown.configure();
    const request = shown.request("/api/a");
    await shown.request("/_telo/ui/page?path=/");
    await delivered();
    expect(shown.sent.map((each) => each.address)).toEqual(["/_telo/ui/app", "/_telo/ui/page?path=/"]);
    release(Response.json({ claimed: false }));
    await request;
    expect(shown.posted.map((each) => [each.url, each.authorization, each.body])).toEqual([["/api/account/claim", "Bearer h1", { visitorToken: "kept" }]]);
    expect([shown.kept(), shown.reports]).toEqual([null, []]);
  });

  it.each([
    ["answers 503", () => new Response("{}", { status: 503 }), "The visitor's conversations were not claimed: the claim route answered 503."],
    ["does not answer within ten seconds", () => new Promise<Response>(() => {}), "The visitor's conversations were not claimed: no answer within 10 seconds"],
  ])("reports and carries on as the user, keeping the visitor token, when the claim route %s", async (_case, claim, report) => {
    const shown = page({ parent: signedIn(), visitor: VISITOR, stored, routes: { claim } });
    await shown.request("/_telo/ui/app");
    shown.configure();
    const request = shown.request("/api/a");
    await delivered();
    shown.advance(10_000);
    await request;
    expect(shown.authorizations()).toEqual(["Bearer h1", "Bearer h1"]);
    expect([shown.reports, JSON.parse(shown.kept()!).token]).toEqual([[report], "kept"]);
  });
});
