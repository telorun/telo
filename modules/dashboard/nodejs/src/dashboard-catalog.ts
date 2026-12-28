import { timestampNanos, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { prepareElements, type AssetFile, type PreparedElements } from "@telorun/ui";
import { callerIssues, type CallerIssues } from "./caller-issues.js";
import type { CatalogKey, CatalogSection } from "./catalog-keys.js";
import { readPalette, type Palette } from "./catalog-palette.js";
import { actorOf, type Principal } from "./dashboard-actor.js";
import { DashboardPermission, type JudgedDashboard } from "./dashboard-permission.js";
import { dashboardNotDrawable, dashboardNotFound, versionNotFound } from "./dashboard-refusals.js";
import { declaredDashboards, type DeclaredDashboard } from "./declared-dashboards.js";
import type { DeclaredPart } from "./declared-parts.js";
import { DocumentJudge, type PreparedDocument } from "./document-judge.js";
import { isMapping } from "./document-text.js";
import { askGuarded } from "./guarded-ask.js";
import { pointerOf, valueAt } from "./json-pointer.js";
import { acceptedDocument, type MeasuredDocument } from "./measured-document.js";
import { OpenDashboard, type DashboardSource } from "./open-dashboard.js";
import { drawingAssets } from "./page-panels.js";
import { parametersOf } from "./parameter-values.js";
import { PreparedCache, type Lease } from "./prepared-cache.js";
import { isDashboardStore, type DashboardStore, type StoredDashboard, type StoredVersion } from "./store-contract.js";

const PREPARED_LIMIT = 64;

/**
 * A catalog as whatever draws or serves dashboards reads it: the one entry to
 * a dashboard, declared or saved, with permission asked and the document
 * prepared. Recognised by its methods (`isDashboardCatalog`).
 */
export interface DashboardCatalog {
  /** Tells its dashboards from those of every other catalog of the application, the same in each replica. */
  readonly id: string;
  /** Asks `dashboards.view` on the dashboard as it stands now, and answers it in one version: a saved one's current unless `version` names another. */
  open(request: { dashboard: string; version?: number; principal: Principal }, invokeCtx?: InvokeContext): Promise<OpenDashboard>;
  /** Opens a document stored nowhere, for a preview, asking `dashboards.edit` as for a new dashboard of the caller's own. */
  openDraft(request: { document: string; principal: Principal }, invokeCtx?: InvokeContext): Promise<OpenDashboard>;
  /** What the caller may build a dashboard from: the kinds a document may hold, and the entries it may name. */
  palette(principal: Principal, invokeCtx?: InvokeContext): Promise<Palette>;
  /** Whether the caller may change a dashboard, or create one of their own where none is named. Never so of a declared one, nor without a store. */
  mayEdit(request: { dashboard?: string; principal: Principal }, invokeCtx?: InvokeContext): Promise<boolean>;
  /** Every file a page needs for what the catalog lists and its declared dashboards use: composites, marks, charts and shapes. */
  assets(): Promise<AssetFile[]>;
}

const CONTRACT = ["open", "openDraft", "palette", "mayEdit", "assets"] as const;

export const isDashboardCatalog = (value: unknown): value is DashboardCatalog =>
  CONTRACT.every((method) => typeof (value as Partial<DashboardCatalog> | null)?.[method] === "function");

export interface CatalogResource extends Partial<Record<CatalogSection, Record<string, unknown> | null>> {
  kind: string;
  metadata: { name: string; module?: string };
  dashboards?: unknown[] | null;
  store?: unknown;
  policy?: unknown;
}

/** A dashboard as its store holds it, with one of its versions. */
interface Held {
  readonly dashboard: StoredDashboard;
  readonly version: StoredVersion | null;
}

export const judged = ({ name, owner, tags }: StoredDashboard): JudgedDashboard => ({ name, owner, tags: [...tags], declared: false });
export const judgedDeclared = ({ name, tags }: DeclaredDashboard): JudgedDashboard => ({ name, owner: null, tags: [...tags], declared: true });

export class LiveCatalog implements DashboardCatalog, ResourceInstance {
  readonly id: string;
  readonly permission: DashboardPermission;
  readonly judge: DocumentJudge;
  private readonly describe: string;
  /** Each composite prepared, by what tells it from every other. */
  private readonly elements = new Map<string, Promise<PreparedElements>>();
  private readonly prepared = new PreparedCache<PreparedDocument>(PREPARED_LIMIT);

  constructor(
    private readonly resource: CatalogResource,
    private readonly ctx: ResourceContext,
  ) {
    const { name, module } = resource.metadata;
    this.id = module === undefined ? name : `${module}/${name}`;
    this.describe = `${resource.kind} "${name}"`;
    this.permission = new DashboardPermission(resource.policy, ctx, this.describe);
    this.judge = new DocumentJudge(this.describe, ctx, this.entries);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  get store(): DashboardStore | undefined {
    if (this.resource.store == null) return undefined;
    return this.ctx.resolveRef(this.resource.store, isDashboardStore, () => `${this.describe}: 'store'`, "Dashboards.Store");
  }

  async assets(): Promise<AssetFile[]> {
    const listed = Object.entries(this.entries("composites")).map(([key, live]) => this.elementOf(live as object, () => this.listedElement(key)));
    const declared = this.declared();
    const placed = declared.map(async ({ part }) => {
      const { declaration, parts } = await part.assembled();
      const holders = [...parts].filter(([at]) => isMapping(valueAt(declaration, at)) && "composite" in (valueAt(declaration, at) as object));
      return Promise.all(holders.map(([at, holder]) => this.heldElement(holder, valueAt(declaration, `${at}/composite`), "/composite")));
    });
    const elements = [...(await Promise.all(listed)), ...(await Promise.all(placed)).flat()];
    return [...elements.flatMap((element) => element.assets), ...(await drawingAssets(this.entries, declared, this.ctx, this.describe))];
  }

  palette(principal: Principal, invokeCtx?: InvokeContext): Promise<Palette> {
    return readPalette({ permission: this.permission, entries: this.entries, ctx: this.ctx, describe: this.describe }, principal, invokeCtx);
  }

  async mayEdit({ dashboard: name, principal }: { dashboard?: string; principal: Principal }, invokeCtx?: InvokeContext): Promise<boolean> {
    if (!this.store) return false;
    if (name === undefined) return this.permission.mayEdit({ name: "", owner: actorOf(principal), tags: [], declared: false }, principal, invokeCtx);
    if (this.declaredNamed(name)) return false;
    const { dashboard } = await this.saved(name, undefined, invokeCtx);
    return this.permission.mayEdit(judged(dashboard), principal, invokeCtx);
  }

  private listedElement(key: string): Promise<PreparedElements> {
    const at = pointerOf(["composites", key]);
    return prepareElements(this.entries("composites")[key], { at, roots: {}, where: `${this.describe}: '${at}'` }, this.ctx);
  }

  private heldElement(holder: DeclaredPart, value: unknown, at: string): Promise<PreparedElements> {
    return this.elementOf(holder.live(value, at), () => holder.element(value, at));
  }

  /** A composite prepared once; one that failed is tried again. */
  private elementOf(live: object, prepare: () => Promise<PreparedElements>): Promise<PreparedElements> {
    const handle = this.ctx.declarationHandle!(live);
    const held = this.elements.get(handle);
    if (held) return held;
    const prepared = prepare();
    this.elements.set(handle, prepared);
    prepared.catch(() => this.elements.delete(handle));
    return prepared;
  }

  /** The one way a store is asked. */
  askStore<T>(ask: (store: DashboardStore) => Promise<T>): Promise<T> {
    const store = this.store!;
    return askGuarded(() => ask(store), { code: "ERR_DASHBOARD_STORE_UNAVAILABLE", message: `${this.describe}: its store failed.` }, this.ctx.log);
  }

  /** The kernel's clock, in milliseconds since the epoch. */
  now(): number {
    return Number(timestampNanos(this.ctx.now()) / 1_000_000n);
  }

  declared(): DeclaredDashboard[] {
    return declaredDashboards(this.resource.dashboards ?? [], this.ctx, this.describe, this.entries);
  }

  declaredNamed(name: string): DeclaredDashboard | undefined {
    return this.declared().find((dashboard) => dashboard.name === name);
  }

  /** A saved dashboard as its store holds it now; every read asks, so one removed elsewhere is gone here too. */
  async saved(name: string, version: number | undefined, invokeCtx?: InvokeContext): Promise<Held> {
    if (!this.store) throw dashboardNotFound(name);
    const read = await this.askStore((store) => store.readDashboard({ name, ...(version !== undefined && { version }) }, invokeCtx));
    if (read.outcome !== "found") throw dashboardNotFound(name);
    return read;
  }

  /** A document that may be judged under a name, refused before anything else is asked about it. */
  accepted(text: string, name: string): MeasuredDocument {
    return acceptedDocument(text, name, this.ctx);
  }

  /** The text of a version just read. */
  async document(name: string, version: number, invokeCtx?: InvokeContext): Promise<string> {
    const read = await this.askStore((store) => store.readDocument({ name, version }, invokeCtx));
    if (read.outcome !== "found") throw dashboardNotFound(name);
    return read.document;
  }

  /** A version prepared, kept with the most recently used ones. */
  leasePrepared(name: string, { version, digest }: Pick<StoredVersion, "version" | "digest">, document: () => Promise<string>): Promise<Lease<PreparedDocument>> {
    return this.prepared.lease(JSON.stringify([name, version, digest]), async () => this.judge.prepareStored(await document()));
  }

  /** Takes over a version judged before it was saved, and releases it where that version is held already. */
  async keepPrepared(name: string, version: number, digest: string, prepared: PreparedDocument): Promise<void> {
    const lease = await this.prepared.lease(JSON.stringify([name, version, digest]), async () => prepared);
    if (lease.value !== prepared) await prepared.release();
    await lease.release();
  }

  async open(request: { dashboard: string; version?: number; principal: Principal }, invokeCtx?: InvokeContext): Promise<OpenDashboard> {
    const { dashboard: name, version, principal } = request;
    const declared = this.declaredNamed(name);
    if (declared) {
      await this.permission.permitView(judgedDeclared(declared), principal, invokeCtx);
      if (version !== undefined) throw versionNotFound(name, version);
      return this.openDeclared(declared, principal);
    }
    const held = await this.saved(name, version, invokeCtx);
    await this.permission.permitView(judged(held.dashboard), principal, invokeCtx);
    const at = held.version;
    if (!at) throw versionNotFound(name, version!);
    const lease = await this.leasePrepared(name, at, () => this.document(name, at.version, invokeCtx));
    const { owner, tags } = held.dashboard;
    return this.openPrepared({ name, version: at.version, owner, tags }, lease.value, principal, () => lease.release(), invokeCtx);
  }

  async openDraft({ document: text, principal }: { document: string; principal: Principal }, invokeCtx?: InvokeContext): Promise<OpenDashboard> {
    const document = this.accepted(text, "");
    const { name, tags } = this.judge.head(document);
    const draft = { name: name ?? "", owner: actorOf(principal), tags };
    await this.permission.permitEdit({ ...draft, declared: false }, principal, invokeCtx);
    const prepared = await this.judge.prepareDrawable(document);
    return this.openPrepared({ ...draft, version: null }, prepared, principal, () => prepared.release(), invokeCtx);
  }

  /** What a caller may read of the mistakes in a prepared document. */
  callerIssues(prepared: PreparedDocument, principal: Principal, invokeCtx?: InvokeContext): Promise<CallerIssues> {
    return callerIssues(prepared, { entries: this.entries, mayUse: (key) => this.permission.mayUse(key, principal, invokeCtx) });
  }

  /** What of a prepared document can be drawn for a caller; where nothing can, what they may know of why. */
  private async drawableFor(name: string, prepared: PreparedDocument, principal: Principal, invokeCtx: InvokeContext | undefined) {
    const { tooLarge, drawable } = prepared;
    if (tooLarge) throw tooLarge;
    const { issues, failing } = await this.callerIssues(prepared, principal, invokeCtx);
    if (!drawable) throw dashboardNotDrawable(name, issues);
    return { drawable, failing };
  }

  private async openPrepared(
    head: Pick<DashboardSource, "name" | "version" | "owner" | "tags">,
    prepared: PreparedDocument,
    principal: Principal,
    release: () => Promise<void>,
    invokeCtx: InvokeContext | undefined,
  ): Promise<OpenDashboard> {
    const { drawable, failing } = await this.drawableFor(head.name, prepared, principal, invokeCtx).catch(async (error: unknown) => {
      await release();
      throw error;
    });
    const { declaration, assembled } = drawable;
    const keyAt = (pointer: string): CatalogKey => {
      const key = drawable.keys.get(pointer);
      if (!key) throw new Error(`${this.describe}: the dashboard ${head.name} names nothing of the catalog at '${pointer}'.`);
      return key;
    };
    const source: DashboardSource = {
      ...head,
      declared: false,
      declaration: assembled,
      failing,
      live: (pointer) => {
        const { section, key } = keyAt(pointer);
        return this.entries(section)[key] as object;
      },
      element: (pointer) => {
        const { section, key } = keyAt(pointer);
        return this.elementOf(this.entries(section)[key] as object, () => this.listedElement(key));
      },
      permitUse: (pointer, useCtx) => this.permission.permitUse(keyAt(pointer), pointer, principal, useCtx),
      expandAt: (pointer, bindings, budget) => declaration.expandValue(valueAt(assembled, pointer), bindings, budget),
      modelAt: (pointer) => {
        const { section, key } = keyAt(`${pointer}/dataset`);
        return this.ctx.resolveSynthesizedSchema!(pointerOf([section, key]));
      },
      release,
    };
    return new OpenDashboard(source, principal, this.ctx);
  }

  private async openDeclared({ name, tags, part }: DeclaredDashboard, principal: Principal): Promise<OpenDashboard> {
    const { declaration, parts } = await part.assembled();
    const unmet = parametersOf(declaration, this.ctx).unmet();
    if (unmet.length > 0) throw dashboardNotDrawable(name, unmet.map((each) => ({ ...each, code: "RESOURCE_RULE_VIOLATED" })));
    /** The part a pointer is in, and where in it. */
    const within = (pointer: string): { holder: DeclaredPart; at: string } => {
      for (let place = pointer; ; place = place.slice(0, place.lastIndexOf("/"))) {
        const holder = parts.get(place);
        if (holder) return { holder, at: pointer.slice(place.length) };
      }
    };
    const source: DashboardSource = {
      name,
      version: null,
      declared: true,
      owner: null,
      tags,
      declaration,
      failing: [],
      live: (pointer) => {
        const { holder, at } = within(pointer);
        return holder.live(valueAt(declaration, pointer), at);
      },
      element: (pointer) => {
        const { holder, at } = within(pointer);
        return this.heldElement(holder, valueAt(declaration, pointer), at);
      },
      permitUse: async () => {},
      expandAt: (pointer, bindings) => within(pointer).holder.expandValue(valueAt(declaration, pointer), bindings),
      modelAt: (pointer) => {
        const { holder, at } = within(pointer);
        // A repeat asks for its one dimension.
        return holder.schemaAt(at === "" ? "/dimension" : at);
      },
      release: async () => {},
    };
    return new OpenDashboard(source, principal, this.ctx);
  }

  private readonly entries = (section: CatalogSection): Readonly<Record<string, unknown>> => this.resource[section] ?? {};
}
