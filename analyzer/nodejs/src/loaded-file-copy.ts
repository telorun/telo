import type { LoadedFile } from "./loaded-types.js";

/**
 * A copy of `file` with `changes` in place of its own. Copied by descriptor,
 * never spread: a file reads its YAML documents through getters, and a spread
 * would parse them and keep what it read.
 */
export function copyLoadedFile(file: LoadedFile, changes: Partial<LoadedFile>): LoadedFile {
  return Object.defineProperties(
    {},
    { ...Object.getOwnPropertyDescriptors(file), ...Object.getOwnPropertyDescriptors(changes) },
  ) as LoadedFile;
}
