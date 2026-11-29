import { parse } from "yaml";
import { BUILTIN_VOCABULARY_ARCHIVE } from "./builtin-vocabulary/index.js";
import type { BuiltinBrowserEntry } from "./builtin-vocabulary.js";

/**
 * The browser entries this telo release ships, read from the archive's
 * `browserEntries` section (`kernel/specs/builtin-vocabulary.md`). Only the
 * root document is parsed — the archive's closure is `readBuiltinVocabulary`'s
 * to judge, and the rendered archive is held to it by the build.
 */
let entries: readonly BuiltinBrowserEntry[] | undefined;

export function builtinBrowserEntries(): readonly BuiltinBrowserEntry[] {
  if (entries) return entries;
  const end = BUILTIN_VOCABULARY_ARCHIVE.indexOf("\n---\n");
  const root = parse(end === -1 ? BUILTIN_VOCABULARY_ARCHIVE : BUILTIN_VOCABULARY_ARCHIVE.slice(0, end)) as {
    browserEntries?: Record<string, BuiltinBrowserEntry>;
  };
  entries = Object.values(root.browserEntries ?? {});
  return entries;
}
