/**
 * The `helm` ecosystem's pure half: an anchor holding a `Chart.yaml` with a name
 * and a version is one chart. Its version is the chart's `version`; a chart
 * anchored in a unit deploys that unit, so its `appVersion` carries the same
 * version and is written with it. A `file://` dependency leading to another
 * chart's directory is an import edge, and its plain `version` follows that
 * chart's own, as a cargo path dependency's does.
 */

import { parseDocument } from "yaml";
import type { EcosystemAdapter, VersionFileHandler } from "../adapter.js";
import { documentScalar, spliceScalar, spliceText } from "../version-files.js";
import { PLAIN_REQUIREMENT, normalizedPath } from "./cargo.js";

export const CHART_YAML = "Chart.yaml";

/** `version` and `appVersion` of a `Chart.yaml`, rewritten in place; an absent
 *  `appVersion` is added on the line after `version`. */
export function stampChartVersion(text: string, version: string, where: string): string | undefined {
  const node = documentScalar(text, ["version"], where);
  if (!node || typeof node.value !== "string") return undefined;
  const app = documentScalar(text, ["appVersion"], where);
  if (app) {
    const [first, second] = [node, app].sort((a, b) => b.range![0] - a.range![0]);
    return spliceScalar(spliceScalar(text, first!, version, where), second!, version, where);
  }
  const written = spliceScalar(text, node, version, where);
  const lineEnd = written.indexOf("\n", node.range![0]);
  const line = `appVersion: ${JSON.stringify(version)}\n`;
  return lineEnd < 0
    ? `${written}\n${line}`
    : spliceText(written, lineEnd + 1, lineEnd + 1, line);
}

const FILE_SCHEME = "file://";

/**
 * Each `dependencies[]` entry of a chart whose `repository` is `file://<relative
 * dir>`, with that directory resolved against `chartDir` and normalized
 * (workspace-relative, `/`-separated). An absolute `file://` path leads out of
 * the workspace and is not listed.
 */
export function readFileDependencies(text: string, chartDir: string): { index: number; dir: string }[] {
  const chart = parseDocument(text).toJSON() as { dependencies?: unknown } | null;
  if (!chart || !Array.isArray(chart.dependencies)) return [];
  const found: { index: number; dir: string }[] = [];
  chart.dependencies.forEach((entry: unknown, index: number) => {
    const repository = (entry as { repository?: unknown } | null)?.repository;
    if (typeof repository !== "string" || !repository.startsWith(FILE_SCHEME)) return;
    const relative = repository.slice(FILE_SCHEME.length);
    if (relative === "" || relative.startsWith("/")) return;
    found.push({ index, dir: normalizedPath(chartDir, relative) });
  });
  return found;
}

/** How many `dependencies[]` entries a chart declares, however they are fetched. */
export function countDependencies(text: string): number {
  const chart = parseDocument(text).toJSON() as { dependencies?: unknown } | null;
  return Array.isArray(chart?.dependencies) ? chart.dependencies.length : 0;
}

/**
 * A `Chart.yaml` with the `version` of every `file://` dependency on the chart
 * at `targetDir` rewritten to `version`, keeping its operator. A requirement
 * that is not one plain version (`>=1.0.0 <2.0.0`, `1.x`) is left as written.
 */
export function stampFileDependencyVersions(text: string, chartDir: string, targetDir: string, version: string, where: string): string {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const { index, dir } of readFileDependencies(text, chartDir)) {
    if (dir !== targetDir) continue;
    const node = documentScalar(text, ["dependencies", String(index), "version"], where);
    if (!node || typeof node.value !== "string" || !node.range) continue;
    const plain = PLAIN_REQUIREMENT.exec(node.value);
    if (!plain) continue;
    const next = `${plain[1] ?? ""}${version}`;
    const [start, end] = node.range;
    const written =
      text[start] === "'"
        ? `'${next}'`
        : text[start] !== '"' && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(next)
          ? next
          : JSON.stringify(next);
    if (written !== text.slice(start, end)) edits.push({ start, end, text: written });
  }
  let out = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) out = spliceText(out, edit.start, edit.end, edit.text);
  return out;
}

const chartHandler: VersionFileHandler = {
  fileName: CHART_YAML,
  read: (text, where) => {
    const node = documentScalar(text, ["version"], where);
    return node && typeof node.value === "string" ? node.value : undefined;
  },
  write: stampChartVersion,
};

export const helmAdapter: EcosystemAdapter = {
  ecosystem: "helm",
  anchorDescription: "a directory holding a Chart.yaml with a name and a version",
  keys: {
    registry: {
      type: "string",
      description: "OCI chart registry base the chart is pushed under, as `<registry>/<chart name>`.",
      examples: ["oci://ghcr.io/acme/charts"],
    },
  },
  versionFile: { file: CHART_YAML },
  recognize(probe) {
    const text = probe.readFile(CHART_YAML);
    if (text === undefined) return undefined;
    const value = parseDocument(text).toJSON() as { name?: unknown; version?: unknown } | null;
    if (!value || typeof value.name !== "string" || typeof value.version !== "string") return undefined;
    return { name: value.name, contributesLayer: true };
  },
  versionFileHandlers: [chartHandler],
};
