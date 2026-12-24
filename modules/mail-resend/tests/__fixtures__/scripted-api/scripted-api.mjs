import http from "node:http";

class ScriptedEndpoint {
  requests = [];
  keys = [];

  constructor(resource, ctx) {
    this.resource = resource;
    this.ctx = ctx;
  }

  init() {
    return this.ctx.effect("scripted endpoint", async () => {
      const server = http.createServer((request, response) => {
        request.resume().on("end", () => {
          this.keys.push(request.headers["idempotency-key"] ?? "");
          const treatment = this.requests.shift();
          if (treatment === "drop") request.socket.destroy();
          else if (treatment === "redirect") response.writeHead(303, { location: "/followed" }).end();
          else if (treatment === "limit") response.writeHead(429, { "content-type": "application/json" }).end("{}");
          else if (treatment !== "hang") {
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(this.resource.answer));
          }
        });
      });
      await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
      await this.ctx.setStatus({ url: `http://127.0.0.1:${server.address().port}` });
      return {
        result: undefined,
        inverse: () =>
          new Promise((resolve) => {
            server.close(resolve);
            server.closeAllConnections();
          }),
      };
    });
  }

  provide() {
    return {};
  }
}

const isEndpoint = (value) => value instanceof ScriptedEndpoint;
const endpointOf = (resource, ctx) => ctx.resolveRef(resource.endpoint, isEndpoint, () => "'endpoint'", "ScriptedApi.Endpoint");

export const Endpoint = { create: async (resource, ctx) => new ScriptedEndpoint(resource, ctx) };

export const Script = {
  create: async (resource, ctx) => ({
    async invoke({ requests }) {
      Object.assign(endpointOf(resource, ctx), { requests: [...requests], keys: [] });
      return null;
    },
  }),
};

export const Received = {
  create: async (resource, ctx) => ({
    async invoke() {
      return { keys: [...endpointOf(resource, ctx).keys] };
    },
  }),
};
