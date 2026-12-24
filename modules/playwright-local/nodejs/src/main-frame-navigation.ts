import type { Page } from "playwright-core";

/** What a page's main frame is on its way to, known before the page's own events tell. */
export interface MainFrameNavigation {
  /** The navigation begun and not ended, or whose end the page's events do not show yet;
   *  another object for each. */
  pending(): object | undefined;
  onEnded(listener: () => void): void;
}

/** What this module takes of playwright-core's own objects, which it leaves untyped. */
interface ServerFrame {
  pendingDocument(): object | undefined;
  /** Raised when a navigation is committed or given up. */
  on(event: "internalnavigation", listener: () => void): void;
}
interface ClientObject {
  _guid: string;
  _connection: { toImpl(connection: unknown): { _dispatcherByGuid: Map<string, { _object: unknown }> } };
}

/**
 * Read from playwright-core, which runs in this process. The `request` event is the first a
 * page raises about a navigation, and nothing orders it before the answer of the script that
 * began it: the one comes from the browser's network side, the other from the page. The
 * browser's word that a navigation was asked for does come in order, in every engine, but
 * only playwright-core hears it.
 */
export function mainFrameNavigation(page: Page): MainFrameNavigation {
  const { _connection } = page as unknown as ClientObject;
  const { _guid } = page.mainFrame() as unknown as ClientObject;
  // Unknown there once the page has closed.
  const frame = _connection.toImpl(_connection)._dispatcherByGuid.get(_guid)?._object as ServerFrame | undefined;
  let telling: object | undefined;
  const listeners: Array<() => void> = [];
  frame?.on("internalnavigation", () => {
    const ended = {};
    telling = ended;
    // The page raises what came before in earlier immediates.
    setImmediate(() => {
      if (telling === ended) telling = undefined;
      for (const listener of listeners) listener();
    });
  });
  return {
    pending: () => frame?.pendingDocument() ?? telling,
    onEnded: (listener) => void listeners.push(listener),
  };
}
