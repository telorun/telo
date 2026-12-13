import { describe, expect, it } from "vitest";

import { openAddressFor, terminalLinkTarget, type OpenUrlEvent } from "./open-url-request";
import type { RunnerEndpoint } from "./types";

const request: OpenUrlEvent = {
  app: "a",
  generation: 1,
  url: "http://localhost:3000/docs/a?x=1#top",
  reach: "port",
  port: 3000,
};

describe("the address of an open request", () => {
  it("prefers the endpoint's url, joins the path it carries and keeps the request's path, query and fragment", () => {
    const endpoints: RunnerEndpoint[] = [{ host: "ignored", port: 3000, protocol: "tcp", url: "https://app.example.com/base/" }];
    expect(openAddressFor(request, endpoints, null)).toEqual({
      kind: "ready",
      address: "https://app.example.com/base/docs/a?x=1#top",
      host: "app.example.com",
    });
  });

  it("takes the request's scheme with the endpoint's host and port, filling an empty host from the runner", () => {
    const endpoints: RunnerEndpoint[] = [{ host: "", port: 3000, protocol: "tcp" }];
    expect(openAddressFor(request, endpoints, "http://runner.test:9000")).toEqual({
      kind: "ready",
      address: "http://runner.test:3000/docs/a?x=1#top",
      host: "runner.test:3000",
    });
  });

  it("waits while the port has no endpoint, never answering the runner-internal address", () => {
    expect(openAddressFor(request, [{ host: "h", port: 4000, protocol: "tcp" }], "http://runner.test")).toEqual({ kind: "waiting" });
  });

  it("is a public address as written, with no endpoint to wait for", () => {
    const url = "https://admin--3000-s1.run.test/docs/a?x=1#top";
    const endpoints: RunnerEndpoint[] = [{ host: "3000-s1.run.test", port: 3000, protocol: "tcp", url: "https://3000-s1.run.test" }];
    const ready = { kind: "ready", address: url, host: "admin--3000-s1.run.test" };
    expect(openAddressFor({ ...request, url, reach: "public" }, [], null)).toEqual(ready);
    expect(openAddressFor({ ...request, url, reach: "public" }, endpoints, null)).toEqual(ready);
  });

  it("refuses an address that is not http or https", () => {
    expect(openAddressFor({ ...request, url: "javascript:alert(1)" }, [], null).kind).toBe("refused");
  });
});

describe("the link a run's output URL becomes", () => {
  const routed: RunnerEndpoint[] = [{ host: "", port: 3000, protocol: "tcp" }];
  const withUrl: RunnerEndpoint[] = [{ host: "x", port: 3000, protocol: "tcp", url: "https://app.example.com/base/" }];
  const base = "http://runner.test:9000";

  it("opens a routed loopback URL at the endpoint's url, keeping path, query and fragment", () => {
    expect(terminalLinkTarget("http://localhost:3000/a?b=1#c", withUrl, base)).toBe("https://app.example.com/base/a?b=1#c");
  });

  it("opens a routed loopback URL at the endpoint's host and port when it has no url", () => {
    expect(terminalLinkTarget("http://127.0.0.1:3000/a", routed, base)).toBe("http://runner.test:3000/a");
  });

  it("reads the *.localhost and [::1] spellings as loopback", () => {
    expect(terminalLinkTarget("http://app.localhost:3000/", routed, base)).toBe("http://runner.test:3000/");
    expect(terminalLinkTarget("http://[::1]:3000/", routed, base)).toBe("http://runner.test:3000/");
    expect(terminalLinkTarget("http://[::1]:4000/", routed, base)).toBeNull();
  });

  it("is plain text for a loopback URL at a port nothing routes, the inspect line included", () => {
    expect(terminalLinkTarget("http://localhost:61010", routed, base)).toBeNull();
  });

  it("is plain text for a loopback URL once the run has no endpoints", () => {
    expect(terminalLinkTarget("http://localhost:3000/", [], base)).toBeNull();
  });

  it("opens an external URL as written", () => {
    expect(terminalLinkTarget("https://example.com/x?y=1", [], base)).toBe("https://example.com/x?y=1");
  });
});
