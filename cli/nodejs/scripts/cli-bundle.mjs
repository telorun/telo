/**
 * The one recipe that turns the CLI into a single CommonJS script. Two builds run
 * it: `build-bundle.mjs` writes `dist/telo.cjs`, which the `telo` bin loads, and
 * `build-standalone.mjs` the script a single-file executable embeds.
 *
 * What a bundle cannot discover at runtime is decided here:
 *
 *  - **Versions are baked** (`__TELO_BAKED_VERSIONS__`): no `package.json` of an
 *    inlined package is there to read. They key the kernel's caches, which are off
 *    for a version left undetermined, so one that does not resolve fails the build.
 *  - **A build that is not published bakes `checkout`**, the digest of its own text:
 *    its version names no code, so its caches are keyed by the code itself
 *    (`readCheckoutFingerprint`).
 *  - **`import.meta.url` is rewritten** to the script's own path. The output is
 *    CommonJS, where it does not exist.
 *  - **The bundle holds no comment and is ASCII**, as every JavaScript file telo
 *    ships (`shippedJavaScript`); the license notices of what it inlines are written
 *    beside it.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BUNDLE_NOTICES_SUFFIX, joinNotices, noticesBeside } from "../../../kernel/nodejs/src/controller-loaders/bundle-notices.ts";
import { legalCommentsOf, shippedJavaScript, shippedJavaScriptFaults } from "../../../kernel/nodejs/src/controller-loaders/shipped-javascript.ts";

const require = createRequire(import.meta.url);
export const CLI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(CLI_DIR, "..", "..");

/** The version of the kernel and of every package its cache keys read
 *  (`CACHE_KEY_PACKAGES`), resolved by the built kernel's own reader. */
export async function cacheKeyVersions() {
  const { CACHE_KEY_PACKAGES, readCacheKeyVersion } = await import(
    pathToFileURL(path.join(REPO_ROOT, "kernel", "nodejs", "dist", "runtime-versions.js")).href
  );
  const kernelManifest = path.join(REPO_ROOT, "kernel", "nodejs", "package.json");
  const versions = { "@telorun/kernel": JSON.parse(fs.readFileSync(kernelManifest, "utf8")).version };
  for (const { name, through } of CACHE_KEY_PACKAGES) {
    const version = readCacheKeyVersion(name);
    if (version === undefined) {
      throw new Error(
        `cannot determine the version of ${name}${through ? ` (through ${through})` : ""}, which a kernel cache key reads; ` +
          "a bundle built without it would run with that cache disabled",
      );
    }
    versions[name] = version;
  }
  return versions;
}

/**
 * Give a CommonJS `require('ws')` the CommonJS `ws`.
 *
 * The bundle resolves the `import` condition, under which `ws` answers with an
 * ESM wrapper exporting `WebSocketServer` and no `Server`. `@fastify/websocket`
 * — which carries the session byte channel — does `require('ws')` and then
 * reads `.Server` off it, so the bundled runner threw `WebSocket2.Server is not
 * a constructor` the moment a client attached, in the binary only.
 *
 * Resolved FROM THE IMPORTER rather than by walking a path of our own, so the
 * answer is whatever that consumer's own `require` would have produced and the
 * rule holds for any package that requires `ws`, at any depth, under any
 * `node_modules` layout. Dropping the `import` condition wholesale would fix
 * the class too, and break every package whose ESM entry is the one that works.
 */
const requireCjsResolution = {
  name: "cjs-require-resolution",
  setup(build) {
    build.onResolve({ filter: /^ws$/ }, (args) => {
      if (args.kind !== "require-call") return null;
      return { path: createRequire(args.importer).resolve("ws") };
    });
  },
};

/** Stands in the text where its digest goes, so the digest covers everything else. */
const CHECKOUT_PLACEHOLDER = "telo-checkout-fingerprint".padEnd(64, "_");

/**
 * Bundle `entry` to `outfile`, with the license notices of what it inlines at
 * `<outfile>.LEGAL.txt` when it inlines any. `published` is a build that IS the
 * release, which bakes no `checkout`; `conditions` go ahead of the ordinary export
 * conditions. Answers the paths written and esbuild's metafile, its paths relative
 * to the repository root.
 */
export async function bundleCli({ entry, outfile, versions, published, external = [], conditions = [], plugins = [] }) {
  const esbuild = require("esbuild");
  const baked = published ? versions : { ...versions, checkout: CHECKOUT_PLACEHOLDER };
  const result = await esbuild.build({
    metafile: true,
    // Metafile paths are relative to this, so a reader needs no knowledge of the caller's cwd.
    absWorkingDir: REPO_ROOT,
    plugins: [requireCjsResolution, ...plugins],
    entryPoints: [entry],
    outfile,
    write: false,
    legalComments: "external",
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    external,
    conditions: [...conditions, "import", "node"],
    logLevel: "warning",
    // esbuild's own `main.js`, inlined into the standalone executable, calls
    // `require.resolve("esbuild")` from `pkgForSomeOtherPlatform`, a branch that exists
    // only to word the error an install with the wrong platform package gets. The binary
    // never reaches it: the host names the executable through `ESBUILD_BINARY_PATH`
    // before the first build.
    logOverride: { "require-resolve-not-external": "silent" },
    define: {
      __TELO_BAKED_VERSIONS__: JSON.stringify(baked),
      // Rewritten rather than left to esbuild's empty substitute for CommonJS,
      // which would silently turn every anchored resolution into one rooted at
      // the process cwd.
      "import.meta.url": "__teloMetaUrl",
    },
    banner: { js: '"use strict";\nvar __teloMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
  });
  const legal = `${outfile}${BUNDLE_NOTICES_SUFFIX}`;
  const textOf = (file) => result.outputFiles.find((output) => output.path === file)?.text ?? "";
  const built = textOf(outfile);
  const code = shippedJavaScript(built, "commonjs");
  const [fault] = shippedJavaScriptFaults(code, "commonjs");
  if (fault) {
    throw new Error(`the bundle holds a ${fault.fault} at ${fault.line}:${fault.column}, which telo may not ship`);
  }
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  fs.writeFileSync(outfile, published ? code : withFingerprint(code));
  const inlined = Object.values(result.metafile.outputs).flatMap(({ inputs }) => Object.keys(inputs));
  const notices = joinNotices([
    textOf(legal),
    ...legalCommentsOf(built, "commonjs"),
    noticesBeside(inlined.map((input) => path.resolve(REPO_ROOT, input))).text,
  ]);
  if (notices === "") {
    fs.rmSync(legal, { force: true });
    return { script: outfile, metafile: result.metafile };
  }
  fs.writeFileSync(legal, notices);
  return { script: outfile, legal, metafile: result.metafile };
}

/** A bundle inlining no kernel holds no placeholder and is left as it is. */
function withFingerprint(code) {
  return code.replaceAll(CHECKOUT_PLACEHOLDER, createHash("sha256").update(code).digest("hex"));
}
