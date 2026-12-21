#!/usr/bin/env node
// Copies `docs/authoring-primer.md` into the authoring agent's chat library.
//
// The published page is the only copy of the Telo half of the agent's system
// prompt; the library can embed a file of its own only, so it gets a staged one.
// The destination is gitignored.
//
// Usage: node scripts/stage-authoring-primer.mjs

import { copyFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "docs", "authoring-primer.md");
const LIBRARY = join(ROOT, "apps", "authoring-agent", "chat");

// An image build that admits no authoring agent into its context has nothing to
// stage; one that does must admit the source too.
if (existsSync(LIBRARY)) {
  if (!existsSync(SOURCE)) {
    console.error(
      `stage-authoring-primer: '${SOURCE}' does not exist. It is the Telo half of the authoring ` +
        "agent's system prompt — if this is a container or package build, its file allowlist " +
        "has to include 'docs/authoring-primer.md'.",
    );
    process.exit(1);
  }
  copyFileSync(SOURCE, join(LIBRARY, "authoring-primer.md"));
  console.log("stage-authoring-primer: docs/authoring-primer.md → apps/authoring-agent/chat/");
}
