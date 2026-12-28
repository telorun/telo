import * as fs from "node:fs/promises";
import * as path from "node:path";

/** Where Node looks up what a `.js` file beneath a directory is. */
export const ES_MODULE_SCOPE_FILE = "package.json";

/**
 * Mark every `.js` file beneath `directory` an ES module. A controller may
 * import a built browser entry, and Node reads a `.js` file by the nearest
 * `package.json` above it: without this one that is the user's own, where
 * `"type": "commonjs"` fails the import.
 */
export async function writeEsModuleScope(directory: string): Promise<void> {
  await fs.writeFile(path.join(directory, ES_MODULE_SCOPE_FILE), `${JSON.stringify({ type: "module" })}\n`);
}
