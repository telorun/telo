import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Bundles the program `name` of this directory into `directory`, for a process
 *  of its own to run; answers its path. */
export async function buildProgram(name: string, directory: string): Promise<string> {
  const program = path.join(directory, `${name}.mjs`);
  await build({
    entryPoints: [fileURLToPath(new URL(`./${name}.ts`, import.meta.url))],
    outfile: program,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    conditions: ["source"],
    logLevel: "error",
  });
  return program;
}
