import { celTimestampFromMillis, integerInput, isCelTimestamp, type InvokeContext, type ResourceContext, type TextRecord } from "@telorun/sdk";
import { languageOf, TextWriter } from "./bound-text.js";
import type { Principal } from "./dashboard-actor.js";
import { judged, judgedDeclared, type LiveCatalog } from "./dashboard-catalog.js";
import type { JudgedDashboard } from "./dashboard-permission.js";
import { versionInput } from "./version-number.js";
import { versionNotFound, type Issue } from "./dashboard-refusals.js";
import { cursorAt, cursorOf, markOf, placeAfter, versionBefore, type ListingPlace } from "./listing-cursor.js";
import type { StoredDashboard } from "./store-contract.js";

const DEFAULT_LIMIT = 50;
/** How many dashboards one call asks permission for, so a page may hold fewer than its limit. */
const JUDGED_LIMIT = 500;

interface PageInputs {
  principal: Principal;
  limit?: unknown;
  cursor?: string | null;
}

const instant = (ms: number) => {
  const at = celTimestampFromMillis(ms);
  if (!isCelTimestamp(at)) throw new Error(`The dashboard store answered ${ms} ms, which is outside the range of a timestamp.`);
  return at;
};

interface Listed {
  readonly judged: JudgedDashboard;
  readonly title: TextRecord;
  readonly version: number | null;
  /** What stands for it in a cursor of a caller it is hidden from. */
  mark(): string;
}

/** Declared and saved dashboards in one order. A declared name hides a saved one, which is there again once the declaration goes. */
async function* everyDashboard(catalog: LiveCatalog, after: string | undefined, pageSize: number, invokeCtx?: InvokeContext): AsyncGenerator<Listed> {
  const declared = catalog.declared().filter(({ name }) => after === undefined || name > after);
  let saved: StoredDashboard[] = [];
  let more = catalog.store !== undefined;
  for (;;) {
    if (saved.length === 0 && more) {
      const page = await catalog.askStore((store) => store.listDashboards({ limit: pageSize, ...(after !== undefined && { after }) }, invokeCtx));
      saved = [...page.dashboards];
      more = page.more;
      after = saved.at(-1)?.name ?? after;
    }
    const [first] = declared;
    const [next] = saved;
    if (first && (!next || first.name <= next.name)) {
      declared.shift();
      if (next?.name === first.name) saved.shift();
      yield { judged: judgedDeclared(first), title: first.title, version: null, mark: () => markOf(first.name, first.document()) };
    } else if (next) {
      saved.shift();
      yield { judged: judged(next), title: next.title, version: next.version, mark: () => markOf(next.name, next.version, next.digest) };
    } else return;
  }
}

/**
 * The dashboards from a place on. Those hidden after `after` are passed without
 * asking about them again; where the last of them changed or went since, it goes
 * on from `after`, and asks about them again.
 */
async function* dashboardsFrom(catalog: LiveCatalog, { after, hidden }: ListingPlace, pageSize: number, invokeCtx?: InvokeContext): AsyncGenerator<Listed> {
  if (hidden !== undefined) {
    let passed = false;
    for await (const listed of everyDashboard(catalog, after, JUDGED_LIMIT, invokeCtx)) {
      if (passed) yield listed;
      else passed = listed.mark() === hidden;
    }
    if (passed) return;
  }
  yield* everyDashboard(catalog, after, pageSize, invokeCtx);
}

export async function listDashboards(catalog: LiveCatalog, inputs: PageInputs & { locale?: string | null }, invokeCtx: InvokeContext | undefined, { translations }: ResourceContext) {
  const texts = new TextWriter(translations, languageOf(inputs.locale, translations));
  const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
  const dashboards = [];
  let judgedCount = 0;
  const start = placeAfter(inputs.cursor);
  let { after } = start;
  let hidden: Listed | undefined;
  for await (const listed of dashboardsFrom(catalog, start, limit + 1, invokeCtx)) {
    if (dashboards.length === limit || judgedCount === JUDGED_LIMIT) return { dashboards, next: cursorAt({ after, hidden: hidden?.mark() }) };
    judgedCount++;
    const { judged: dashboard, title, version } = listed;
    if (!(await catalog.permission.mayView(dashboard, inputs.principal, invokeCtx))) {
      hidden = listed;
      continue;
    }
    after = dashboard.name;
    hidden = undefined;
    const { name, owner, tags, declared } = dashboard;
    dashboards.push({ dashboard: name, title: texts.write(title, {}), version, declared, owner, tags });
  }
  return { dashboards, next: null };
}

export async function getDashboard(catalog: LiveCatalog, inputs: { dashboard: string; version?: unknown; principal: Principal }, invokeCtx?: InvokeContext) {
  const { dashboard: name, principal } = inputs;
  const asked = versionInput(inputs.version, "/version");
  const declared = catalog.declaredNamed(name);
  if (declared) {
    await catalog.permission.permitView(judgedDeclared(declared), principal, invokeCtx);
    if (asked !== undefined) throw versionNotFound(name, asked);
    return {
      dashboard: name,
      version: null,
      declared: true,
      owner: null,
      tags: [...declared.tags],
      savedAt: null,
      actor: null,
      document: declared.document(),
      issues: [],
    };
  }
  const { dashboard, version } = await catalog.saved(name, asked, invokeCtx);
  await catalog.permission.permitView(judged(dashboard), principal, invokeCtx);
  if (!version) throw versionNotFound(name, asked!);
  const document = await catalog.document(name, version.version, invokeCtx);
  const lease = await catalog.leasePrepared(name, version, async () => document);
  let issues: readonly Issue[];
  try {
    ({ issues } = await catalog.callerIssues(lease.value, principal, invokeCtx));
  } finally {
    await lease.release();
  }
  return {
    dashboard: name,
    version: version.version,
    declared: false,
    owner: dashboard.owner,
    tags: [...dashboard.tags],
    savedAt: instant(version.savedAt),
    actor: version.actor,
    document,
    issues,
  };
}

export async function listVersions(catalog: LiveCatalog, inputs: PageInputs & { dashboard: string }, invokeCtx?: InvokeContext) {
  const { dashboard: name, principal } = inputs;
  const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
  const before = versionBefore(inputs.cursor);
  const declared = catalog.declaredNamed(name);
  if (declared) {
    await catalog.permission.permitView(judgedDeclared(declared), principal, invokeCtx);
    return { versions: [], next: null };
  }
  const { dashboard } = await catalog.saved(name, undefined, invokeCtx);
  await catalog.permission.permitView(judged(dashboard), principal, invokeCtx);
  const page = await catalog.askStore((store) => store.listVersions({ name, limit, ...(before !== undefined && { before }) }, invokeCtx));
  const last = page.versions.at(-1);
  return {
    versions: page.versions.map(({ version, savedAt, actor }) => ({ version, savedAt: instant(savedAt), actor })),
    next: page.more && last ? cursorOf(last.version) : null,
  };
}
