import { pageAddress } from "./link-address.js";

/**
 * A click on a link the application does not serve, where the page is framed:
 * it opens in a new tab, so the frame keeps showing the application. A link to
 * one of its pages moves inside the frame.
 */
export function openInNewTab(
  event: Pick<MouseEvent, "defaultPrevented" | "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "target" | "preventDefault">,
  prefix: string,
  pages: readonly string[],
  open: (href: string) => void,
): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = (event.target as Element).closest?.("a");
  const href = anchor?.getAttribute("href");
  if (!anchor || href == null || anchor.hasAttribute("download")) return;
  const target = anchor.getAttribute("target");
  if (target !== null && target !== "" && target !== "_self") return;
  const url = new URL(href, window.location.href);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  // A fragment of the document on show is no other document.
  if (url.hash !== "" && url.href.split("#")[0] === window.location.href.split("#")[0]) return;
  if (pageAddress(prefix, pages, url.href) !== undefined) return;
  event.preventDefault();
  open(url.href);
}
