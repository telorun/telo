import { celDurationFromNanos } from "../src/cel-value-identity.js";
import { describe, expect, it } from "vitest";
import {
  ERR_NETWORK_CONNECTION_LOST,
  ERR_NETWORK_TIMEOUT,
  ERR_NETWORK_UNREACHABLE,
  fetchOrThrow,
  networkFailure,
} from "../src/network-fetch.js";

function failing(code: string): typeof fetch {
  return (async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
  }) as unknown as typeof fetch;
}

describe("fetchOrThrow reason", () => {
  const cases: Array<[string, string]> = [
    ["ENOTFOUND", "name-resolution"],
    ["EAI_AGAIN", "name-resolution"],
    ["ECONNREFUSED", "connection-refused"],
    ["ECONNRESET", "connection-reset"],
    ["EPIPE", "connection-reset"],
    ["UND_ERR_SOCKET", "connection-reset"],
    ["EHOSTUNREACH", "host-unreachable"],
    ["ENETUNREACH", "host-unreachable"],
    ["ETIMEDOUT", "connect-timeout"],
    ["UND_ERR_CONNECT_TIMEOUT", "connect-timeout"],
    ["CERT_HAS_EXPIRED", "tls"],
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls"],
    ["EPROTO", "tls"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"],
    ["ERR_SSL_WRONG_VERSION_NUMBER", "tls"],
    ["EACCES", "other"],
  ];

  it.each(cases)("%s is %s", async (code, reason) => {
    const original = globalThis.fetch;
    globalThis.fetch = failing(code);
    try {
      const err = await fetchOrThrow("http://acme.example:8080/x", undefined, { operation: "Probe" }).catch(
        (e) => e,
      );
      expect(err.code).toBe(ERR_NETWORK_UNREACHABLE);
      expect(err.data).toMatchObject({ reason, cause: code, host: "acme.example", port: 8080 });
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("fetchOrThrow timeout", () => {
  it("raises a signal's TimeoutError as ERR_NETWORK_TIMEOUT", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as unknown as typeof fetch;
    try {
      const err = await fetchOrThrow("http://acme.example:8080/x", undefined, {
        operation: "Probe",
        timeoutMs: 1500,
      }).catch((e) => e);
      expect(err.code).toBe(ERR_NETWORK_TIMEOUT);
      expect(err.data).toMatchObject({ url: "http://acme.example:8080/x", host: "acme.example", port: 8080 });
      expect(err.data.timeout).toEqual(celDurationFromNanos(1_500_000_000n));
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("networkFailure", () => {
  const url = "https://acme.example:8443/x";
  /** A `fetch` failure over the error a runtime raises for the moment it describes. */
  const during = (facts: { code?: string; syscall?: string; errors?: object[] }) =>
    new TypeError("fetch failed", { cause: Object.assign(new Error(facts.code ?? "bad port"), facts) });

  it.each<[string, Parameters<typeof during>[0]]>([
    ["resolving the name", { code: "ENOTFOUND", syscall: "getaddrinfo" }],
    ["a refused connection", { code: "ECONNREFUSED", syscall: "connect" }],
    ["a refused connection reported without its syscall", { code: "ECONNREFUSED" }],
    ["a reset while connecting", { code: "ECONNRESET", syscall: "connect" }],
    ["every address of a name refusing", { code: "ECONNREFUSED", errors: [{ code: "ECONNREFUSED", syscall: "connect" }, { code: "ENETUNREACH", syscall: "connect" }] }],
    ["a connection taking too long", { code: "UND_ERR_CONNECT_TIMEOUT" }],
    ["the client's check of the certificate", { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }],
    ["the client's check of the server's name", { code: "ERR_TLS_CERT_ALTNAME_INVALID" }],
  ])("%s proves that nothing was sent", (_, facts) => {
    const err = networkFailure(during(facts), url, { operation: "Probe" });
    expect(err.code).toBe(ERR_NETWORK_UNREACHABLE);
    expect(err.data).toMatchObject({ operation: "Probe", url, host: "acme.example", port: 8443, cause: facts.code });
  });

  it.each<[string, Parameters<typeof during>[0], string]>([
    ["a reset read", { code: "ECONNRESET", syscall: "read" }, "connection-reset"],
    ["a refused read", { code: "ECONNREFUSED", syscall: "read" }, "connection-refused"],
    ["a timed-out read", { code: "ETIMEDOUT", syscall: "read" }, "connect-timeout"],
    ["a broken write", { code: "EPIPE", syscall: "write" }, "connection-reset"],
    ["a socket the peer closed", { code: "UND_ERR_SOCKET" }, "connection-reset"],
    ["a reset handshake", { code: "ECONNRESET" }, "connection-reset"],
    ["an alert refusing the client", { code: "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED" }, "tls"],
    ["a failure nothing places", {}, "other"],
  ])("%s does not", (_, facts, reason) => {
    const err = networkFailure(during(facts), url, { operation: "Probe" });
    expect(err.code).toBe(ERR_NETWORK_CONNECTION_LOST);
    expect(err.data).toMatchObject({ reason });
  });

  it("never says so of a call part of which may have been sent", () => {
    const refused = during({ code: "ECONNREFUSED", syscall: "connect" });
    const err = networkFailure(refused, url, { operation: "Probe", mayHaveBeenSent: true });
    expect(err.code).toBe(ERR_NETWORK_CONNECTION_LOST);
    expect(err.data).toMatchObject({ reason: "connection-refused" });
  });
});
