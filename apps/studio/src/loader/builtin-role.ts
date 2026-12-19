import { AnalysisRegistry, isRole } from "@telorun/analyzer";

let builtins: AnalysisRegistry | undefined;

/** The role of the built-in kind or role `name` (`Telo.<Name>`), from the
 *  bundled vocabulary; undefined for a name it does not hold, or one that
 *  reaches no role. */
export function builtinRoleOf(name: string): string | undefined {
  if (!name.startsWith("Telo.")) return undefined;
  if (isRole(name)) return name;
  return (builtins ??= new AnalysisRegistry()).effectiveKind(name)?.role;
}
