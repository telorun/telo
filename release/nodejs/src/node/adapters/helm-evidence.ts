/**
 * The `helm` ecosystem's evidence half.
 *
 * Its layer is the chart `helm package` builds — the file set the chart's
 * `.helmignore` admits, with the `Chart.yaml` helm writes — unpacked and
 * digested, so the number is the one a chart pulled back from its OCI registry
 * gives, the planner's own bookkeeping (`.changes/`) left out of both. It publishes to `<registry>/<Chart.yaml name>`.
 * Import edges are `file://` dependencies leading to another helm anchor's
 * directory; when that chart moves, each such dependency's plain `version`
 * moves with it.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CHART_YAML, countDependencies, readFileDependencies, stampFileDependencyVersions } from "../../adapters/helm.js";
import type { UnitKey } from "../../fragment.js";
import { trimTrailingSlashes } from "../../trailing-slash.js";
import type { AnchorRef, EvidenceAdapter, EvidenceSession, ReadBack } from "../evidence.js";
import { digestFileSet, withoutBookkeeping, type FileSetEntry } from "../files-digest.js";
import { readTarGz, stripPrefix } from "../tar.js";
import type { ReleaseWorkspace } from "../workspace.js";

function helm(args: string[], what: string): { status: number; stderr: string } {
  const run = spawnSync("helm", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (run.error) throw new Error(`${what}: helm could not start (${run.error.message}). Install Helm 3.8 or later.`);
  return { status: run.status ?? 1, stderr: (run.stderr || run.stdout).trim() };
}

/** The one `.tgz` a helm command wrote into a scratch directory, read. */
function withScratch<T>(body: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telorun-release-helm-"));
  try {
    return body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function chartFiles(dir: string, chart: string, where: string): FileSetEntry[] {
  const tarballs = fs.readdirSync(dir).filter((name) => name.endsWith(".tgz"));
  if (tarballs.length !== 1) throw new Error(`${where}: helm wrote ${tarballs.length} charts, expected one.`);
  return stripPrefix(readTarGz(fs.readFileSync(path.join(dir, tarballs[0]!)), where), chart, where);
}

/**
 * A scratch copy of the chart at workspace-relative `dir`, its `file://`
 * dependencies vendored into `charts/` with no network and none of the working
 * copy's own `charts/` or `Chart.lock` (gitignored, and stale after a version
 * rewrite). Returns the scratch directory to package, or `undefined` when the
 * chart has a dependency that is not `file://`, which is packaged as it stands.
 */
function vendored(root: string, dir: string, scratch: string, where: string): string | undefined {
  const done = new Set<string>();
  const visit = (relative: string): boolean => {
    if (done.has(relative)) return true;
    done.add(relative);
    const source = path.join(root, relative);
    const target = path.join(scratch, relative);
    fs.cpSync(source, target, {
      recursive: true,
      filter: (file) => path.dirname(file) !== source || (path.basename(file) !== "charts" && path.basename(file) !== "Chart.lock"),
    });
    const text = fs.readFileSync(path.join(source, CHART_YAML), "utf8");
    const dependencies = readFileDependencies(text, relative);
    if (dependencies.length !== countDependencies(text)) return false;
    for (const dependency of dependencies) if (!visit(dependency.dir)) return false;
    if (dependencies.length > 0) {
      const run = helm(["dependency", "update", "--skip-refresh", target], where);
      if (run.status !== 0) throw new Error(`${where}: \`helm dependency update\` failed: ${run.stderr}`);
      // Its `generated` stamp is the clock's; the chart's own bytes are what is digested.
      fs.rmSync(path.join(target, "Chart.lock"), { force: true });
    }
    return true;
  };
  return visit(dir) ? path.join(scratch, dir) : undefined;
}

export const helmEvidence: EvidenceAdapter = {
  ecosystem: "helm",
  needsDestination: true,
  async open(workspace: ReleaseWorkspace): Promise<EvidenceSession> {
    const destination = (ref: AnchorRef): string | undefined => {
      const registry = ref.anchor.settings.registry;
      return typeof registry === "string" && ref.anchor.package.name
        ? `${trimTrailingSlashes(registry)}/${ref.anchor.package.name}`
        : undefined;
    };
    const owners = new Map<string, UnitKey>();
    for (const unit of workspace.units) {
      for (const anchor of unit.anchors) if (anchor.ecosystem === "helm") owners.set(anchor.dir, unit.key);
    }
    const importsOf = (ref: AnchorRef): UnitKey[] => {
      const text = fs.readFileSync(path.join(workspace.root, ref.anchor.dir, CHART_YAML), "utf8");
      const found = new Set<UnitKey>();
      for (const { dir } of readFileDependencies(text, ref.anchor.dir)) {
        const owner = owners.get(dir);
        if (owner !== undefined && owner !== ref.unit.key) found.add(owner);
      }
      return [...found].sort();
    };
    return {
      async collect(ref) {
        const chart = ref.anchor.package.name!;
        const entries = withScratch((dir) => {
          const source = vendored(workspace.root, ref.anchor.dir, path.join(dir, "src"), ref.unit.key) ?? path.join(workspace.root, ref.anchor.dir);
          const run = helm(["package", source, "--destination", dir], ref.unit.key);
          if (run.status !== 0) throw new Error(`${ref.unit.key}: \`helm package\` failed: ${run.stderr}`);
          return withoutBookkeeping(chartFiles(dir, chart, `${ref.unit.key}'s packaged chart`), ref.anchor.dir);
        });
        return {
          layer: digestFileSet(entries),
          files: entries.map((entry) => (ref.anchor.dir === "" ? entry.path : `${ref.anchor.dir}/${entry.path}`)),
          imports: importsOf(ref),
        };
      },
      async imports(ref) {
        return importsOf(ref);
      },
      async afterStamp(ref, version) {
        const written: string[] = [];
        for (const unit of workspace.units) {
          for (const anchor of unit.anchors) {
            if (anchor.ecosystem !== "helm" || anchor.dir === ref.anchor.dir) continue;
            const relative = anchor.dir === "" ? CHART_YAML : `${anchor.dir}/${CHART_YAML}`;
            const file = path.join(workspace.root, relative);
            const before = fs.readFileSync(file, "utf8");
            const after = stampFileDependencyVersions(before, anchor.dir, ref.anchor.dir, version, relative);
            if (after === before) continue;
            fs.writeFileSync(file, after, "utf8");
            written.push(relative);
          }
        }
        return written;
      },
      destination,
      async readBack(ref, version, recorded): Promise<ReadBack> {
        const chartRef = destination(ref);
        if (!chartRef) return { kind: "unverifiable", reason: "no registry names where the chart is published" };
        return withScratch((dir) => {
          const run = helm(["pull", chartRef, "--version", version, "--destination", dir], ref.unit.key);
          if (run.status !== 0) {
            if (/not found|404|manifest unknown/i.test(run.stderr)) return { kind: "absent" } as const;
            throw new Error(`${ref.unit.key}: \`helm pull ${chartRef} --version ${version}\` failed: ${run.stderr}`);
          }
          const layer = digestFileSet(
            withoutBookkeeping(chartFiles(dir, ref.anchor.package.name!, `${chartRef}:${version}`), ref.anchor.dir),
          );
          return { kind: "published", layer, drift: recorded !== undefined && recorded !== layer ? [`helm/${ref.anchor.anchor}`] : [] } as const;
        });
      },
    };
  },
};
