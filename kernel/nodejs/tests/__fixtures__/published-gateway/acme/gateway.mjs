import { createServer } from "node:http";
import { getRefIdentity } from "@telorun/sdk";

class TokenVerifying {
  #token;

  constructor({ issuer, token }) {
    this.issuer = issuer;
    this.#token = token;
  }

  snapshot() {
    return { issuer: this.issuer };
  }

  async invoke({ token }) {
    return { accepted: token === this.#token };
  }
}

export const TokenVerifier = {
  async create(resource) {
    return new TokenVerifying(resource);
  },
};

export const Gateway = {
  async create({ routes }, ctx) {
    /** Answers a refused request with who to sign in with, read when it is refused. */
    const answer = async (request, response) => {
      const { verifier } = routes.find(({ path }) => path === request.url);
      const { kind, name } = getRefIdentity(verifier);
      const token = request.headers.authorization ?? "";
      const { accepted } = await ctx.invokeResolved(kind, name, verifier, { token }, ctx.rootContext());
      response.writeHead(accepted ? 200 : 401, accepted ? {} : { "www-authenticate": verifier.snapshot().issuer });
      response.end();
    };
    return {
      run: () =>
        ctx.effect("serve", async () => {
          const server = createServer((request, response) => {
            answer(request, response).catch((error) => {
              response.writeHead(500);
              response.end(String(error));
            });
          });
          await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
          ctx.stdout.write(`http://127.0.0.1:${server.address().port}`);
          return { result: undefined, inverse: () => new Promise((resolve) => server.close(resolve)) };
        }),
    };
  },
};
