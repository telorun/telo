import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { COMMON_PERIODS } from "../../../dashboard/nodejs/src/period-presets.js";
import { parseAllDocuments } from "yaml";

// Internal: the names are this module's words for a list `dashboard` keeps, and a period with no word would be drawn blank.
it("names every period of the common list, in its order", () => {
  const documents = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), { logLevel: "silent" }).map((document) => document.toJS());
  const parts = documents.flatMap((document) => (document?.metadata?.name === "Api" ? document.resources : []));
  const worded = parts.filter(({ controlWords }) => controlWords).map(({ controlWords }) => Object.keys(controlWords.periods));
  const names = COMMON_PERIODS.map(({ name }) => name);
  expect(worded).toEqual([names, names]);
});
