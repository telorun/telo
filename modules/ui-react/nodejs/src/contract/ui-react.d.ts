import type { ReactElement } from "react";

/** Where the page is, in the application's own address space. */
export interface HostLocation {
  /** The current page's declared path, with the mount prefix removed. */
  readonly path: string;
  /** The query string, with its leading `?`, or `""`. */
  readonly search: string;
  /** The fragment, with its leading `#`, or `""`. */
  readonly hash: string;
}

/** What the host gives every component it renders. */
export interface Host {
  readonly location: HostLocation;
  /**
   * Go to an app-relative reference, resolved against the current page:
   * `/done`, `/chat?c=7`, `?c=7`, `#top`. Adds a history entry, or replaces the
   * current one. A reference with a scheme or a host throws `TypeError`.
   */
  navigate(to: string, options?: { replace?: boolean }): void;
  /** The same resolution as `navigate`, as the URL for an anchor — mount prefix included. */
  href(to: string): string;
  /**
   * The platform `fetch`, as the application's own composites call it:
   * same-origin credentials, origin-relative URLs. A request under the
   * application's mount carries the page's credential (`Authorization`), and is
   * sent once more when a 401 renews it; one writing its own `Authorization`
   * keeps it. The `Response` is returned untouched, 401 and 403 included.
   */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  /** Say that the data at this app-relative path changed: the path as it was requested, encoded, its query left out. */
  notifyChanged(basePath: string): void;
  /** Call `listener` after each change announced for exactly this path; returns the function that stops it. */
  onChanged(basePath: string, listener: () => void): () => void;
  /**
   * Post a toast into the application's toaster: `text` in the component's own
   * words, `tone` `info` unless given, `link` an app-relative `to` resolved as
   * `navigate` resolves it, else `TypeError`. One with a `link`, or of tone
   * `warning` or `danger`, stays until dismissed; the others last a few
   * seconds. Two posts with the same tone,
   * text and link are one toast. `dismiss` takes it away.
   */
  toast(options: { text: string; tone?: "info" | "success" | "warning" | "danger"; link?: { to: string; label: string } }): { dismiss(): void };
  /**
   * Nodes as a `fragment` is answered them — a server's, in the viewer's
   * language — drawn where the result is placed. A node equal to one drawn
   * before keeps its place and what it holds; one that cannot be drawn stands
   * as an `error` node.
   */
  draw(nodes: readonly unknown[]): ReactElement;
  /**
   * Say that the component holds input leaving would lose, until the returned
   * function is called, the component unmounts or the user chooses to leave.
   * Meanwhile it counts as a form holding unsaved input: what would close it —
   * another page, another value of the page's path variables, closing the
   * surface it is drawn in, another record opened there — asks first, and a
   * move that keeps it mounted does not. `discard` runs once, when they choose
   * to leave.
   */
  holdUnsaved(discard?: () => void): () => void;
}

/**
 * The host object. Callable in any component the host renders; the caller
 * re-renders when `location` changes.
 */
export function useHost(): Host;
