import { HOST_CLOCK } from "@telorun/sdk";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { HttpClientController } from "../src/index.js";

const servers: Server[] = [];
afterEach(() => Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))));

/** An origin recording the path of every request it served. */
async function origin() {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? "");
    response.writeHead(200).end("ok");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { host: `127.0.0.1:${(server.address() as { port: number }).port}`, paths };
}

const ignore = () => {};
const ctx = {
  log: { warn: ignore, info: ignore, debug: ignore, enabled: () => false },
  clock: HOST_CLOCK,
  expandValue: (value: unknown) => value,
  resolveRef: (ref: unknown) => ref,
};

describe("a request url joined to the client's baseUrl", () => {
  it("reaches the path with exactly one slash between them, and an http(s) url as written", async () => {
    const { host, paths } = await origin();
    const cases: Array<[string, string]> = [
      [`http://${host}`, "/a"],
      [`http://${host}/`, "/a"],
      [`http://${host}/api`, "users"],
      [`http://${host}/api/`, ""],
      [`http://${host}/elsewhere`, `HTTP://${host}/y`],
      [`http://${host}`, "httpbin/x"],
    ];
    for (const [baseUrl, url] of cases) {
      const client = await HttpClientController.create({ metadata: { name: "client" }, baseUrl } as never, ctx as never);
      await client.send({ url, responseType: "text" });
    }
    expect(paths).toEqual(["/a", "/a", "/api/users", "/api/", "/y", "/httpbin/x"]);
  });
});
