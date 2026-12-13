import {
  DEFAULT_MANIFEST_FILENAME,
  Loader,
  ManifestNotFoundError,
  type ManifestSource,
} from "@telorun/analyzer";
import type { DirEntry } from "../model";
import {
  CHECKOUT_ENTRY_HEADER,
  CHECKOUT_FILE_CHANGED,
  CHECKOUT_FILES_ROUTE,
  type CheckoutFileChange,
  type CheckoutListingEntry,
} from "./checkout-files-route";
import { isInTauri } from "./open";
import { expandGlobViaList, normalizePath, pathExtname, pathResolve } from "./paths";

/** What the page hears of the dev server (`import.meta.hot`). */
interface HotEvents {
  on(event: typeof CHECKOUT_FILE_CHANGED, handler: (change: CheckoutFileChange) => void): void;
}

/**
 * The checkout a development build's dev server is served from, read-only and
 * outside the user's workspace (`checkout-files-route.ts`): a manifest in a
 * browser workspace imports a module of it by its absolute path
 * (`/telo/modules/console`), and every saved edit to a file the page read is
 * heard through `onChange`.
 */
export class CheckoutFiles {
  readonly root: string;
  private readonly listeners = new Set<(change: CheckoutFileChange) => void>();

  constructor(
    root: string,
    private readonly fetchFile: typeof fetch,
    hot?: HotEvents,
  ) {
    this.root = normalizePath(root);
    hot?.on(CHECKOUT_FILE_CHANGED, (change: CheckoutFileChange) => {
      for (const listener of [...this.listeners]) listener(change);
    });
  }

  /** Whether the absolute `path` lies in the checkout. */
  covers(path: string): boolean {
    if (!path.startsWith("/")) return false;
    const normalized = normalizePath(path);
    return this.root === "/" || normalized === this.root || normalized.startsWith(`${this.root}/`);
  }

  /** What is at `path`, links followed; `undefined` when nothing is. */
  async entryAt(path: string): Promise<"file" | "directory" | undefined> {
    const response = await this.request(path, "HEAD");
    if (!response) return undefined;
    return response.headers.get(CHECKOUT_ENTRY_HEADER) === "directory" ? "directory" : "file";
  }

  async readText(path: string): Promise<string> {
    const response = await this.request(path, "GET");
    if (!response) throw new ManifestNotFoundError(`Nothing at ${path} in the checkout ${this.root}.`, path, 404);
    if (response.headers.get(CHECKOUT_ENTRY_HEADER) === "directory") {
      throw new Error(`'${path}' is a directory of the checkout, not a file.`);
    }
    return response.text();
  }

  /** The directory's entries, links unfollowed; `undefined` when `path` names
   *  no directory. */
  async listDir(path: string): Promise<CheckoutListingEntry[] | undefined> {
    const response = await this.request(path, "GET");
    if (!response || response.headers.get(CHECKOUT_ENTRY_HEADER) !== "directory") return undefined;
    return (await response.json()) as CheckoutListingEntry[];
  }

  /** Hears each change to a checkout file this page has read. */
  onChange(listener: (change: CheckoutFileChange) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** `undefined` for nothing there; rejects with the server's reason otherwise. */
  private async request(path: string, method: "GET" | "HEAD"): Promise<Response | undefined> {
    const encoded = normalizePath(path).split("/").map(encodeURIComponent).join("/");
    const response = await this.fetchFile(`${CHECKOUT_FILES_ROUTE}${encoded}`, { method, cache: "no-store" });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      const reason = method === "GET" ? (await response.text()).trim() : "";
      throw new Error(`Reading ${path} from the checkout failed: HTTP ${response.status}${reason ? ` — ${reason}` : ""}.`);
    }
    return response;
  }
}

function dirEntries(listing: CheckoutListingEntry[]): DirEntry[] {
  return listing.map(({ name, kind }) => ({ name, kind, isDirectory: kind === "directory" }));
}

/** The checkout as a source of studio's own loader, claiming its paths alone. */
export class CheckoutSource implements ManifestSource {
  constructor(private readonly files: CheckoutFiles) {}

  supports(url: string): boolean {
    return this.files.covers(url);
  }

  async read(url: string): Promise<{ text: string; source: string }> {
    return { text: await this.files.readText(url), source: url };
  }

  resolveRelative(base: string, relative: string): string {
    const resolved = pathResolve(base, relative);
    return pathExtname(resolved) ? resolved : `${resolved}/${DEFAULT_MANIFEST_FILENAME}`;
  }

  expandGlob(base: string, patterns: string[]): Promise<string[]> {
    return expandGlobViaList(base, patterns, async (dir) => dirEntries((await this.files.listDir(dir)) ?? []), {
      applyDefaultIgnore: false,
    });
  }

  entryAt(base: string, relative: string): Promise<"file" | "directory" | undefined> {
    return this.files.entryAt(pathResolve(base, relative));
  }
}

/** The `metadata.name` of the library whose directory is `dir`; `undefined`
 *  when no library is there. */
export async function checkoutLibraryName(files: CheckoutFiles, dir: string): Promise<string | undefined> {
  const manifest = `${normalizePath(dir)}/${DEFAULT_MANIFEST_FILENAME}`;
  if ((await files.entryAt(manifest)) !== "file") return undefined;
  const loaded = await new Loader([new CheckoutSource(files)]).loadModule(manifest);
  const library = loaded.owner.manifests.find((m) => m?.kind === "Telo.Library");
  const name = library?.metadata?.name;
  return typeof name === "string" ? name : undefined;
}

let shared: CheckoutFiles | null | undefined;

/** The checkout this page reads, or `undefined` in a release build and in the
 *  desktop shell, which reads the disk itself. */
export function checkoutFiles(): CheckoutFiles | undefined {
  if (shared === undefined) {
    const root = import.meta.env.TELO_CHECKOUT_ROOT;
    shared = root && !isInTauri() ? new CheckoutFiles(root, (input, init) => fetch(input, init), import.meta.hot) : null;
  }
  return shared ?? undefined;
}
