import { describe, expect, it } from "vitest";

import { openUrlPort } from "../src/index.js";

describe("openUrlPort", () => {
  it.each([
    ["http://localhost:8080/a?b#c", 8080],
    ["http://localhost.:8080", 8080],
    ["http://admin.localhost:8080", 8080],
    ["http://127.0.0.1:8080", 8080],
    ["http://127.9.8.7:8080", 8080],
    ["http://[::1]:8080", 8080],
    ["http://0.0.0.0:8080", 8080],
    ["http://[::]:8080", 8080],
    ["http://localhost", 80],
    ["https://localhost", 443],
  ])("%s names port %i", (url, port) => {
    expect(openUrlPort(new URL(url))).toBe(port);
  });

  it.each(["https://acme.test:8080", "http://localhost.acme.test:8080", "http://notlocalhost:8080", "http://192.168.1.4:8080"])(
    "%s is another machine",
    (url) => {
      expect(openUrlPort(new URL(url))).toBeUndefined();
    },
  );
});
