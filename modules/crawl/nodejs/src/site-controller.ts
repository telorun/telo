import {
  RuntimeError,
  getRefIdentity,
  resolveInvocableDispatcher,
  toPlainJson,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { isExtraction, type Extraction } from "@telorun/codec";
import { isHttpClient } from "@telorun/http-client";
import { takesCredential } from "./client-origins.js";
import { isCrawler, type Crawler } from "./crawler-controller.js";
import { handlerRecord } from "./site-catalog.js";
import { extractionParts, resultDigest } from "./result-digest.js";
import { SiteConfiguration, type PageTypeTarget, type SiteManifest } from "./site-configuration.js";

interface DeclaredSiteManifest extends SiteManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

export const ERR_CRAWL_CREDENTIAL_ORIGINS_MISSING = "ERR_CRAWL_CREDENTIAL_ORIGINS_MISSING";

const isObject = (value: unknown): value is object => !!value && typeof value === "object";
const written = (value: unknown) => value !== undefined && value !== null;

/** A reference as the result digest reads it: the kind and name of what it names. */
function targetText(instance: object | undefined): string | undefined {
  if (!instance) return undefined;
  const identity = getRefIdentity(instance);
  return identity ? `${identity.kind}/${identity.name}` : "anonymous";
}

/**
 * One `Crawl.Site` declared in a manifest: its configuration as a run works it,
 * registered with its crawler while it lives. Its handlers and extractions are
 * resolved at `init()`, once the resources they name exist.
 */
class Site extends SiteConfiguration implements ResourceInstance {
  constructor(
    private readonly siteDescribe: string,
    private readonly resource: DeclaredSiteManifest,
    private readonly ctx: ResourceContext,
    private readonly crawler: Crawler,
  ) {
    super(siteDescribe, resource, (value, bindings) => ctx.expandValue(value, bindings));
  }

  init() {
    return this.ctx.effect("site registration", async () => {
      this.prepare();
      return { result: undefined, inverse: this.crawler.registerSite(this, this.siteDescribe) };
    });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  /** The contract of the reference at `pageTypes[index]`'s `key`, as `telo check` reads it. */
  private contractOf(index: number, key: "extract" | "handler") {
    if (typeof this.ctx.resolveContract !== "function") {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `${this.siteDescribe}: this runtime cannot read the contracts of a page type's '${key}'; run it on a telo that offers ctx.resolveContract.`,
      );
    }
    return this.ctx.resolveContract(`/pageTypes/${index}/${key}`);
  }

  /** Reads an extraction's fields as the output contract of the kind at `pageTypes[index].extract` types them. */
  private typedFields(index: number): PageTypeTarget["typedFields"] {
    const { outputType } = this.contractOf(index, "extract");
    if (!outputType) return undefined;
    return (fields) => (this.ctx.readPlainEncoded({ fields }, outputType) as { fields: Record<string, unknown> }).fields;
  }

  private prepare(): void {
    const digestTypes: Record<string, unknown>[] = [];
    const targetOf = (index: number, written: NonNullable<SiteManifest["pageTypes"]>[number]): PageTypeTarget => {
      const at = `${this.siteDescribe}: 'pageTypes[${index}]`;
      let target: PageTypeTarget = {};
      let extraction: Extraction | undefined;
      let handler: object | undefined;
      if (written.extract !== undefined && written.extract !== null) {
        extraction = this.ctx.resolveRef(written.extract, isExtraction, () => `${at}.extract'`, "Codec.Extraction");
        target = { extraction, typedFields: this.typedFields(index) };
      }
      if (written.handler !== undefined && written.handler !== null) {
        handler = this.ctx.resolveRef(written.handler, (v): v is object => !!v && typeof v === "object", () => `${at}.handler'`, "Telo.Operation");
        target = {
          ...target,
          handlerName: getRefIdentity(handler)?.name ?? `pageTypes[${index}].handler`,
          handle: resolveInvocableDispatcher(written.handler, this.ctx, () => `${at}.handler'`),
          takesRecord: handlerRecord(this.contractOf(index, "handler")) !== null,
        };
      }
      digestTypes.push({
        ...this.pageTypeDigestParts(written),
        ...(extraction ? extractionParts(extraction, toPlainJson(extraction.settings())) : {}),
        handler: extraction || handler ? targetText(handler) : undefined,
      });
      return target;
    };
    // The page types resolve first, so the digest reads what they resolved to.
    this.withPageTypes(targetOf, () => "");
    const { links, credential, client } = this.resource;
    const slot = (name: string) => () => `${this.siteDescribe}: '${name}'`;
    let filterTarget: object | undefined;
    let filter;
    if (written(links?.filter)) {
      filterTarget = this.ctx.resolveRef(links!.filter, isObject, slot("links.filter"), "Telo.Operation");
      filter = { id: `ref:${targetText(filterTarget)}`, call: resolveInvocableDispatcher(links!.filter, this.ctx, slot("links.filter")) };
    }
    const credentialTarget = written(credential)
      ? this.ctx.resolveRef(credential, isObject, slot("credential"), "Http.Credential")
      : undefined;
    const clientTarget = written(client) ? this.ctx.resolveRef(client, isHttpClient, slot("client"), "Http.Client") : undefined;
    if (credentialTarget && !takesCredential(clientTarget ?? this.crawler.fetchClient().client)) {
      throw new RuntimeError(
        ERR_CRAWL_CREDENTIAL_ORIGINS_MISSING,
        `${this.siteDescribe}: its credential would be sent through ${clientTarget ? "its client" : "the crawler's default client"}, which names no origin to send it to. ` +
          "Give that client a baseUrl or credentialOrigins.",
      );
    }
    const { render } = this.resource;
    let renderTarget: object | undefined;
    if (written(render)) {
      renderTarget = this.ctx.resolveRef(render!.renderer, isObject, slot("render.renderer"), "Telo.Operation");
      this.withRendering(resolveInvocableDispatcher(render!.renderer, this.ctx, slot("render.renderer")));
    }
    this.withRouting(
      {
        client: clientTarget,
        clientName: clientTarget ? (getRefIdentity(clientTarget)?.name ?? "client") : undefined,
        key: undefined,
        credential: credentialTarget ? resolveInvocableDispatcher(credential, this.ctx, slot("credential")) : undefined,
      },
      filter,
    );
    // `client` stays out: changing a site's route refetches nothing.
    this.digest = resultDigest({
      scope: toPlainJson(this.resource.scope ?? {}),
      links: { selector: this.linkSelector, follow: this.followText(), filter: targetText(filterTarget), inputs: this.filterInputs },
      credential: targetText(credentialTarget),
      pageTypes: digestTypes,
      render: renderTarget ? { renderer: targetText(renderTarget), urls: render!.urls } : undefined,
    });
  }
}

/** Crawl.Site. */
export async function create(resource: DeclaredSiteManifest, ctx: ResourceContext): Promise<Site> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const crawler = ctx.resolveRef(resource.crawler, isCrawler, () => `${describe}: 'crawler'`, "Crawl.Crawler");
  return new Site(describe, resource, ctx, crawler);
}
