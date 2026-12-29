import type { Palette } from "./editor-palette.js";

/** An error of a document, as the server words it. */
export interface Issue {
  readonly pointer: string;
  readonly code: string;
  readonly rule?: string;
  readonly message: string;
}

/** A refusal, read from its problem document. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly data: Readonly<Record<string, unknown>>,
  ) {
    super(message);
  }

  get issues(): readonly Issue[] {
    return this.status === 422 && Array.isArray(this.data.issues) ? (this.data.issues as Issue[]) : [];
  }
}

export interface ReadDashboard {
  readonly dashboard: string;
  /** Null for one the application declares. */
  readonly version: number | null;
  readonly document: string;
  readonly issues: readonly Issue[];
  readonly permissions: { readonly edit: boolean; readonly create: boolean };
}

export interface SavedVersion {
  readonly dashboard: string;
  readonly version: number;
  readonly changed: boolean;
}

export interface VersionEntry {
  readonly version: number;
  readonly savedAt: string;
  readonly actor: { readonly id?: string } | null;
}

export interface PreviewAnswer {
  readonly children: readonly unknown[];
  readonly issues?: readonly Issue[];
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The routes of the API an editor uses, below the address its `basePath` is served at. */
export class DashboardRequests {
  constructor(
    private readonly at: string,
    private readonly fetch: Fetch,
  ) {}

  palette(): Promise<Palette> {
    return this.answer("GET", "/kinds");
  }

  /** Whether the user may create a dashboard. */
  async mayCreate(): Promise<boolean> {
    return (await this.answer<{ permissions: { create: boolean } }>("GET", "/dashboards?limit=1")).permissions.create;
  }

  read(name: string): Promise<ReadDashboard> {
    return this.answer("GET", this.of(name));
  }

  preview(document: string, parameters: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<PreviewAnswer> {
    return this.answer("POST", "/preview", { body: { document, parameters }, signal });
  }

  create(document: string): Promise<SavedVersion> {
    return this.answer("POST", "/dashboards", { body: { document } });
  }

  save(name: string, version: number, document: string): Promise<SavedVersion> {
    return this.answer("PUT", this.of(name), { body: { document }, version });
  }

  async remove(name: string, version: number): Promise<void> {
    await this.ask("DELETE", this.of(name), { version });
  }

  versions(name: string, cursor: string | null): Promise<{ versions: readonly VersionEntry[]; next: string | null }> {
    return this.answer("GET", `${this.of(name)}/versions${cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`}`);
  }

  restore(name: string, restored: number, version: number): Promise<SavedVersion> {
    return this.answer("POST", `${this.of(name)}/versions/${restored}/restore`, { version });
  }

  private of(name: string): string {
    return `/dashboards/${encodeURIComponent(name)}`;
  }

  private async answer<T>(method: string, path: string, options?: RequestOptions): Promise<T> {
    return (await (await this.ask(method, path, options)).json()) as T;
  }

  private async ask(method: string, path: string, { body, version, signal }: RequestOptions = {}): Promise<Response> {
    const response = await this.fetch(`${this.at}${path}`, {
      method,
      headers: { accept: "application/json", ...(body !== undefined && { "content-type": "application/json" }), ...(version !== undefined && { "if-match": `"${version}"` }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(signal && { signal }),
    });
    if (response.ok) return response;
    const problem = (await response.json().catch(() => ({}))) as { code?: string; detail?: string; title?: string; data?: Record<string, unknown> };
    throw new Refusal(response.status, problem.code, problem.detail ?? problem.title ?? `${response.status}`, problem.data ?? {});
  }
}

interface RequestOptions {
  readonly body?: unknown;
  readonly version?: number;
  readonly signal?: AbortSignal;
}
