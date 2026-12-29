import { type InvokeContext, type TextRecord } from "@telorun/sdk";
import { createHash } from "node:crypto";
import { wholeText } from "./bound-text.js";
import { actorOf, type Principal } from "./dashboard-actor.js";
import { judged, type LiveCatalog } from "./dashboard-catalog.js";
import { versionInput } from "./version-number.js";
import { dashboardInvalid, dashboardNotFound, nothingSaved, readOnly, versionConflict, versionNotFound, type Issue } from "./dashboard-refusals.js";
import type { PreparedDocument } from "./document-judge.js";
import type { MeasuredDocument } from "./measured-document.js";
import type { StoredDashboard } from "./store-contract.js";

interface Saved {
  dashboard: string;
  version: number;
  changed: boolean;
}

/** The document as sent, so a changed comment is a change and a read answers exactly what was saved. */
const digestOf = (document: string) => createHash("sha256").update(document, "utf8").digest("hex");

/** Refuses a change of what the application declares. */
function refuseDeclared(catalog: LiveCatalog, name: string): void {
  if (catalog.declaredNamed(name)) throw readOnly(name);
}

interface SaveInputs {
  dashboard: string;
  document: string;
  expectedVersion?: unknown;
  principal: Principal;
}

export async function saveDashboard(catalog: LiveCatalog, inputs: SaveInputs, invokeCtx?: InvokeContext): Promise<Saved> {
  const { dashboard: name, document, principal } = inputs;
  refuseDeclared(catalog, name);
  if (!catalog.store) throw nothingSaved();
  const accepted = catalog.accepted(document, name);
  const read = await catalog.askStore((store) => store.readDashboard({ name }, invokeCtx));
  const current = read.outcome === "found" ? read.dashboard : undefined;
  return write(catalog, current, { name, document: accepted, expectedVersion: versionInput(inputs.expectedVersion, "/expectedVersion") ?? null, principal }, invokeCtx);
}

export async function restoreVersion(
  catalog: LiveCatalog,
  inputs: { dashboard: string; version: unknown; expectedVersion: unknown; principal: Principal },
  invokeCtx?: InvokeContext,
): Promise<Saved> {
  const { dashboard: name, principal } = inputs;
  refuseDeclared(catalog, name);
  const asked = versionInput(inputs.version, "/version")!;
  const { dashboard, version } = await catalog.saved(name, asked, invokeCtx);
  await catalog.permission.permitEdit(judged(dashboard), principal, invokeCtx);
  if (!version) throw versionNotFound(name, asked);
  const document = catalog.accepted(await catalog.document(name, asked, invokeCtx), name);
  return write(catalog, dashboard, { name, document, expectedVersion: versionInput(inputs.expectedVersion, "/expectedVersion")!, principal }, invokeCtx);
}

/**
 * Writes a document over the dashboard as it was read. Permission and the
 * document are judged before the store's atomic change, since either may be
 * slow; the change lands only over the version they were judged against.
 */
async function write(
  catalog: LiveCatalog,
  current: StoredDashboard | undefined,
  request: { name: string; document: MeasuredDocument; expectedVersion: number | null; principal: Principal },
  invokeCtx?: InvokeContext,
): Promise<Saved> {
  const { name, document, expectedVersion, principal } = request;
  const actor = actorOf(principal);
  const head = catalog.judge.head(document);
  const digest = digestOf(document.text);
  const at = current?.version ?? null;
  if (current && expectedVersion === null) {
    // The name is taken, whoever may change it; only its own author sending it again finds it there already.
    const again = current.digest === digest && (await catalog.permission.mayEdit(judged(current), principal, invokeCtx));
    if (!again) throw versionConflict(name, null, at);
  } else if (current) await catalog.permission.permitEdit(judged(current), principal, invokeCtx);
  // Judged as it would stand too, so changing tags gains no rights.
  if (!current || !sameTags(current.tags, head.tags)) {
    await catalog.permission.permitEdit({ name, owner: current ? current.owner : actor, tags: head.tags, declared: false }, principal, invokeCtx);
  }
  for (const [pointer, key] of head.slots) await catalog.permission.permitUse(key, pointer, principal, invokeCtx);

  if (current?.digest === digest) return { dashboard: name, version: current.version, changed: false };
  if (at !== expectedVersion) throw versionConflict(name, expectedVersion, at);

  const prepared = await catalog.judge.prepare(document);
  let own = true;
  try {
    const { issues } = await catalog.callerIssues(prepared, principal, invokeCtx);
    const title = refuseUnsound(name, document.text, head.name, issues, prepared.drawable);
    const written = await catalog.askStore((store) =>
      store.saveVersion({ name, expectedVersion, digest, document: document.text, title, tags: head.tags, actor, at: catalog.now() }, invokeCtx),
    );
    if (written.outcome === "conflict") throw versionConflict(name, expectedVersion, written.current);
    // What is saved is about to be opened.
    own = false;
    await catalog.keepPrepared(name, written.version, digest, prepared);
    return { dashboard: name, version: written.version, changed: written.outcome === "saved" };
  } finally {
    if (own) await prepared.release();
  }
}

/** The title of a document that may be saved under the name. */
function refuseUnsound(name: string, document: string, written: string | null, found: readonly Issue[], drawable: PreparedDocument["drawable"]): TextRecord {
  const issues: Issue[] = [...found];
  if (written !== null && written !== name) {
    issues.unshift({ pointer: "/name", code: "SCHEMA_VIOLATION", message: `This is the dashboard \`${name}\`, and a saved one keeps its name. Copy it to give it another.` });
  }
  if (issues.length > 0 || !drawable) throw dashboardInvalid(name, issues);
  const title = wholeText(drawable.declaration.manifest.title);
  // No database keeps the character U+0000 in a text.
  for (const [pointer, kept] of [["/title", title], ["", document]] as const) {
    if (holdsNull(kept)) throw dashboardInvalid(name, [{ pointer, code: "SCHEMA_VIOLATION", message: "This holds the character U+0000, which cannot be kept." }]);
  }
  return title;
}

/** Whether a text, or any within plain data, holds the character U+0000. */
const holdsNull = (value: unknown): boolean =>
  typeof value === "string" ? value.includes("\0") : typeof value === "object" && value !== null && Object.entries(value).some(([key, member]) => holdsNull(key) || holdsNull(member));

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((tag, index) => tag === b[index]);

export async function removeDashboard(
  catalog: LiveCatalog,
  inputs: { dashboard: string; expectedVersion: unknown; principal: Principal },
  invokeCtx?: InvokeContext,
): Promise<{ dashboard: string; version: number }> {
  const { dashboard: name, principal } = inputs;
  refuseDeclared(catalog, name);
  const { dashboard } = await catalog.saved(name, undefined, invokeCtx);
  await catalog.permission.permitEdit(judged(dashboard), principal, invokeCtx);
  const expectedVersion = versionInput(inputs.expectedVersion, "/expectedVersion")!;
  if (dashboard.version !== expectedVersion) throw versionConflict(name, expectedVersion, dashboard.version);
  const removed = await catalog.askStore((store) => store.removeDashboard({ name, expectedVersion, actor: actorOf(principal), at: catalog.now() }, invokeCtx));
  if (removed.outcome === "absent") throw dashboardNotFound(name);
  if (removed.outcome === "conflict") throw versionConflict(name, expectedVersion, removed.current);
  return { dashboard: name, version: removed.version };
}
