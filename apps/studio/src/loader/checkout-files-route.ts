/**
 * The development server's read-only route into the checkout it is served
 * from — answered by `vite-checkout-files.ts`, read by `checkout-files.ts`.
 *
 * `GET <route><page path>` answers a file's bytes, a directory's listing
 * (JSON `CheckoutListingEntry[]`), `404` for nothing there and `403` for a path
 * outside the checkout; `HEAD` answers the same without a body. The entry
 * header names what was found.
 */
export const CHECKOUT_FILES_ROUTE = "/__telo/checkout";

/** A path of the checkout as the page holds it, `/`-rooted: `C:\\acme` is
 *  `/C:/acme`. A path with no drive letter is unchanged. */
export function checkoutPagePath(diskPath: string): string {
  return /^[A-Za-z]:/.test(diskPath) ? `/${diskPath.replaceAll("\\", "/")}` : diskPath;
}

/** The inverse of `checkoutPagePath`, as the dev server's disk reads it. */
export function checkoutDiskPath(pagePath: string): string {
  return /^\/[A-Za-z]:/.test(pagePath) ? pagePath.slice(1) : pagePath;
}

/** `file` or `directory`, on every `200`. */
export const CHECKOUT_ENTRY_HEADER = "x-telo-entry";

/** The HMR event naming a checkout file the page read that changed since. */
export const CHECKOUT_FILE_CHANGED = "telo:checkout-file-changed";

export interface CheckoutFileChange {
  path: string;
  change: "created" | "changed" | "deleted";
}

/** One entry of a directory, read without following a link. */
export interface CheckoutListingEntry {
  name: string;
  kind: "file" | "directory" | "symlink" | "other";
}
