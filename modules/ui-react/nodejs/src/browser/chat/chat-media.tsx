import { useEffect, useState, type MouseEvent, type RefObject } from "react";
import { useHost, useHostStore } from "../host.js";
import { MediaViewer } from "../media-viewer.js";
import { ErrorNode } from "../nodes.js";
import { useSay } from "../texts.js";
import { errorSpec, networkError, responseError, type ErrorSpec } from "../ui-error.js";

/*
 * A browser loads media by address and cannot send `Authorization`, so a page
 * holding a token fetches an attachment itself and draws or saves it from an
 * object URL. A page holding none keeps plain addresses.
 */

export type MediaKind = "image" | "audio" | "video";

/** An attachment's content, or why it could not be read; neither while it is on its way. */
export interface MediaContent {
  src?: string;
  failure?: ErrorSpec;
}

type Fetch = (address: string, init: RequestInit) => Promise<Response>;

/** An attachment as one kind and type draws it. */
interface Drawing {
  content: MediaContent;
  listeners: Set<() => void>;
}

/** One fetched attachment, held while anything draws it. */
interface Held {
  holders: number;
  abort: AbortController;
  bytes: Promise<Blob>;
  drawings: Map<string, Drawing>;
}

const holdings = new WeakMap<object, Map<string, Held>>();

/** The answer's bytes, where the server answered with them. */
async function fetched(fetch: Fetch, address: string, signal: AbortSignal): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(address, { signal });
  } catch (error) {
    throw networkError(error);
  }
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

const read = (blob: Blob, as: "readAsDataURL" | "readAsText"): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader[as](blob);
  });

/**
 * The address a fetched attachment is drawn from, by the type its part declares, else the answer's. An object URL is of
 * this page's origin, so one a viewer can open as a document must not run there: only a well-formed type of the kind
 * drawn is kept, and an SVG, which scripts, goes as a `data:` URL, whose origin is its own. An image of no declared
 * type that starts as markup is taken for an SVG, which a browser draws from no other type.
 */
async function drawnFrom(blob: Blob, kind: MediaKind, declared: string | undefined): Promise<string> {
  const type = (declared || blob.type).split(";")[0].trim().toLowerCase();
  const untyped = type === "" || type === "application/octet-stream";
  if (kind === "image" && (type === "image/svg+xml" || (untyped && (await read(blob.slice(0, 256), "readAsText")).trimStart().startsWith("<")))) {
    return read(new Blob([blob], { type: "image/svg+xml" }), "readAsDataURL");
  }
  const kept = new RegExp(`^${kind}/[a-z0-9][a-z0-9.+-]*$`).test(type) && !type.endsWith("xml");
  return URL.createObjectURL(new Blob([blob], { type: kept ? type : "application/octet-stream" }));
}

const release = (src: string | undefined) => {
  if (src?.startsWith("blob:")) URL.revokeObjectURL(src);
};

/**
 * Holds the attachment at `address` for one drawing of it, `changed` told as it arrives; the answer lets it go. Every
 * drawing of one address shares one request.
 */
function hold(owner: object, fetch: Fetch, address: string, kind: MediaKind, declared: string | undefined, changed: (content: MediaContent) => void): () => void {
  const attachments = holdings.get(owner) ?? new Map<string, Held>();
  holdings.set(owner, attachments);
  let held = attachments.get(address);
  if (!held) {
    const abort = new AbortController();
    held = { holders: 0, abort, bytes: fetched(fetch, address, abort.signal), drawings: new Map() };
    attachments.set(address, held);
  }
  const own = held;
  const key = `${kind} ${declared ?? ""}`;
  let drawing = own.drawings.get(key);
  if (!drawing) {
    const made: Drawing = { content: {}, listeners: new Set() };
    drawing = made;
    own.drawings.set(key, made);
    const answer = (content: MediaContent) => {
      made.content = content;
      for (const listener of made.listeners) listener();
    };
    const { signal } = own.abort;
    void own.bytes
      .then((blob) => drawnFrom(blob, kind, declared))
      .then(
        // An answer arriving after the last drawing left is released at once.
        (src) => (signal.aborted ? release(src) : answer({ src })),
        (error: unknown) => signal.aborted || answer({ failure: errorSpec(error, "ERR_UI_REQUEST_FAILED") }),
      );
  }
  const shown = drawing;
  const listener = () => changed(shown.content);
  own.holders += 1;
  shown.listeners.add(listener);
  changed(shown.content);
  return () => {
    shown.listeners.delete(listener);
    own.holders -= 1;
    // A failure is not kept: the next drawing asks again.
    if (own.holders > 0) return;
    attachments.delete(address);
    own.abort.abort();
    for (const each of own.drawings.values()) release(each.content.src);
  };
}

/** Whether `address` is fetched with the page's token rather than loaded by the browser. */
export function useCredentialed(address: string | undefined): boolean {
  const { identity } = useHostStore();
  return address !== undefined && address.startsWith("/") && identity.holdsToken();
}

/** What an attachment at `address`, of the type its part declares, is drawn from, read once `wanted`. */
export function useMediaContent(address: string | undefined, kind: MediaKind, wanted: boolean, mediaType?: string): MediaContent {
  const { identity } = useHostStore();
  const host = useHost();
  const credentialed = useCredentialed(address);
  const [read, setRead] = useState<MediaContent & { address?: string }>({});
  useEffect(() => {
    if (!credentialed || !wanted) return;
    return hold(identity, host.fetch, address as string, kind, mediaType, (content) => setRead({ address, ...content }));
  }, [identity, address, kind, mediaType, credentialed, wanted]);
  if (!credentialed) return { src: address };
  return read.address === address ? { src: read.src, failure: read.failure } : {};
}

/** Whether `element` has come within a viewport of the screen; at once where that cannot be observed. */
export function useCameNear(element: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !element.current) return;
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setNear(true), { rootMargin: "100% 0px" });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [near]);
  return near;
}

/** Saves bytes to disk under `name`, as a type a browser never opens as a page. */
function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url));
}

/** A file a message holds, saved to disk when followed. */
export function AttachedFile({ src, name }: { src: string; name: string }) {
  const say = useSay();
  const host = useHost();
  const credentialed = useCredentialed(src);
  const [failure, setFailure] = useState<ErrorSpec>();
  const follow = async (event: MouseEvent) => {
    if (!credentialed) return;
    event.preventDefault();
    setFailure(undefined);
    try {
      save(await fetched(host.fetch, src, new AbortController().signal), name);
    } catch (error) {
      setFailure(errorSpec(error, "ERR_UI_REQUEST_FAILED"));
    }
  };
  return (
    <>
      {/* A middle click would open the address as a page, without the credential. */}
      <a data-telo-part="chat-attachment" href={src} download={name} onClick={follow} onAuxClick={(event) => credentialed && event.preventDefault()}>
        {say("chatAttachmentOpen", { name })}
      </a>
      {failure && <ErrorNode error={failure} />}
    </>
  );
}

/** The viewer over pictures of an endpoint, the one shown read as its thumbnail is. */
export function ChatMediaViewer({ items, index, onIndex, onClose }: { items: readonly { src: string; name: string; mediaType?: string }[]; index: number; onIndex: (index: number) => void; onClose: () => void }) {
  const content = useMediaContent(items[index]?.src, "image", true, items[index]?.mediaType);
  return <MediaViewer items={items.map((item, at) => (at === index ? { name: item.name, ...content } : item))} index={index} onIndex={onIndex} onClose={onClose} />;
}
