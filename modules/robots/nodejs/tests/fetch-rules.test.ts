import { defaultClient, HttpClientController } from "@telorun/http-client";
import { HOST_CLOCK } from "@telorun/sdk";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { fetchRules } from "../src/fetch-rules.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

const ignore = () => {};
const ctx = {
  log: { warn: ignore, info: ignore, debug: ignore, enabled: () => false },
  clock: HOST_CLOCK,
  expandValue: (value: unknown) => value,
};

describe("fetchRules answered 401", () => {
  it("asks the credential once more with forceRefresh and reads the file it then gets", async () => {
    const served: (string | undefined)[] = [];
    server = createServer((request, response) => {
      served.push(request.headers.authorization);
      if (request.headers.authorization !== "Bearer fresh") return response.writeHead(401).end();
      response.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nDisallow: /private/\n");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const site = `http://127.0.0.1:${(server.address() as { port: number }).port}/some/page`;
    const asked: boolean[] = [];
    const credential = async (inputs: Record<string, unknown>) => {
      asked.push(inputs.forceRefresh as boolean);
      return { headers: { authorization: inputs.forceRefresh ? "Bearer fresh" : "Bearer stale" } };
    };

    // A credential goes only to the origins its client names.
    const client = await HttpClientController.create({ baseUrl: site }, ctx as never);
    const rules = await fetchRules(client, { url: site, userAgent: "AcmeBot" }, { credential });

    expect(rules.availability).toBe("available");
    expect(rules.groups.map((group) => group.disallow)).toEqual([["/private/"]]);
    expect(asked).toEqual([false, true]);
    expect(served).toEqual(["Bearer stale", "Bearer fresh"]);
  });
});

describe("fetchRules whose connection is dropped", () => {
  it("reads the file as unreachable", async () => {
    server = createServer((request) => request.socket.destroy());
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const site = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;

    const rules = await fetchRules(defaultClient(ctx as never), { url: site, userAgent: "AcmeBot" });

    expect(rules.availability).toBe("unreachable");
  });
});
