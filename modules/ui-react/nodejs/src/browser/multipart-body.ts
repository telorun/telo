import { mediaTypeOf } from "./media-types.js";

const isFile = (value: unknown): value is File => typeof File !== "undefined" && value instanceof File;
const isScalar = (value: unknown): value is string | number | boolean => ["string", "number", "boolean"].includes(typeof value);

/** A name or filename inside a quoted header parameter, escaped as HTML form encoding does. */
const quoted = (text: string): string => text.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/** A multipart body, and the content type carrying its boundary. */
export interface MultipartBody {
  body: Blob;
  contentType: string;
}

/**
 * The body of a mutation whose `contentType` is `multipart/form-data`: one part
 * per property the caller leaves in. A file is a file part named by the
 * property, with its file name and the media type Telo works out; a list of
 * files or of scalars repeated parts in list order; a string a text part; any
 * other value one `application/json` part holding its JSON text, with no file
 * name. A property with no value is sent as nothing, which the caller has left
 * out. The body is a lazy `Blob` of its parts, so a file is never buffered.
 */
export function multipartBody(body: Record<string, unknown>): MultipartBody {
  const boundary = `----telo${[...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const pieces: BlobPart[] = [];
  const add = (name: string, content: BlobPart, headers: { filename?: string; type?: string } = {}) => {
    const disposition = `Content-Disposition: form-data; name="${quoted(name)}"${headers.filename === undefined ? "" : `; filename="${quoted(headers.filename)}"`}`;
    const type = headers.type === undefined ? "" : `\r\nContent-Type: ${headers.type}`;
    pieces.push(`--${boundary}\r\n${disposition}${type}\r\n\r\n`, content, "\r\n");
  };
  const addFile = (name: string, file: File) => add(name, file, { filename: file.name, type: mediaTypeOf(file) ?? "application/octet-stream" });
  for (const [name, value] of Object.entries(body)) {
    if (Array.isArray(value) && value.every((item) => isFile(item) || isScalar(item))) {
      for (const item of value) {
        if (isFile(item)) addFile(name, item);
        else add(name, String(item));
      }
    } else if (isFile(value)) addFile(name, value);
    else if (typeof value === "string") add(name, value);
    else add(name, JSON.stringify(value), { type: "application/json" });
  }
  pieces.push(`--${boundary}--\r\n`);
  return { body: new Blob(pieces), contentType: `multipart/form-data; boundary=${boundary}` };
}
