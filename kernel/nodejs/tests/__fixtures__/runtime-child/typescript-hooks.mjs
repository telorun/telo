// Loads the kernel's TypeScript sources in a plain Node process, as vitest does
// for the test itself: `.js` specifiers reach their `.ts` file, workspace
// packages resolve through their `source` export condition, and each file is
// transformed with esbuild, the kernel's own optional dependency.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, enableCompileCache, registerHooks } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { transformSync } = createRequire(new URL("../../../package.json", import.meta.url))("esbuild");

// Every child of every test transforms the same files: each transform is kept
// by the digest of its source, as V8 keeps the compiled code.
const cache = join(tmpdir(), `telo-kernel-test-children-${userInfo().uid}`);
mkdirSync(cache, { recursive: true });
enableCompileCache(join(cache, "v8"));

function transformed(file) {
  const text = readFileSync(file, "utf8");
  const entry = join(cache, `${createHash("sha256").update(file).update("\0").update(text).digest("hex")}.mjs`);
  if (existsSync(entry)) return readFileSync(entry, "utf8");
  const { code } = transformSync(text, { loader: "ts", format: "esm", target: "es2024", sourcefile: file, sourcemap: "inline" });
  const partial = `${entry}.${process.pid}.tmp`;
  writeFileSync(partial, code);
  try {
    renameSync(partial, entry);
  } catch (err) {
    // Windows refuses to replace an entry another child is reading: that child published the same text.
    rmSync(partial, { force: true });
    if (!["EPERM", "EACCES", "EBUSY"].includes(err.code) || !existsSync(entry)) throw err;
  }
  return code;
}

registerHooks({
  resolve(specifier, context, next) {
    const conditions = [...(context.conditions ?? []), "source"];
    if (specifier.endsWith(".js") && context.parentURL?.endsWith(".ts") && (specifier.startsWith(".") || specifier.startsWith("file:"))) {
      const typescript = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(typescript))) return next(typescript.href, { ...context, conditions });
    }
    return next(specifier, { ...context, conditions });
  },
  load(url, context, next) {
    if (url.startsWith("file:") && url.endsWith(".ts")) {
      return { format: "module", source: transformed(fileURLToPath(url)), shortCircuit: true };
    }
    if (url.startsWith("file:") && url.endsWith(".json")) {
      return { format: "json", source: readFileSync(fileURLToPath(url), "utf8"), shortCircuit: true };
    }
    return next(url, context);
  },
});
