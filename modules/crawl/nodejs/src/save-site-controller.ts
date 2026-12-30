import { InvokeError, integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { newPublicId } from "./crawl-identity.js";
import { definitionDigest, definitionOf, storedDefinition, type Issue, type SiteDefinition } from "./site-definition.js";
import { ERR_CRAWL_SITE_INVALID } from "./site-judge.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { refusalError, type Refusal } from "./site-runs.js";
import { inTransaction, RolledBack, storeUnavailable } from "./site-store-guard.js";
import type { Actor, JsonValue, SiteStoreTransaction } from "./site-store-contract.js";

/** Attempts at the write when another writer changed the row in between. */
const WRITE_ATTEMPTS = 5;

interface SaveSiteManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface SaveSiteInputs {
  actor: Actor;
  site: unknown;
  expectedRevision?: unknown;
}

/** The issues as a `SaveSite` input names them: each pointer under `/site`. */
export function inputIssues(issues: readonly Issue[]): Issue[] {
  return issues.map((issue) => ({ ...issue, pointer: `/site${issue.pointer}` }));
}

/** `ERR_CRAWL_SITE_INVALID` for a definition named `name`, its issues pointed into the input. */
export function siteInvalid(registry: SiteRegistry, name: string, issues: readonly Issue[], use = "saved"): InvokeError {
  return inputRefusal(registry, name, inputIssues(issues), use);
}

/** `ERR_CRAWL_SITE_INVALID` for issues already pointed into the input. */
export function inputRefusal(registry: SiteRegistry, name: string, pointed: readonly Issue[], use: string): InvokeError {
  return new InvokeError(
    ERR_CRAWL_SITE_INVALID,
    `${registry.describe}: site '${name}' cannot be ${use}: ${pointed.map((issue) => `${issue.pointer} ${issue.code}: ${issue.message}`).join("; ")}`,
    { name, issues: [...pointed] },
  );
}

/** What a save answers. */
export interface SavedRevision {
  site: string;
  revision: number;
  changed: boolean;
}

/**
 * Writes `definition` as the site's next revision, never active by itself: with
 * no `expected` only a new site is created; with it, only while the site's latest
 * revision is still `expected`. A definition equal to the latest revision's
 * writes nothing. `settle` runs in the same transaction once the revision is
 * written; when it answers false nothing is written and the answer is undefined.
 * A refusal is thrown as its code.
 */
export async function storeRevision(
  registry: SiteRegistry,
  definition: SiteDefinition,
  actor: Actor,
  expected: number | undefined,
  invokeCtx?: InvokeContext,
  settle?: (tx: SiteStoreTransaction, saved: SavedRevision) => Promise<boolean>,
): Promise<SavedRevision | undefined> {
  const name = definition.name;
  const digest = definitionDigest(definition);
  const document = definition as unknown as JsonValue;
  const crawler = registry.registryName;
  const settled = async (tx: SiteStoreTransaction, saved: SavedRevision): Promise<SavedRevision> => {
    if (settle && !(await settle(tx, saved))) throw new RolledBack({ unsettled: true });
    return saved;
  };
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const answer = await inTransaction(
      registry.sites,
      async (tx): Promise<SavedRevision | { refusal: Refusal } | { unsettled: true } | undefined> => {
        const row = await tx.site({ crawler, name, lock: true });
        if (row?.declared && registry.declaredSite(name)) return { refusal: { code: "ERR_CRAWL_SITE_READ_ONLY", data: { name } } };
        if (expected === undefined) {
          if (row) {
            return { refusal: { code: "ERR_CRAWL_REVISION_CONFLICT", data: { name, expected: null, latest: row.latestRevision } } };
          }
          const site = await tx.insertSite({ crawler, id: newPublicId("sit_"), name, enabled: true, actor });
          if (!site) throw new RolledBack(undefined);
          await writeRevision(tx, registry, site.id, 0, digest, document, actor);
          return settled(tx, { site: site.id, revision: 1, changed: true });
        }
        if (!row) return { refusal: { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } } };
        if (row.latestRevision !== expected) {
          return { refusal: { code: "ERR_CRAWL_REVISION_CONFLICT", data: { name, expected, latest: row.latestRevision } } };
        }
        if (expected > 0) {
          const [latest] = await tx.revisions({ crawler, site: row.id, revisions: [expected], limit: 1 });
          if (latest && definitionDigest(storedDefinition(latest.document)) === digest) return settled(tx, { site: row.id, revision: expected, changed: false });
        }
        await writeRevision(tx, registry, row.id, expected, digest, document, actor);
        return settled(tx, { site: row.id, revision: expected + 1, changed: true });
      },
      invokeCtx,
    );
    if (answer && "refusal" in answer) throw refusalError(registry, answer.refusal);
    if (answer && "unsettled" in answer) return undefined;
    if (answer) return answer;
  }
  throw storeUnavailable(
    `${registry.describe}: site '${name}' changed under ${WRITE_ATTEMPTS} attempts in a row to save it.`,
    "unreachable",
  );
}

/** Writes the revision after `latest` and moves the site's latest to it, in the caller's transaction. */
async function writeRevision(
  tx: SiteStoreTransaction,
  registry: SiteRegistry,
  site: string,
  latest: number,
  digest: string,
  document: JsonValue,
  actor: Actor,
): Promise<void> {
  const crawler = registry.registryName;
  const revision = latest + 1;
  const inserted = await tx.insertRevision({ crawler, site, revision, digest, document, actor });
  if (!inserted) throw new RolledBack(undefined);
  const moved = await tx.updateSite({ crawler, id: site, expect: { latestRevision: latest }, set: { latestRevision: revision }, actor });
  if (!moved) throw new RolledBack(undefined);
}

/**
 * Saves a site definition as a new revision, judged first against every live
 * build of the crawler. Without `expectedRevision` it only creates; with it, it
 * replaces the latest revision only while that is still the latest. A definition
 * equal to the latest revision's writes nothing.
 */
class SaveSite implements ResourceInstance<SaveSiteInputs, SavedRevision> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: SaveSiteInputs, invokeCtx?: InvokeContext): Promise<SavedRevision> {
    const registry = this.registry;
    const definition = definitionOf(inputs.site);
    const catalogs = await registry.judge.catalogs(invokeCtx);
    if (!catalogs) throw registry.judge.unavailable();
    const issues = await registry.judge.verdict(definition, catalogs);
    if (issues.length > 0) throw siteInvalid(registry, definition.name, issues);
    // Without a settle step a store answer is always a revision.
    return (await storeRevision(registry, definition, inputs.actor, integerInput(inputs.expectedRevision), invokeCtx))!;
  }
}

/** Crawl.SaveSite. */
export async function create(resource: SaveSiteManifest, ctx: ResourceContext): Promise<SaveSite> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new SaveSite(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
