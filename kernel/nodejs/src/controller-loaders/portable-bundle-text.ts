import { readFileSync } from "node:fs";
import * as nodePath from "node:path";

/** What a build {@link portableBundleText} reads is built with, beside its own options:
 *  an input's path is written as it is, never escaped. */
export const PORTABLE_BUNDLE_OPTIONS = { charset: "utf8" } as const;

/**
 * A built bundle's text with nothing of where it was built.
 *
 * esbuild spells every input by its path from the working directory, in the
 * comment above the code it came from and as the property name of a wrapped
 * module — both inert. `portableBundleText` respells each: a dependency as
 * `<package>@<version>/<path inside the package>`, read from the package's own
 * `package.json`, anything else by its file name. The same sources then give the
 * same bytes from any working directory, any checkout and any installer's layout
 * of `node_modules` (hoisted, nested, a virtual store, or packages fetched by
 * their lockfile entries). `absolute` turns an input as esbuild names it into
 * its path on disk.
 */
export function portableBundleText(text: string, inputs: Iterable<string>, absolute: (input: string) => string): string {
  const spelled = new Map<string, string>();
  const versions = new Map<string, string | undefined>();
  for (const input of inputs) spelled.set(input, portableName(input, absolute, versions));
  return text
    .split("\n")
    .map((line) => portableLine(line, spelled))
    .join("\n");
}

const COMMENT = /^(\s*)(?:\/\/ (.*)|\/\* (.*) \*\/)$/;
const WRAPPER = /^(\s*)("(?:[^"\\]|\\.)*")(\(.*)$/;

function portableLine(line: string, spelled: ReadonlyMap<string, string>): string {
  const comment = COMMENT.exec(line);
  if (comment) {
    const name = spelled.get((comment[2] ?? comment[3])!);
    if (name === undefined) return line;
    return comment[2] === undefined ? `${comment[1]}/* ${name} */` : `${comment[1]}// ${name}`;
  }
  const wrapper = WRAPPER.exec(line);
  if (wrapper) {
    const name = spelled.get(unquoted(wrapper[2]!));
    if (name !== undefined) return `${wrapper[1]}${JSON.stringify(name)}${wrapper[3]}`;
  }
  return line;
}

function unquoted(literal: string): string {
  try {
    return JSON.parse(literal) as string;
  } catch {
    // A JavaScript escape JSON has none of is no input path's spelling.
    return literal;
  }
}

/** `(disabled):` and other namespaces keep their prefix. */
function portableName(
  input: string,
  absolute: (input: string) => string,
  versions: Map<string, string | undefined>,
): string {
  const namespace = /^(\([a-z-]+\)|[a-z][a-z-]+):(?![\\/])/.exec(input)?.[0] ?? "";
  const path = input.slice(namespace.length).replace(/\\/g, "/");
  const dependency = path.lastIndexOf("node_modules/");
  const atSegment = dependency === 0 || path[dependency - 1] === "/";
  if (dependency === -1 || !atSegment) return namespace + path.slice(path.lastIndexOf("/") + 1);
  const inside = path.slice(dependency + "node_modules/".length).split("/");
  const nameLength = inside[0]!.startsWith("@") ? 2 : 1;
  const name = inside.slice(0, nameLength).join("/");
  const rest = inside.slice(nameLength).join("/");
  const file = absolute(input.slice(namespace.length));
  const segments = file.split(nodePath.sep).length - (rest === "" ? 0 : rest.split("/").length);
  const root = file.split(nodePath.sep).slice(0, segments).join(nodePath.sep);
  if (!versions.has(root)) versions.set(root, packageVersion(root));
  const version = versions.get(root);
  return `${namespace}${name}${version === undefined ? "" : `@${version}`}/${rest}`;
}

/** The version a package's own `package.json` states; none when it states none. */
function packageVersion(root: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(nodePath.join(root, "package.json"), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  const { version } = JSON.parse(text) as { version?: unknown };
  return typeof version === "string" ? version : undefined;
}
