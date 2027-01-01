import { createContext, useContext, useEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { useHostStore } from "../host.js";
import type { DrawImage, ImageToDraw } from "../markdown/markdown-node.js";
import { ErrorNode } from "../nodes.js";
import { attachmentAddress, partName, type Block, type SentFile } from "./chat-blocks.js";
import { useCameNear, useCredentialed, useMediaContent } from "./chat-media.js";
import type { Entry } from "./chat-protocol.js";

/** The `basePath` of the endpoint whose transcript is drawn, which a relative attachment reference resolves under. */
export const BasePathContext = createContext("");

/** Opens the viewer at a picture of the transcript, by its id. */
export const ViewerContext = createContext<(id: string) => void>(() => undefined);

/** A picture of the conversation, in the order the transcript draws it. */
export interface Picture {
  id: string;
  /** The attachment's address, or a local preview of it. */
  src: string;
  /** The file's name, which names the picture. */
  name: string;
  /** The type its part declares. */
  mediaType?: string;
}

/** Where an attachment's address is read from: the host's address for an app-relative one, else nowhere. */
export type MediaSource = (url: string) => string | undefined;

/** Reads attachments of the endpoint at `basePath`, whose relative references resolve under it. */
export function useMediaSource(basePath: string): MediaSource {
  const store = useHostStore();
  return useMemo(
    () => (url) => {
      const address = attachmentAddress(basePath, url);
      return address.startsWith("/") ? store.localHref(address) : undefined;
    },
    [store, basePath],
  );
}

/** Reads attachments of the endpoint a chat above this draws. */
export const useChatMediaSource = (): MediaSource => useMediaSource(useContext(BasePathContext));

/** The ids tell where a picture stands: a stored entry's part, the live turn's block, or a file the live user message sent. */
export const entryPictureId = (entry: string, index: number) => `e:${entry}:${index}`;
export const livePictureId = (index: number) => `l:${index}`;
export const sentPictureId = (index: number) => `u:${index}`;

/** The pictures among a stored entry's parts. */
export function entryPictures(entry: Entry, source: MediaSource): Picture[] {
  return entry.parts.flatMap((part, index) => {
    if (part.type !== "image") return [];
    const media = part as { url: string; name?: string; mediaType?: string };
    const src = source(media.url);
    return src === undefined ? [] : [{ id: entryPictureId(entry.id, index), src, name: partName(media), mediaType: media.mediaType }];
  });
}

/** The pictures among the blocks of the live turn, or of a subagent run's steps, each under the id `idOf` its place. */
export function livePictures(blocks: readonly Block[], source: MediaSource, idOf: (index: number) => string = livePictureId): Picture[] {
  return blocks.flatMap((block, index) => {
    if (block.kind !== "part" || block.part.type !== "image") return [];
    const media = block.part as { url: string; name?: string; mediaType?: string };
    const src = source(media.url);
    return src === undefined ? [] : [{ id: idOf(index), src, name: partName(media), mediaType: media.mediaType }];
  });
}

/** Where a file the user sent is read from while its turn runs: the local preview, else the server's address. */
export const sentSource = (file: SentFile, source: MediaSource): string | undefined => file.preview ?? (file.url === undefined ? undefined : source(file.url));

/** The pictures among the files the live user message sent. */
export function sentPictures(files: readonly SentFile[], source: MediaSource): Picture[] {
  return files.flatMap((file, index) => {
    const src = file.image ? sentSource(file, source) : undefined;
    return src === undefined ? [] : [{ id: sentPictureId(index), src, name: file.name, mediaType: file.mediaType }];
  });
}

/** A picture drawn as a fixed-size thumbnail that opens the viewer; it takes the focus when pressed, so the viewer returns it. */
export function Thumbnail({ part, src, name, mediaType, onOpen }: { part: "chat-image" | "chat-attachment-thumbnail"; src: string; name: string; mediaType?: string; onOpen: () => void }) {
  const open = (element: HTMLElement) => {
    element.focus();
    onOpen();
  };
  const element = useRef<HTMLImageElement>(null);
  const content = useMediaContent(src, "image", useCameNear(element), mediaType);
  if (content.failure) return <ErrorNode error={content.failure} />;
  return (
    <img
      ref={element}
      data-telo-part={part}
      src={content.src}
      alt={name}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      role="button"
      tabIndex={0}
      onClick={(event: MouseEvent<HTMLImageElement>) => open(event.currentTarget)}
      onKeyDown={(event: KeyboardEvent<HTMLImageElement>) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open(event.currentTarget);
      }}
    />
  );
}

/**
 * The attachment of the endpoint at `endpoint` that `src` names, resolved as the browser resolves it: this origin, and
 * a path that is exactly one conversation's one attachment. Its query and fragment are no part of it.
 */
function attachmentNamed(endpoint: string, src: string): string | undefined {
  const url = new URL(src, window.location.href);
  if (url.origin !== window.location.origin) return undefined;
  const base = new URL(endpoint, window.location.href).pathname.replace(/\/+$/, "");
  if (!url.pathname.startsWith(`${base}/`)) return undefined;
  const named = /^\/conversations\/([^/]+)\/attachments\/([^/]+)$/.exec(url.pathname.slice(base.length));
  // An encoded separator is one segment here and need not be to whatever reads the path next.
  return named && !named.slice(1).some((segment) => /%2f|%5c/i.test(segment)) ? url.pathname : undefined;
}

/**
 * A reply's image naming an attachment, read as an attachment is. Its address may be the model's invention, so a read
 * that fails leaves the alt text and is only reported.
 */
function ReplyImage({ address, src, alt, title }: ImageToDraw & { address: string }) {
  const store = useHostStore();
  const element = useRef<HTMLImageElement>(null);
  const credentialed = useCredentialed(address);
  const content = useMediaContent(address, "image", useCameNear(element));
  const failed = content.failure?.code;
  useEffect(() => {
    if (failed !== undefined) store.report(`The image at '${address}' could not be read: ${failed}.`);
  }, [address, failed]);
  if (failed !== undefined) return <>{alt}</>;
  return <img ref={element} data-telo-part="markdown-image" src={credentialed ? content.src : src} alt={alt} title={title} loading="lazy" referrerPolicy="no-referrer" />;
}

/**
 * How a chat draws the images of its Markdown. Only one naming an attachment of this endpoint is ever read with the
 * page's token: any other address was chosen by whoever wrote the text, and is loaded by address as Markdown loads it.
 */
export function useReplyImage(): DrawImage {
  const store = useHostStore();
  const basePath = useContext(BasePathContext);
  return (image) => {
    const endpoint = store.localHref(basePath.replace(/\/+$/, "") || "/");
    const address = endpoint === undefined ? undefined : attachmentNamed(endpoint, image.src);
    return address === undefined ? undefined : <ReplyImage {...image} address={address} />;
  };
}
