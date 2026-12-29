import { manifestTextOf } from "@telorun/analyzer";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";

/** The text of a manifest on disk, refused when it is none (`manifestTextOf`).
 *  Every command that writes a manifest back reads it here, so none can save
 *  replacement characters over bytes it could not decode. */
export function readManifestFile(file: string): string {
  return manifestTextOf(fs.readFileSync(file), pathToFileURL(file).href);
}
