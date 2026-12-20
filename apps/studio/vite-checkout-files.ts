import type { Dirent } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Plugin } from "vite";
import {
  CHECKOUT_ENTRY_HEADER,
  CHECKOUT_FILE_CHANGED,
  CHECKOUT_FILES_ROUTE,
  checkoutDiskPath,
  checkoutPagePath,
  type CheckoutFileChange,
  type CheckoutListingEntry,
} from "./src/loader/checkout-files-route";

export type CheckoutAnswer =
  | { status: 200; entry: "file"; body: Buffer; realPath: string }
  | { status: 200; entry: "directory"; body: string }
  | { status: 403 | 404; body: string };

function within(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

function missing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function kindOf(entry: Dirent): CheckoutListingEntry["kind"] {
  if (entry.isSymbolicLink()) return "symlink";
  if (entry.isDirectory()) return "directory";
  return entry.isFile() ? "file" : "other";
}

/** What the checkout at `root` holds at the absolute `path`, links followed and
 *  held inside the checkout. */
export async function readCheckout(root: string, path: string): Promise<CheckoutAnswer> {
  const wanted = resolve(root, checkoutDiskPath(path));
  if (!within(root, wanted)) return { status: 403, body: `${wanted} is outside the checkout ${root}.` };
  let real: string;
  try {
    real = await realpath(wanted);
  } catch (error) {
    if (missing(error)) return { status: 404, body: `Nothing at ${wanted}.` };
    throw error;
  }
  if (!within(await realpath(root), real)) {
    return { status: 403, body: `${wanted} leads outside the checkout ${root}.` };
  }
  if ((await stat(real)).isDirectory()) {
    const entries = await readdir(real, { withFileTypes: true });
    const listing: CheckoutListingEntry[] = entries.map((e) => ({ name: e.name, kind: kindOf(e) }));
    return { status: 200, entry: "directory", body: JSON.stringify(listing) };
  }
  return { status: 200, entry: "file", body: await readFile(real), realPath: real };
}

/**
 * Lets a development build read the checkout it is served from, read-only,
 * outside the user's workspace (`CHECKOUT_FILES_ROUTE`), and tells the page
 * when a file it read changes (`CHECKOUT_FILE_CHANGED`). The page learns the
 * checkout's root as `import.meta.env.TELO_CHECKOUT_ROOT`; a release build has
 * neither.
 */
export function checkoutFilesPlugin(root: string): Plugin {
  return {
    name: "telo-checkout-files",
    apply: "serve",
    config: () => ({ define: { "import.meta.env.TELO_CHECKOUT_ROOT": JSON.stringify(checkoutPagePath(root)) } }),
    configureServer(server) {
      // Each file the page read, by its real path, under the page path it asked for.
      const read = new Map<string, string>();
      const changed = (change: CheckoutFileChange["change"]) => (file: string) => {
        const path = read.get(file);
        if (path === undefined) return;
        const data: CheckoutFileChange = { path, change };
        server.ws.send({ type: "custom", event: CHECKOUT_FILE_CHANGED, data });
      };
      server.watcher.on("change", changed("changed"));
      server.watcher.on("add", changed("created"));
      server.watcher.on("unlink", changed("deleted"));
      server.middlewares.use(CHECKOUT_FILES_ROUTE, (request, response, next) => {
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.statusCode = 405;
          response.setHeader("allow", "GET, HEAD");
          response.end();
          return;
        }
        const path = decodeURIComponent((request.url ?? "/").split("?")[0]!);
        readCheckout(root, path).then((answer) => {
          response.statusCode = answer.status;
          response.setHeader("cache-control", "no-store");
          if (answer.status === 200) {
            response.setHeader(CHECKOUT_ENTRY_HEADER, answer.entry);
            response.setHeader(
              "content-type",
              answer.entry === "directory" ? "application/json" : "application/octet-stream",
            );
            if (answer.entry === "file" && !read.has(answer.realPath)) {
              read.set(answer.realPath, checkoutPagePath(resolve(root, checkoutDiskPath(path))));
              server.watcher.add(answer.realPath);
            }
          } else {
            response.setHeader("content-type", "text/plain; charset=utf-8");
          }
          response.end(request.method === "HEAD" ? undefined : answer.body);
        }, next);
      });
    },
  };
}
