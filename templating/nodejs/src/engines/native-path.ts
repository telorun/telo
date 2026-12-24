import type { TemplatingEngine } from "../engine.js";
import { NATIVE_PATH_ENGINE, makeTaggedSentinel } from "../sentinel.js";
import { GLOB_CHARS, URI_SCHEME } from "./include.js";

/** What a `!native-path` source names: a `native:` entry's name, and a path inside
 *  a directory entry (`/` separated, `.` and `..` folded out) when it goes on. */
export interface NativePathTarget {
  readonly name: string;
  readonly path?: string;
}

/** A `native:` entry's name, as the block's own reader accepts one. */
const NATIVE_NAME = /^[a-z0-9][a-z0-9_.-]*$/;

/**
 * Read `<name>[/<path>]`, or say why the source is not that.
 *
 * Pure string work, as an include path's grammar is: the first segment is the
 * entry and the rest is measured from it, so `..` past the entry is an escape
 * wherever the entry's files are. Which names there are is the caller's to know.
 */
export function parseNativePath(source: string): { target: NativePathTarget } | { refusal: string } {
  const raw = source.trim();
  if (raw === "") {
    return {
      refusal: "!native-path names nothing. Write a native: entry's name, and a path inside it where the entry is a directory.",
    };
  }
  const refuse = (why: string) => ({ refusal: `!native-path '${raw}' ${why}` });
  if (URI_SCHEME.test(raw) || /^[/\\]/.test(raw)) {
    return refuse("is a location of its own. Start it with the name of a native: entry.");
  }
  if (GLOB_CHARS.test(raw)) return refuse("looks like a pattern. It names one file or directory.");
  const [name, ...segments] = raw.split(/[/\\]+/) as [string, ...string[]];
  if (!NATIVE_NAME.test(name)) {
    return refuse(
      `starts with '${name}', which cannot name a native: entry. A name is lowercase letters, digits, ` +
        `'.', '-' or '_', starting with a letter or digit.`,
    );
  }
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") out.push(segment);
    else if (out.pop() === undefined) return refuse(`climbs out of the native entry ${name}.`);
  }
  return { target: out.length === 0 ? { name } : { name, path: out.join("/") } };
}

/**
 * The `!native-path` engine — a file or directory a `native:` entry ships for the
 * running platform, by its absolute path: the entry itself, or what lies inside a
 * directory entry.
 *
 * It claims no file, since `native:` already does, and reports nothing: whether a
 * name is declared, and whether anything reads the tag where it stands, are facts
 * of the module, so the analyzer judges the whole tag ({@link parseNativePath}
 * being its grammar) and the kernel resolves it at resource creation.
 */
export const nativePathEngine: TemplatingEngine = {
  name: NATIVE_PATH_ENGINE,

  compile(source) {
    return makeTaggedSentinel(NATIVE_PATH_ENGINE, source);
  },

  producedType() {
    return { type: "string", "x-telo-type": "Telo.HostPath" };
  },

  analyze() {
    return { diagnostics: [], calls: [] };
  },
};
