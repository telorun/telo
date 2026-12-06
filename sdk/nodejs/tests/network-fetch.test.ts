import { celDurationFromNanos } from "../src/cel-value-identity.js";
import { describe, expect, it } from "vitest";
import { ERR_NETWORK_TIMEOUT, ERR_NETWORK_UNREACHABLE, fetchOrThrow } from "../src/network-fetch.js";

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
