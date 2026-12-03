/** What a build {@link portableBundleText} reads is built with, beside its own options:
 *  an input's path is written as it is, never escaped. */
export const PORTABLE_BUNDLE_OPTIONS = { charset: "utf8" } as const;

/**
 * A built bundle's text with nothing of where it was built.
 *
 * esbuild spells every input by its path from the working directory, in the
 * comment above the code it came from and as the property name of a wrapped
 * module — both inert. `portableBundleText` respells each: a dependency by its
 * path from its own `node_modules`, anything else by its file name. The same
 * sources then give the same bytes from any working directory and any checkout.
 */
export function portableBundleText(text: string, inputs: Iterable<string>): string {
  const spelled = new Map<string, string>();
  for (const input of inputs) spelled.set(input, portableName(input));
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
function portableName(input: string): string {
  const namespace = /^(\([a-z-]+\)|[a-z][a-z-]+):(?![\\/])/.exec(input)?.[0] ?? "";
  const path = input.slice(namespace.length).replace(/\\/g, "/");
  const dependency = path.lastIndexOf("node_modules/");
  const atSegment = dependency === 0 || path[dependency - 1] === "/";
  return namespace + (dependency !== -1 && atSegment ? path.slice(dependency) : path.slice(path.lastIndexOf("/") + 1));
}
