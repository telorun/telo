import table from "./file-extensions.json" with { type: "json" };

/** The media type each extension stands for, a copy of `ui`'s `conformance/file-extensions.json`, written by the same generator script. */
const EXTENSIONS: Readonly<Record<string, string>> = table.extensions;

/** What the media type of a file is worked out from. */
export interface FileFacts {
  name: string;
  /** The type the browser reports; `""` for none. */
  type: string;
}

/**
 * The media type of a file as Telo works it out, one for every renderer: the
 * type its extension maps to, else the browser's non-empty type (lower case,
 * without parameters), else none. Held to `conformance/file-admission.json`.
 */
export function mediaTypeOf(file: FileFacts): string | null {
  const dot = file.name.lastIndexOf(".");
  if (dot > 0 && dot < file.name.length - 1) {
    const extension = file.name.slice(dot + 1).toLowerCase();
    if (Object.hasOwn(EXTENSIONS, extension)) return EXTENSIONS[extension];
  }
  const reported = file.type.split(";")[0].trim().toLowerCase();
  return reported === "" ? null : reported;
}

/** Whether a media type is one of a list: an entry matches its own type exactly, `type/*` every subtype of `type`, and the full wildcard everything. */
export function matchesMediaType(accepted: readonly string[], mediaType: string): boolean {
  const actual = mediaType.toLowerCase();
  return accepted.some((each) => {
    const pattern = each.toLowerCase();
    return pattern === "*/*" || pattern === actual || (pattern.endsWith("/*") && actual.startsWith(pattern.slice(0, -1)));
  });
}

/**
 * What a picker is opened with for a field's `mediaTypes`: each entry followed
 * by every extension the table maps to it, in the table's order; nothing —
 * no filter — when none is written, one is the full wildcard, or one has no extension.
 */
export function pickerFilter(mediaTypes: readonly string[] | null): string[] | null {
  if (mediaTypes === null || mediaTypes.length === 0) return null;
  const filter: string[] = [];
  for (const entry of mediaTypes) {
    const extensions = Object.entries(EXTENSIONS)
      .filter(([, type]) => matchesMediaType([entry], type))
      .map(([extension]) => `.${extension}`);
    if (entry === "*/*" || extensions.length === 0) return null;
    filter.push(entry, ...extensions);
  }
  return filter;
}
