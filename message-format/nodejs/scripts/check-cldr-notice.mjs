/**
 * The `prepack` guard for the CLDR notice. The Unicode License V3 asks that its
 * notice travel with every copy of the data, so a tarball is refused unless:
 *
 * - `LICENSE-CLDR` sits beside `package.json` and is `message-format/cldr/LICENSE`;
 * - the shipped `src/cldr-data.ts` opens with the `/*! *\/` notice holding that text;
 * - `dist/cldr-data.js.LEGAL.txt` holds it, where the build moves the notice of the
 *   built file, which holds no comment.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const license = readFileSync(join(root, "..", "cldr", "LICENSE"), "utf8");
const failures = [];

const shipped = join(root, "LICENSE-CLDR");
if (!existsSync(shipped)) failures.push("LICENSE-CLDR is missing beside package.json.");
else if (readFileSync(shipped, "utf8") !== license) failures.push("LICENSE-CLDR is not message-format/cldr/LICENSE.");

const holds = {
  "src/cldr-data.ts": (text) => text.startsWith("/*!") && text.slice(0, text.indexOf("*/")).includes(license.trimEnd()),
  "dist/cldr-data.js.LEGAL.txt": (text) => text.includes(license.trimEnd()),
};
for (const [file, held] of Object.entries(holds)) {
  const path = join(root, file);
  if (!existsSync(path)) failures.push(`${file} is missing; build the package before packing it.`);
  else if (!held(readFileSync(path, "utf8"))) failures.push(`${file} does not hold the CLDR licence notice.`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`✗ ${failure}`);
  process.exit(1);
}
console.log("the CLDR licence notice ships with @telorun/message-format.");
