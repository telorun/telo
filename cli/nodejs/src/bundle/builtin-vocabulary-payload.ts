import { readBuiltinVocabulary, serializeModuleRecord, type ArtifactLayer } from "@telorun/analyzer";
import {
  builtinBrowserEntryFileName,
  defaultTransportRegistry,
  readPayloadFile,
  type PayloadLayer,
} from "@telorun/kernel";
import * as fs from "node:fs";
import * as path from "node:path";
import { PublishFailure } from "../publish-failure.js";
import type { BuiltLayer } from "./built-layers.js";
import { billOfMaterialsLayer } from "./module-bill-of-materials.js";
import type { Partition } from "./partition-layers.js";
import { MODULE_LICENSE_FILE } from "./select-files.js";

/**
 * The published payload of a built-in vocabulary archive (`Telo.Builtins`,
 * `kernel/specs/builtin-vocabulary.md`): a manifest-only artifact whose other
 * layers are `common`, carrying the MIT `LICENSE` beside the archive, and
 * `sbom`, its record of type `data` listing no components.
 *
 * An archive listing `browserEntries` also ships them: a `browser` layer per
 * distinct `abi`, holding each entry's built file and its sidecar, read from the
 * `browser-entries/` directory beside the archive (the files of the CLI package
 * of the same release). An entry with no file there is refused.
 *
 * None of a module's payload rules apply — there is no import to canonicalize,
 * no controller to build, nothing staged and no `requires:` — and the manifest
 * is NEVER re-serialized: the published `telo.yaml` is the archive's bytes with
 * the `layers:` index appended at the end of its first document, so removing
 * that block gives back exactly the archive the release rendered. That identity
 * is what lets anyone compare `oci://…/telo@X` with `@telorun/analyzer@X`.
 *
 * What it does refuse is the archive's own malformation, through the analyzer's
 * one reader (`manifest_invalid`).
 */
export interface BuiltinVocabularyPayload {
  readonly manifest: string;
  readonly version: string;
  readonly layers: BuiltLayer[];
  readonly partition: Partition;
}

export async function builtinVocabularyPayload(
  manifestPath: string,
  destination: string,
): Promise<BuiltinVocabularyPayload> {
  const text = fs.readFileSync(manifestPath, "utf8");
  const reading = readBuiltinVocabulary(text);
  if (!reading.vocabulary) {
    throw new PublishFailure(
      "manifest_invalid",
      `${manifestPath} is not a publishable built-in vocabulary archive:\n` +
        reading.problems.map((problem) => `  ${problem}`).join("\n"),
      { problems: reading.problems },
    );
  }
  if (Object.hasOwn(reading.vocabulary.root, "layers")) {
    throw new PublishFailure(
      "manifest_invalid",
      `${manifestPath} already carries a \`layers:\` index — it is a published archive, not the one a ` +
        `release rendered. Publish the release's own \`builtins.yaml\`.`,
    );
  }
  if (reading.vocabulary.version.includes("+")) {
    throw new PublishFailure(
      "manifest_invalid",
      `${manifestPath} is the vocabulary of ${reading.vocabulary.version}, a build of an unreleased tree — ` +
        `only a release's archive is published, under that release's version.`,
    );
  }
  const dir = path.dirname(manifestPath);
  if (!fs.existsSync(path.join(dir, MODULE_LICENSE_FILE))) {
    throw new PublishFailure(
      "manifest_invalid",
      `${manifestPath} has no ${MODULE_LICENSE_FILE} beside it. The vocabulary is published under ` +
        `\`license: MIT\`, and the artifact carries the text that names.`,
    );
  }

  const transport = defaultTransportRegistry().forRef(destination);
  if (!transport) throw new Error(`no transport owns publish destination '${destination}'`);
  // The archive ships no code, so its record lists the archive alone.
  const metadata = (reading.vocabulary.root.metadata ?? {}) as { name?: unknown };
  const record = serializeModuleRecord({
    subject: {
      type: "data",
      name: typeof metadata.name === "string" ? metadata.name : "",
      version: reading.vocabulary.version,
      license: "MIT",
    },
    components: [],
    contains: [],
    incomplete: [],
  });
  const browserLayers = await browserEntryLayers(manifestPath, dir, Object.values(reading.vocabulary.browserEntries));
  const layers: BuiltLayer[] = [
    { role: "common", files: [await readPayloadFile(dir, MODULE_LICENSE_FILE)] },
    ...browserLayers,
    billOfMaterialsLayer(record),
  ];
  const index = await transport.layerIndex(layers as PayloadLayer[]);
  return {
    manifest: appendLayerIndex(text, index),
    version: reading.vocabulary.version,
    layers,
    partition: {
      layers: [
        { role: "common", files: [MODULE_LICENSE_FILE] },
        ...browserLayers.map((layer) => ({
          role: layer.role,
          selector: layer.selector,
          files: layer.files.map((file) => file.name),
        })),
      ],
      unmatchedAssets: [],
      unmatchedSiblings: [],
    },
  };
}

/** The `browser` layers of the archive's entries, one per `abi`: `format: esm` plus the abi, as a module's. */
async function browserEntryLayers(
  manifestPath: string,
  dir: string,
  entries: readonly { specifier: string; abi: string }[],
): Promise<BuiltLayer[]> {
  const byAbi = new Map<string, BuiltLayer>();
  for (const entry of entries) {
    const fileName = builtinBrowserEntryFileName(entry.specifier);
    const layer = byAbi.get(entry.abi) ?? { role: "browser", selector: { format: "esm", abi: entry.abi }, files: [] };
    byAbi.set(entry.abi, layer);
    for (const name of [fileName, `${fileName}.siblings.json`]) {
      const file = path.join("browser-entries", name);
      if (!fs.existsSync(path.join(dir, file))) {
        throw new PublishFailure(
          "manifest_invalid",
          `${manifestPath} lists the browser entry '${entry.specifier}', and ${path.join(dir, file)} does not exist. ` +
            `The release's built entries ship in the CLI package of the same version, as \`browser-entries/\`; ` +
            `put that directory beside the archive.`,
        );
      }
      const payload = await readPayloadFile(dir, file);
      layer.files.push({ ...payload, name });
    }
  }
  return [...byAbi.values()];
}

/**
 * `text` with a `layers:` block written at the end of its first document and
 * nothing else changed. Every value is a JSON string, which a YAML reader reads
 * back as the same text.
 */
export function appendLayerIndex(text: string, index: readonly ArtifactLayer[]): string {
  const lines = ["layers:"];
  for (const layer of index) {
    lines.push(`  - role: ${JSON.stringify(layer.role)}`);
    if (layer.selector && Object.keys(layer.selector).length > 0) {
      lines.push("    selector:");
      for (const [axis, value] of Object.entries(layer.selector)) {
        lines.push(`      ${axis}: ${JSON.stringify(value)}`);
      }
    }
    lines.push(`    blob: ${JSON.stringify(layer.blob)}`, `    integrity: ${JSON.stringify(layer.integrity)}`);
  }
  const block = `${lines.join("\n")}\n`;
  const end = text.indexOf("\n---\n");
  return end === -1 ? `${text}${block}` : `${text.slice(0, end + 1)}${block}${text.slice(end + 1)}`;
}
