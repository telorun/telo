/** A list of runner run ids kept per workspace for the session that reported
 *  them. A session's event stream replays every run it held, so a reload meets
 *  the same ids again; a different session reports none of them, so its set
 *  replaces the old one. */

/** The newest ids kept; a session's history rarely names this many runs. */
const MAX_REMEMBERED = 500;

interface Stored {
  sessionId: string;
  runIds: string[];
}

export interface RememberedRunIds {
  /** The run ids remembered for the workspace's session. */
  get(workspaceKey: string, sessionId: string): Set<string>;
  remember(workspaceKey: string, sessionId: string, runIds: Iterable<string>): void;
}

/** `prefix` is the `localStorage` key prefix; `what` names the list in warnings. */
export function rememberedRunIds(prefix: string, what: string): RememberedRunIds {
  const keyFor = (workspaceKey: string) => `${prefix}${encodeURIComponent(workspaceKey)}`;

  function read(workspaceKey: string): Stored | null {
    const key = keyFor(workspaceKey);
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    try {
      const value = JSON.parse(raw) as Partial<Stored> | null;
      if (
        value !== null &&
        typeof value === "object" &&
        typeof value.sessionId === "string" &&
        Array.isArray(value.runIds) &&
        value.runIds.every((id) => typeof id === "string")
      ) {
        return { sessionId: value.sessionId, runIds: value.runIds };
      }
    } catch {
      // reported below with the rest of the unreadable cases
    }
    console.warn(`Ignoring an unreadable list of ${what} stored at ${key}.`);
    return null;
  }

  const get = (workspaceKey: string, sessionId: string): Set<string> => {
    const stored = read(workspaceKey);
    return new Set(stored?.sessionId === sessionId ? stored.runIds : []);
  };

  return {
    get,
    remember(workspaceKey, sessionId, runIds) {
      const kept = get(workspaceKey, sessionId);
      for (const id of runIds) {
        kept.delete(id);
        kept.add(id);
      }
      localStorage.setItem(
        keyFor(workspaceKey),
        JSON.stringify({ sessionId, runIds: [...kept].slice(-MAX_REMEMBERED) } satisfies Stored),
      );
    },
  };
}
