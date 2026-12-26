import { renderApiReference } from "@scalar/client-side-rendering";
import { normalize } from "@scalar/json-magic/helpers/normalize";
import { type ResourceContext, type ResourceInstance, type RuntimeResource } from "@telorun/sdk";
import { FastifyInstance, type FastifyRequest } from "fastify";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { normalizeMountPrefix } from "./mount-prefix.js";
import { finalizeDocument } from "./openapi-document.js";
import { installSpecServerUrlRewrite, specServerUrlIsPerRequest } from "./openapi-spec-servers.js";
import { documentForHost, hostRoutesOf } from "./host-routes.js";
import { requestHostOf } from "./request-host.js";

type HttpReferenceResource = RuntimeResource & {
  title?: string;
  theme?: string;
};

/** Scalar's browser bundle, staged from its npm release by the module's
 *  `sources:` block and shipped in the `assets` layer. It reads the page
 *  `renderApiReference` renders, so `@scalar/client-side-rendering` stays pinned
 *  to the version that release depends on (`tests/scalar-release.test.ts`). */
const BROWSER_BUNDLE = "./assets/scalar/standalone.js";
/** Where the page loads the bundle from, relative to the reference's prefix. */
const BUNDLE_ROUTE = "js/scalar.js";
/** The document download's filename, which Scalar's own plugin always sends. */
const DOWNLOAD_NAME = "spec";
const HIDDEN_FROM_DOCUMENT = { hide: true };

/** Whether the server this mount was attached to registered an OpenAPI document.
 *  The same test the reference renderer makes before it would fall back to
 *  serving nothing. */
function hasOpenApiDocument(app: FastifyInstance): boolean {
  return (
    app.hasPlugin("@fastify/swagger") &&
    typeof (app as unknown as { swagger?: unknown }).swagger === "function"
  );
}

function ignoresTrailingSlash(app: FastifyInstance): boolean {
  const config = app.initialConfig as {
    ignoreTrailingSlash?: boolean;
    routerOptions?: { ignoreTrailingSlash?: boolean };
  };
  return config.routerOptions?.ignoreTrailingSlash === true || config.ignoreTrailingSlash === true;
}

/**
 * The API reference: the server's OpenAPI document rendered as a browsable page,
 * plus the document itself at `<prefix>/openapi.json` and `<prefix>/openapi.yaml`.
 *
 * A mount rather than a fixed `/reference` route on the server, so the prefix is
 * the author's and the docs are one entry in `mounts:` — which is what lets a
 * `when:` leave them out of a production deployment. The document itself is still
 * the server's: `@fastify/swagger` collects a route's schema through an `onRoute`
 * hook in the encapsulation context it was registered in, so it has to be at the
 * root scope before any mount registers, and only the RENDERING can move here.
 *
 * The routes are registered here rather than through Scalar's Fastify plugin,
 * which reads the browser bundle from beside its own file — a location a bundled
 * controller does not have. The bundle is the module's own asset instead.
 */
class HttpReference implements ResourceInstance {
  private readonly title?: string;
  private readonly theme?: string;
  /** Where the bundle is on disk; it is streamed per request, never held. */
  private bundlePath?: string;

  constructor(
    resource: HttpReferenceResource,
    private readonly ctx: ResourceContext,
  ) {
    this.title = resource.title;
    this.theme = resource.theme;
  }

  async init() {
    const uri = await this.ctx.resolveControllerFile(BROWSER_BUNDLE);
    const file = fileURLToPath(uri);
    // A missing bundle fails here, not at the first request.
    try {
      if (!(await stat(file)).isFile()) throw new Error("not a file");
    } catch (error) {
      throw new Error(
        `Http.Reference cannot serve the API reference page: its browser bundle '${BROWSER_BUNDLE}' ` +
          `is unreadable at ${file} (${error instanceof Error ? error.message : String(error)}). ` +
          `Reinstall the http-server module.`,
      );
    }
    this.bundlePath = file;
  }

