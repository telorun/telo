import type { ModuleFileClaim } from "@telorun/analyzer";
import { BUNDLE_NOTICES_SUFFIX } from "@telorun/kernel";

/** Where the license notices of what a built code entry point inlines are written. */
export const noticesPathOf = (entry: string): string => `${entry}${BUNDLE_NOTICES_SUFFIX}`;

/**
 * Refuse a module that declares a file where a built code entry point's notices are
 * written: the author's file would be replaced silently, or read as those notices.
 *
 * `declared` is every module-relative path the author's manifest puts in the
 * payload.
 */
export function assertNoticeNamesFree(claims: readonly ModuleFileClaim[], declared: Iterable<string>): void {
  const reserved = new Map<string, string>();
  for (const claim of claims) {
    if ((claim.role === "controller" || claim.role === "library") && claim.localPath) {
      reserved.set(noticesPathOf(claim.path), claim.path);
    }
  }
  if (reserved.size === 0) return;
  for (const file of declared) {
    const entry = reserved.get(file);
    if (entry === undefined) continue;
    throw new Error(
      `'${file}' is a reserved name: building '${entry}' writes the license notices of the code ` +
        `it inlines there. Rename the file, or stop declaring it.`,
    );
  }
}
