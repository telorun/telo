import { once } from "node:events";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { egressFetch } from "../src/index.js";

let server: http.Server;
let port: number;
let connections: number;

beforeEach(async () => {
  connections = 0;
  server = http.createServer((_req, res) => res.end("served"));
  server.on("connection", () => connections++);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = (server.address() as AddressInfo).port;
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
});

describe("egressFetch", () => {
  it("follows the TELO_EGRESS in force at each call", async () => {
    const env: Record<string, string> = {};
    const fetched = egressFetch(() => env);
    const url = `http://127.0.0.1:${port}/`;
    expect(await (await fetched(url)).text()).toBe("served");
    const before = connections;

    env.TELO_EGRESS = "Public-Only";
    await expect(fetched(url)).rejects.toMatchObject({
      name: "EgressDeniedError",
      host: "127.0.0.1",
      address: "127.0.0.1",
      message: expect.stringContaining("TELO_EGRESS=public-only"),
    });
    expect(connections).toBe(before);
  });

  it.each(["[::ffff:169.254.169.254]", "[64:ff9b::a9fe:a9fe]", "[::7f00:1]", "2852039166", "app.localhost"])(
    "refuses %s under public-only",
    async (host) => {
      await expect(egressFetch(() => ({ TELO_EGRESS: "public-only" }))(`http://${host}/`)).rejects.toMatchObject({
        name: "EgressDeniedError",
      });
    },
  );
});