  register(app: FastifyInstance, prefix = ""): void {
    const routePrefix = normalizeMountPrefix(prefix);
    if (!hasOpenApiDocument(app)) {
      throw new Error(
        `Http.Reference mounted at '${routePrefix}' has nothing to render: the Http.Server ` +
          `it is mounted on declares no \`openapi:\` block, so no OpenAPI document is ` +
          `collected. Add one to the server:\n\n` +
          `  openapi:\n    info:\n      title: My API\n      version: 1.0.0`,
      );
    }
    const bundlePath = this.bundlePath;
    const title = this.title;
    if (bundlePath === undefined) {
      throw new Error(`Http.Reference mounted at '${routePrefix}' was registered before init().`);
    }
    // A reference mounted at the root serves `/openapi.json` rather than
    // `//openapi.json`.
    const base = routePrefix === "/" ? "" : routePrefix;
    if (specServerUrlIsPerRequest(app)) {
      installSpecServerUrlRewrite(app, `${base}/openapi.json`);
    }
    const configuration: Record<string, unknown> = { _integration: "fastify" };
    if (this.theme !== undefined) configuration.theme = this.theme;

    const withSwagger = app as unknown as { swagger(): Record<string, unknown> };
    const routes = hostRoutesOf(app);
    // The document lists exactly the routes the requesting host reaches.
    const document = (request: FastifyRequest) => {
      const collected = withSwagger.swagger();
      return documentForHost(
        finalizeDocument(collected, normalize(collected) as Record<string, unknown>),
        routes,
        requestHostOf(app, request),
      );
    };

    app.route({
      method: "GET",
      url: `${base}/openapi.json`,
      schema: HIDDEN_FROM_DOCUMENT,
      handler(request, reply) {
        return reply
          .header("Content-Type", "application/json")
          .header("Content-Disposition", `filename=${DOWNLOAD_NAME}.json`)
          .header("Access-Control-Allow-Origin", "*")
          .header("Access-Control-Allow-Methods", "*")
          .send(JSON.parse(JSON.stringify(document(request))));
      },
    });
    app.route({
      method: "GET",
      url: `${base}/openapi.yaml`,
      schema: HIDDEN_FROM_DOCUMENT,
      handler(request, reply) {
        return reply
          .header("Content-Type", "application/yaml")
          .header("Content-Disposition", `filename=${DOWNLOAD_NAME}.yaml`)
          .header("Access-Control-Allow-Origin", "*")
          .header("Access-Control-Allow-Methods", "*")
          .send(stringify(document(request)));
      },
    });
    if (base !== "" && !ignoresTrailingSlash(app)) {
      app.route({
        method: "GET",
        url: base,
        schema: HIDDEN_FROM_DOCUMENT,
        handler(request, reply) {
          const url = new URL(request.url, `${request.protocol}://${request.hostname}`);
          return reply.redirect(`${url.pathname}/`, 301);
        },
      });
    }
    app.route({
      method: "GET",
      url: `${base}/`,
      schema: HIDDEN_FROM_DOCUMENT,
      handler(request, reply) {
        const url = new URL(request.url, `${request.protocol}://${request.hostname}`);
        if (!url.pathname.endsWith("/")) {
          return reply.redirect(`${url.pathname}/`, 301);
        }
        // Escaped by the renderer, whichever of the two it is given.
        const pageTitle = title ?? (document(request) as { info?: { title?: string } }).info?.title;
        return reply
          .header("Content-Type", "text/html; charset=utf-8")
          // Relative, so the page works behind a proxy that rewrites the prefix.
          .send(renderApiReference({ cdn: BUNDLE_ROUTE, pageTitle, config: { ...configuration, url: "./openapi.json" } }));
      },
    });
    app.route({
      method: "GET",
      url: `${base}/${BUNDLE_ROUTE}`,
      schema: HIDDEN_FROM_DOCUMENT,
      // codeql[js/missing-rate-limiting] Serves one fixed file shipped with the module; the application limits requests with the mount's `guard:`.
      async handler(_request, reply) {
        const { size } = await stat(bundlePath);
        // Fastify destroys the stream when the client goes away, closing the file.
        return reply
          .header("Content-Type", "application/javascript; charset=utf-8")
          .header("Content-Length", size)
          .send(createReadStream(bundlePath));
      },
    });
  }
}

export async function create(
  resource: HttpReferenceResource,
  ctx: ResourceContext,
): Promise<ResourceInstance> {
  return new HttpReference(resource, ctx);
}
