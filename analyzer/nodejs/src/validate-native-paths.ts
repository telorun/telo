import { appendConcreteKey, type HostEntryKind } from "@telorun/sdk";
import { isNativePathSentinel, isTaggedSentinel, parseNativePath, type TaggedSentinel } from "@telorun/templating";
import type { LoadedModule } from "./loaded-types.js";
import { FOUND_ENTRY } from "./module-file-existence.js";
import { isModuleKind } from "./module-kinds.js";
import { declaredNativeNames, type DeclaredNativeName } from "./native-entries.js";
import { isAtOrBeneathPath } from "./need-type.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { isNeverInstantiated, neverReadReason, resolvedPositions } from "./validate-include-placement.js";

/**
 * Every `!native-path` of `module` held to the module's own `native:` block: a name
 * the block does not declare (`NATIVE_NAME_UNDECLARED`), and as
 * `NATIVE_PATH_INVALID` a source outside the tag's grammar, a path after the name
 * of an entry that is one file, and a tag where nothing resolves it.
 *
 * Judged over the module's files as written, once: a tag means the same thing in
 * every configuration, and it is the DECLARING module's block that says what it
 * names, which a flattened set of several modules does not keep apart. A need's
 * `parameters:` are the need table's.
 *
 * A name written alone says what it names, a file or a directory, so the tag is
 * stamped with it ({@link FOUND_ENTRY}) and held to its slot's `entry` as a
 * `!module-path` is.
 */
export function nativePathDiagnostics(module: LoadedModule): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  let names: ReadonlyMap<string, DeclaredNativeName> | undefined;
  for (const file of [module.owner, ...module.partials]) {
    file.manifests.forEach((manifest, index) => {
      if (!manifest) return;
      const read = isNeverInstantiated(manifest.kind) ? resolvedPositions(manifest) : undefined;
      walkNativePaths(manifest, "", (sentinel, path) => {
        const report = (code: string, message: string) => {
          const range = file.positions[index]?.positionIndex?.get(path);
          out.push({
            severity: DiagnosticSeverity.Error,
            code,
            source: "telo-analyzer",
            message,
            data: {
              resource: { kind: manifest.kind, name: (manifest.metadata as { name?: string } | undefined)?.name ?? "" },
              filePath: file.source,
              path,
            },
            ...(range ? { range } : {}),
          });
        };
        if (read) {
          if (!isAtOrBeneathPath(path, read)) {
            report(
              "NATIVE_PATH_INVALID",
              `!native-path '${sentinel.source.trim()}' at '${path}' is never read — ${neverReadReason(manifest.kind)}, ` +
                `and a native path is resolved when the resource holding it is created. Move it onto the resource ` +
                `that needs the location.`,
            );
            return;
          }
          if (isModuleKind(manifest.kind)) return;
        }
        const parsed = parseNativePath(sentinel.source);
        if ("refusal" in parsed) {
          report("NATIVE_PATH_INVALID", parsed.refusal);
          return;
        }
        const { name, path: inside } = parsed.target;
        names ??= declaredNativeNames(module.owner.manifests.find((m) => m && isModuleKind(m.kind)));
        const declared = names.get(name);
        if (!declared) {
          report(
            "NATIVE_NAME_UNDECLARED",
            `!native-path names '${name}', which this module does not declare under native:. ` +
              `It declares ${names.size === 0 ? "none" : [...names.keys()].join(", ")}.`,
          );
        } else if (inside === undefined) {
          const entry: HostEntryKind | undefined =
            declared.files === declared.directories ? undefined : declared.files ? "file" : "directory";
          if (entry) (sentinel as unknown as Record<string, unknown>)[FOUND_ENTRY] = entry;
        } else if (declared.files) {
          report(
            "NATIVE_PATH_INVALID",
            `!native-path '${sentinel.source.trim()}' names '${inside}' inside the native entry ${name}, which is one ` +
              `file. Write the name alone, or make it entry: directory.`,
          );
        }
      });
    });
  }
  return out;
}

function walkNativePaths(value: unknown, path: string, visit: (sentinel: TaggedSentinel, path: string) => void): void {
  if (isTaggedSentinel(value)) {
    if (isNativePathSentinel(value)) visit(value, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => walkNativePaths(item, `${path}[${i}]`, visit));
    return;
  }
  if (value === null || typeof value !== "object" || (value as { __compiled?: unknown }).__compiled) return;
  for (const [key, child] of Object.entries(value)) walkNativePaths(child, appendConcreteKey(path, key), visit);
}
