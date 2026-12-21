import { InvokeError, RuntimeError, type InvokeContext, type PreparedDeclaration, type ResourceContext } from "@telorun/sdk";
import { BoundedCache } from "./bounded-cache.js";
import { buildLabel, readCatalog, standInsOf, type Catalog } from "./site-catalog.js";
import { definitionDigest, siteDocument, type Issue, type SiteDefinition } from "./site-definition.js";
import { inTransaction } from "./site-store-guard.js";
import type { CrawlSiteStore } from "./site-store-contract.js";

export const ERR_CRAWL_CATALOG_UNAVAILABLE = "ERR_CRAWL_CATALOG_UNAVAILABLE";
export const ERR_CRAWL_SITE_INVALID = "ERR_CRAWL_SITE_INVALID";

/** Verdicts a registry remembers, by definition and catalog. */
const VERDICT_LIMIT = 1024;

/** A definition prepared against one catalog: its issues, and with none the declaration, until released. */
export interface PreparedDefinition {
  issues: Issue[];
  declaration?: PreparedDeclaration;
}

/**
 * Judges saved site definitions for one registry, as a worker of each live
 * build of its crawler would: the definition rendered as a `Crawl.Site`
 * document, its crawler and key slots filled by stand-ins from a catalog, and
 * prepared through the registry's own context.
 */
export class SiteJudge {
  private readonly verdicts = new BoundedCache<string, Issue[]>(VERDICT_LIMIT);

  constructor(
    private readonly ctx: ResourceContext,
    private readonly describe: string,
    private readonly registryName: string,
    private readonly store: CrawlSiteStore,
    /** This process's own crawler's catalog, when it runs one. */
    private readonly own: () => Catalog | undefined,
  ) {
    if (typeof ctx.prepareDeclaration !== "function") {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `${describe}: this runtime cannot check a site saved at run time; run it on a telo that offers ctx.prepareDeclaration.`,
      );
    }
  }

  /** Prepares the definition against `catalog`; the caller releases the declaration. */
  async prepare(definition: SiteDefinition, catalog: Catalog): Promise<PreparedDefinition> {
    const { standIns, issues } = standInsOf(definition, catalog);
    const result = await this.ctx.prepareDeclaration!(siteDocument(definition), { standIns });
    for (const finding of result.diagnostics) {
      if (finding.severity !== "error") continue;
      const pointer = finding.pointer ?? "";
      // What crawl writes itself is never the author's mistake.
      if (pointer === "/kind" || pointer === "/crawler" || pointer.startsWith("/crawler/")) {
        throw new RuntimeError("ERR_FATAL", `${this.describe}: a saved site's document was refused at ${pointer}: ${finding.message}`);
      }
      issues.push({ pointer, code: finding.code, message: finding.message });
    }
    if (issues.length === 0 && result.declaration) return { issues, declaration: result.declaration };
    await result.declaration?.release();
    return { issues };
  }

  /** The definition's issues against one catalog, remembered by both digests. */
  async judge(definition: SiteDefinition, catalog: Catalog, digest = definitionDigest(definition)): Promise<Issue[]> {
    const key = `${digest}/${catalog.digest}`;
    const known = this.verdicts.get(key);
    if (known) return known;
    const prepared = await this.prepare(definition, catalog);
    await prepared.declaration?.release();
    this.verdicts.set(key, prepared.issues);
    return prepared.issues;
  }

  /**
   * The catalogs a verdict is judged against: every live one plus this process's
   * own; with none of them, the latest published. Undefined when none was ever
   * published; a catalog of another format is `ERR_CRAWL_CATALOG_UNAVAILABLE`.
   */
  async catalogs(invokeCtx?: InvokeContext): Promise<Catalog[] | undefined> {
    const { live, latest } = await inTransaction(
      this.store,
      async (tx) => {
        const live = await tx.liveCatalogs({ crawler: this.registryName });
        return { live, latest: live.length === 0 ? await tx.latestCatalog({ crawler: this.registryName }) : undefined };
      },
      invokeCtx,
    );
    const own = this.own();
    const chosen: Catalog[] = own ? [own] : [];
    for (const stored of live.length > 0 ? live : latest ? [latest] : []) {
      if (chosen.some((catalog) => catalog.digest === stored.digest)) continue;
      const catalog = readCatalog(stored);
      if (!catalog) {
        throw new InvokeError(
          ERR_CRAWL_CATALOG_UNAVAILABLE,
          `${this.describe}: the crawler '${this.registryName}' runs a newer crawl, whose catalog this one cannot read; upgrade this application's crawl module.`,
          { crawler: this.registryName, reason: "unreadable" },
        );
      }
      chosen.push(catalog);
    }
    return chosen.length > 0 ? chosen : undefined;
  }

  /** `ERR_CRAWL_CATALOG_UNAVAILABLE` for a crawler that never published a catalog. */
  unavailable(): InvokeError {
    return new InvokeError(
      ERR_CRAWL_CATALOG_UNAVAILABLE,
      `${this.describe}: no crawler named '${this.registryName}' has run against this store, so the site cannot be checked. ` +
        "Start the crawler application, then save again.",
      { crawler: this.registryName, reason: "none" },
    );
  }

  /**
   * The issues of the first of `catalogs` that refuses the definition, each
   * message naming that build; none when every one prepares it.
   */
  async verdict(definition: SiteDefinition, catalogs: readonly Catalog[]): Promise<Issue[]> {
    const digest = definitionDigest(definition);
    for (const catalog of catalogs) {
      const issues = await this.judge(definition, catalog, digest);
      if (issues.length > 0) return issues.map((issue) => ({ ...issue, message: `(${buildLabel(catalog)}) ${issue.message}` }));
    }
    return [];
  }
}
