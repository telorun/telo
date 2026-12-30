import type { PageIdentity } from "../identity.js";
import { unansweredError, type OwnText } from "../ui-error.js";
import { ChatFailure, problemFailure, type Attachment, type ChatApi, type ChatSpec } from "./chat-protocol.js";
import type { Say } from "../texts.js";
import { sizeText } from "../byte-size.js";
import { matchesMediaType, mediaTypeOf } from "../media-types.js";

type Offer = NonNullable<ChatSpec["attachments"]>;

/**
 * Why a file may not be attached, as the renderer's text naming it, or nothing
 * when it may: judged against the endpoint's offer before anything is uploaded.
 */
export function refusalOf(file: { name: string; type: string; size: number }, offer: Offer, held: number, lang: string): OwnText | undefined {
  if (held >= offer.maxPerMessage) return { key: "chatAttachmentTooMany", values: { limit: offer.maxPerMessage } };
  // A file of no media type matches only an entry accepting every type.
  const type = mediaTypeOf(file) ?? "";
  const entry = offer.accepts.find((each) => matchesMediaType(each.mediaTypes, type));
  if (!entry) return { key: "chatAttachmentWrongType", values: { name: file.name } };
  if (file.size > entry.maxBytes) return { key: "chatAttachmentTooLarge", values: { name: file.name, limit: sizeText(entry.maxBytes, lang) } };
  return undefined;
}

/** What an upload in progress reports. */
export interface UploadHandle {
  done: Promise<Attachment>;
  abort(): void;
}

/** One attempt at the upload, answered as `fetch` would answer it; a request that got no response fails. */
function post(url: string, file: File, authorization: string | undefined, say: Say, signal: AbortSignal, onProgress: (percent: number) => void): Promise<Response> {
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException("aborted", "AbortError");
    if (signal.aborted) return reject(aborted());
    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.withCredentials = false;
    request.setRequestHeader("accept", "application/json");
    if (authorization !== undefined) request.setRequestHeader("authorization", authorization);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(99, Math.floor((event.loaded / event.total) * 100)));
    };
    request.onerror = () => reject(new ChatFailure("ERR_UI_REQUEST_FAILED", say("requestFailed", { reason: request.statusText || "network error" })));
    request.onabort = () => reject(aborted());
    request.onload = () => resolve(new Response(request.responseText || null, { status: request.status }));
    signal.addEventListener("abort", () => request.abort(), { once: true });
    const form = new FormData();
    form.append("file", new File([file], file.name, { type: mediaTypeOf(file) ?? "application/octet-stream" }), file.name);
    request.send(form);
  });
}

/**
 * `POST /attachments`, one file as `multipart/form-data`, reporting progress.
 * A request cannot report its upload through `fetch`, so this one is an
 * `XMLHttpRequest`, sent to the same address with the page's credential.
 */
export function uploadFile(api: ChatApi, identity: PageIdentity, file: File, say: Say, onProgress: (percent: number) => void): UploadHandle {
  const abort = new AbortController();
  const upload = async (): Promise<Attachment> => {
    const url = api.url("/attachments");
    let response: Response;
    try {
      response = await identity.authorized(url, (authorization) => post(url, file, authorization, say, abort.signal, onProgress));
    } catch (error) {
      if (error instanceof ChatFailure || (error instanceof DOMException && error.name === "AbortError")) throw error;
      const failed = unansweredError(error, say);
      throw new ChatFailure(failed.code as string, failed.message as string);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      // A body that is not JSON: the status alone is the report.
    }
    if (!response.ok) throw problemFailure(response.status, body, say);
    if (body === undefined) throw new ChatFailure("ERR_UI_RESPONSE_INVALID", say("answerNotJson"), response.status);
    return api.attachmentOf(body);
  };
  return { done: upload(), abort: () => abort.abort() };
}
