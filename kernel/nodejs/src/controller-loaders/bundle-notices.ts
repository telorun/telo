import { existsSync, readFileSync } from "node:fs";

/** Suffix of the file holding the license notices of a shipped JavaScript file, whose
 *  own text holds no comment. Beside a built code entry point the name is reserved: no
 *  author-declared file may sit at `<entry path><suffix>`. */
export const BUNDLE_NOTICES_SUFFIX = ".LEGAL.txt";

/**
 * The notices standing beside the files a bundle inlines, which the bundler reads
 * nothing of. `files` are absolute paths; each notice is named by its file's path
 * inside `node_modules`, else by the file's name, so the text says nothing of where it
 * was built.
 *
 * Erasable TypeScript, because the repository's build scripts import this file as it is.
 */
export function noticesBeside(files: Iterable<string>): { readonly files: string[]; readonly text: string } {
  const read: string[] = [];
  const notices: string[] = [];
  for (const file of files) {
    const beside = `${file}${BUNDLE_NOTICES_SUFFIX}`;
    if (!existsSync(beside)) continue;
    read.push(beside);
    const path = file.replace(/\\/g, "/");
    const dependency = path.lastIndexOf("/node_modules/");
    const name = dependency === -1 ? path.slice(path.lastIndexOf("/") + 1) : path.slice(dependency + "/node_modules/".length);
    notices.push(`${name}:\n${readFileSync(beside, "utf8").trim()}`);
  }
  return { files: read, text: notices.join("\n\n") };
}

/** One notices text of several, each kept once; empty when they are. */
export function joinNotices(notices: readonly string[]): string {
  const kept: string[] = [];
  for (const notice of notices.map((text) => text.trim())) {
    if (notice !== "" && !kept.some((held) => held.includes(notice))) kept.push(notice);
  }
  return kept.length === 0 ? "" : `${kept.join("\n\n")}\n`;
}
