import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The configuration files a bundler reads for its inputs and reports none of: for each directory
 * holding one, the nearest `package.json`, and the nearest `tsconfig.json` (else `jsconfig.json`)
 * with its `extends` chain. A browser build also honours the nearest `package.json` with a `browser`
 * map. An installed package's inputs have none: the bundler reads no `tsconfig.json` there, and the
 * lockfile says what the package is.
 */
export function buildConfigurationOf(inputs: Iterable<string>, options: { browser: boolean }): string[] {
  const found = new Set<string>();
  const directories = new Set<string>();
  for (const input of inputs) if (!installed(input)) directories.add(path.dirname(input));
  const visited = new Set<string>();
  for (const start of directories) {
    let needsPackage = true;
    let needsBrowserMap = options.browser;
    let needsConfig = true;
    for (let dir = start; needsPackage || needsBrowserMap || needsConfig; dir = path.dirname(dir)) {
      const manifest = path.join(dir, "package.json");
      if ((needsPackage || needsBrowserMap) && isFile(manifest)) {
        const mapped = needsBrowserMap && hasBrowserMap(manifest);
        if (needsPackage || mapped) found.add(manifest);
        needsPackage = false;
        if (mapped) needsBrowserMap = false;
      }
      if (needsConfig) {
        const config = [path.join(dir, "tsconfig.json"), path.join(dir, "jsconfig.json")].find(isFile);
        if (config !== undefined) {
          needsConfig = false;
          addExtendsChain(config, found, visited);
        }
      }
      if (path.dirname(dir) === dir) break;
    }
  }
  return [...found];
}

function installed(file: string): boolean {
  return file.split(path.sep).includes("node_modules");
}

function isFile(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

function hasBrowserMap(manifest: string): boolean {
  const { browser } = (readJson(manifest) ?? {}) as { browser?: unknown };
  return typeof browser === "object" && browser !== null;
}

function addExtendsChain(config: string, found: Set<string>, visited: Set<string>): void {
  if (visited.has(config)) return;
  visited.add(config);
  found.add(config);
  const { extends: base } = (readJson(config) ?? {}) as { extends?: unknown };
  for (const specifier of Array.isArray(base) ? base : [base]) {
    if (typeof specifier !== "string") continue;
    const target = resolveExtends(specifier, path.dirname(config));
    if (target !== undefined) addExtendsChain(target, found, visited);
  }
}

/** What an `extends` names, as bundlers read it; one that names nothing is ignored by them. */
function resolveExtends(specifier: string, from: string): string | undefined {
  if (path.isAbsolute(specifier) || /^\.\.?([\\/]|$)/.test(specifier)) {
    const target = path.resolve(from, specifier);
    return [target, `${target}.json`, path.join(target, "tsconfig.json")].find(isFile);
  }
  for (let dir = from; ; dir = path.dirname(dir)) {
    const target = path.join(dir, "node_modules", specifier);
    const { tsconfig } = (readJson(path.join(target, "package.json")) ?? {}) as { tsconfig?: unknown };
    const file = [
      target,
      `${target}.json`,
      ...(typeof tsconfig === "string" ? [path.join(target, tsconfig)] : []),
      path.join(target, "tsconfig.json"),
    ].find(isFile);
    if (file !== undefined) return fs.realpathSync(file);
    if (path.dirname(dir) === dir) return undefined;
  }
}

/** JSON with comments and trailing commas, as these files are written; `undefined` when it does not read. */
function readJson(file: string): unknown {
  if (!isFile(file)) return undefined;
  const text = fs
    .readFileSync(file, "utf8")
    .replace(/^﻿/, "")
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, literal: string | undefined) => literal ?? " ")
    .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, (_, literal: string | undefined) => literal ?? "");
  try {
    return JSON.parse(text);
  } catch {
    // A file that does not read is the bundler's to report; it is held as a source all the same.
    return undefined;
  }
}
