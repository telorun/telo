import { fileURLToPath } from "node:url";
import type { ChildCommand } from "../src/child-process-run.js";

/** What a test kernel's children run in: this package's sources, in child mode. */
export const CHILD_COMMAND: ChildCommand = {
  command: process.execPath,
  args: [fileURLToPath(new URL("./__fixtures__/runtime-child/entry.mjs", import.meta.url))],
};
