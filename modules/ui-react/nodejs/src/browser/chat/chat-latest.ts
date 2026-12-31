import { useEffect, useState } from "react";
import { ChatFailure, type ChatApi } from "./chat-protocol.js";

/** Where the reading of the caller's latest conversation stands; a failure waits for Try again. */
export type LatestRead = "pending" | "settled" | ChatFailure;

export interface Latest {
  /** Whether nothing is chosen yet, so nothing may be sent: a message sent now would start a conversation unasked. */
  unsettled: boolean;
  failure?: ChatFailure;
  retry: () => void;
  /** A new conversation was chosen instead; whatever the read answers is dropped. */
  settle: () => void;
}

/**
 * Reads the caller's most recent unarchived conversation once, as the chat comes into view, and hands it to `open`;
 * with none, or for a caller nobody has identified yet, the chat stays on a new one.
 */
export function useLatestConversation({
  api,
  wanted,
  inView,
  unidentified,
  open,
}: {
  api: ChatApi;
  wanted: boolean;
  inView: boolean;
  unidentified: () => boolean;
  open: (conversation: string) => void;
}): Latest {
  const [read, setRead] = useState<LatestRead>(wanted ? "pending" : "settled");
  useEffect(() => {
    if (read !== "pending" || !inView) return;
    // Asking what a caller nobody has been issued owns would issue one for nothing.
    if (unidentified()) return setRead("settled");
    const abort = new AbortController();
    void api.latestConversation(abort.signal).then(
      (conversation) => {
        if (abort.signal.aborted) return;
        if (conversation !== undefined) open(conversation);
        setRead("settled");
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        if (!(error instanceof ChatFailure)) throw error;
        setRead(error);
      },
    );
    return () => abort.abort();
  }, [read, inView]);
  return {
    unsettled: read !== "settled",
    ...(read instanceof ChatFailure ? { failure: read } : {}),
    retry: () => setRead("pending"),
    settle: () => setRead("settled"),
  };
}
