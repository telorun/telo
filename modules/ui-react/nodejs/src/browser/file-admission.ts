import { matchesMediaType, mediaTypeOf } from "./media-types.js";

/** What admission reads of a file. */
export interface AdmittedFile {
  name: string;
  type: string;
  size: number;
}

/** What a file field is held to beyond its model: the browser's own checks and the model's `maxItems`. */
export interface Admission {
  multiple: boolean;
  mediaTypes: readonly string[] | null;
  maxBytes: number | null;
  maxItems: number | null;
}

/** A pick or drop refused, by the keyword whose text words it; `params` are raw (`limit` in bytes, `allowed` as written). */
export type FileFinding =
  | { keyword: "mediaTypes"; params: { name: string; allowed: readonly string[] } }
  | { keyword: "maxBytes"; params: { name: string; limit: number } }
  | { keyword: "maxItems"; params: { limit: number } };

/** The first check a file fails: `mediaTypes`, then `maxBytes`. A file with no media type passes the first, the server judging. */
function failure(field: Admission, file: AdmittedFile): FileFinding | undefined {
  const type = mediaTypeOf(file);
  if (field.mediaTypes !== null && field.mediaTypes.length > 0 && type !== null && !matchesMediaType(field.mediaTypes, type)) {
    return { keyword: "mediaTypes", params: { name: file.name, allowed: field.mediaTypes } };
  }
  if (field.maxBytes !== null && file.size > field.maxBytes) return { keyword: "maxBytes", params: { name: file.name, limit: field.maxBytes } };
  return undefined;
}

/**
 * What a field holds after files are picked or dropped onto it, and what it
 * shows for those refused. A refused file never enters the value. On a list the
 * passing files are appended until `maxItems`, each beyond it refused under one
 * `maxItems` finding after every file's own; on a single file a passing file
 * replaces the held one, and a failing file or several at once are refused
 * with the held one kept. Held to `conformance/file-admission.json`.
 */
export function admit<T extends AdmittedFile>(field: Admission, held: readonly T[], picked: readonly T[]): { value: T[]; findings: FileFinding[] } {
  if (!field.multiple) {
    if (picked.length > 1) return { value: [...held], findings: [{ keyword: "maxItems", params: { limit: 1 } }] };
    const refused = picked.length === 1 ? failure(field, picked[0]) : undefined;
    if (refused) return { value: [...held], findings: [refused] };
    return { value: picked.length === 1 ? [picked[0]] : [...held], findings: [] };
  }
  const findings: FileFinding[] = [];
  const passing: T[] = [];
  for (const file of picked) {
    const refused = failure(field, file);
    if (refused) findings.push(refused);
    else passing.push(file);
  }
  const room = field.maxItems === null ? passing.length : Math.max(0, field.maxItems - held.length);
  if (passing.length > room) findings.push({ keyword: "maxItems", params: { limit: field.maxItems as number } });
  return { value: [...held, ...passing.slice(0, room)], findings };
}
