import { PREPARED_LIMITS } from "@telorun/analyzer";
import { parse } from "yaml";
import { DASHBOARD_LIMITS } from "../../../dashboard/nodejs/src/dashboard-limits.js";
import type { Palette } from "../src/editor/editor-palette.js";

interface Saved {
  readonly document: string;
}
type Written = Readonly<Record<string, unknown>>;
const isMapping = (value: unknown): value is Written => typeof value === "object" && value !== null && !Array.isArray(value);

/** Every panel of a document, as a list of cells holds it. */
const cellsOf = (value: unknown): Written[] => (isMapping(value) && Array.isArray(value.cells) ? value.cells.filter(isMapping) : []);
const panelsIn = (value: unknown): number => cellsOf(value).reduce((count, { panel }) => count + 1 + panelsIn(panel), 0);

/** The dashboards of one caller who may do everything, kept in memory and served over the routes of `docs/wire.md` an editor asks. */
export class StoredDashboards {
  private readonly held = new Map<string, Saved[]>();

  constructor(private readonly palette: Palette) {}

  /** The text of every version of a dashboard, oldest first. */
  versions(name: string): string[] | undefined {
    return this.held.get(name)?.map(({ document }) => document);
  }

  /** Removes a dashboard as another caller would. */
  remove(name: string): void {
    this.held.delete(name);
  }

  /** Saves a version as another caller would. */
  save(name: string, document: string): void {
    this.held.set(name, [...(this.held.get(name) ?? []), { document }]);
  }

  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const { pathname } = new URL(input, "http://acme.test");
    const [section, name, versions, version, restore] = pathname.split("/").slice(1).map(decodeURIComponent);
    const { document } = (typeof init.body === "string" ? JSON.parse(init.body) : {}) as { document?: string };
    const wanted = Number(/^"(\d+)"$/.exec(new Headers(init.headers).get("if-match") ?? "")?.[1]);
    const permissions = { edit: true, create: true };
    if (section === "kinds") return answer(this.palette);
    if (document !== undefined && Buffer.byteLength(document) > PREPARED_LIMITS.bytes) {
      return refusal(413, "ERR_DASHBOARD_LIMIT_EXCEEDED", "The dashboard's document is larger than 256 KiB. Split it into several.", { limit: "bytes", maximum: PREPARED_LIMITS.bytes });
    }
    if (document !== undefined && panelsIn(parse(document, { logLevel: "silent" })) > DASHBOARD_LIMITS.panels) {
      return refusal(413, "ERR_DASHBOARD_LIMIT_EXCEEDED", `The dashboard has more than ${DASHBOARD_LIMITS.panels} panels. Split it into several.`, { limit: "panels", maximum: DASHBOARD_LIMITS.panels });
    }
    if (section === "preview") return answer({ children: [{ type: "grid", cells: cellsOf(parse(document!, { logLevel: "silent" })).map(() => ({ content: { type: "stack", children: [] } })) }] });
    if (name === undefined && init.method === "GET") return answer({ dashboards: [], next: null, permissions });
    if (name === undefined) {
      const { name: created } = parse(document!, { logLevel: "silent" }) as { name: string };
      return this.held.has(created) ? refusal(409, "ERR_DASHBOARD_VERSION_CONFLICT", `There is a dashboard ${created} already.`, { dashboard: created, expected: null, current: this.held.get(created)!.length }) : this.written(created, document!);
    }
    const saved = this.held.get(name);
    const current = saved?.length ?? null;
    if (init.method !== "GET" && wanted !== current) return refusal(412, "ERR_DASHBOARD_VERSION_CONFLICT", `The dashboard ${name} is at version ${current}, not ${wanted}.`, { dashboard: name, expected: wanted, current });
    if (!saved) return refusal(404, "ERR_DASHBOARD_NOT_FOUND", `There is no dashboard ${name}.`, {});
    if (restore !== undefined) return this.written(name, saved[Number(version) - 1]!.document);
    if (versions !== undefined) return answer({ versions: saved.map((_, index) => ({ version: index + 1, savedAt: "2026-12-01T10:00:00Z", actor: { id: "ada" } })).reverse(), next: null });
    if (init.method === "DELETE") {
      this.held.delete(name);
      return new Response(null, { status: 204 });
    }
    if (init.method === "GET") return answer({ dashboard: name, version: current, document: saved.at(-1)!.document, issues: [], permissions });
    const { name: within } = parse(document!, { logLevel: "silent" }) as { name: string };
    if (within !== name) return refusal(422, "ERR_DASHBOARD_INVALID", "The dashboard is not valid.", { issues: [{ pointer: "/name", code: "SCHEMA_VIOLATION", message: `The dashboard is saved as ${name}.` }] });
    return this.written(name, document!);
  };

  private written(name: string, document: string): Response {
    const changed = this.held.get(name)?.at(-1)?.document !== document;
    if (changed) this.save(name, document);
    return answer({ dashboard: name, version: this.held.get(name)!.length, changed });
  }
}

const answer = (body: unknown): Response => Response.json(body);
const refusal = (status: number, code: string, detail: string, data: Written): Response => Response.json({ code, detail, data }, { status });
