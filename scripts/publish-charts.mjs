#!/usr/bin/env node
// Publish the Helm charts of a release: every `helm` row among the units the release
// commit moved (`release-units.mjs`), packaged from the directory its row names and
// pushed to the OCI registry its destination (`<registry>/<chart name>`) names. `telo
// release apply` wrote the unit's version into the chart's `version` and
// `appVersion`, so the chart names the image tag the same release built. A version
// the registry already serves is skipped, so a re-run pushes only what an earlier
// one did not.
//
// Usage: node scripts/publish-charts.mjs [--dry-run]     env MOVED_UNITS

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { releaseOrder } from "./release-units.mjs";
import { ROOT } from "./version-line.mjs";

/** The charts to push, `{ key, path, destination, version }`, in publish order. */
export function chartsToPublish({ units, order }) {
  const moved = new Map(units.map((unit) => [unit.key, unit.version]));
  return order
    .filter((row) => row.ecosystem === "helm" && moved.has(row.key))
    .map((row) => ({ key: row.key, path: row.path, destination: row.destination, version: moved.get(row.key) }));
}

/** The registry base `helm push` takes: the destination less its chart name. */
export function pushBase(destination) {
  return destination.slice(0, destination.lastIndexOf("/"));
}

/**
 * Whether a chart has dependencies and every one, transitively, is a relative `file://` chart: the only
 * kind `telo release` digests vendored, so the only kind published so.
 */
export function vendorsFileDependencies(chartDir) {
  const visit = (dir) => {
    const chart = parse(readFileSync(join(dir, "Chart.yaml"), "utf8"));
    const dependencies = Array.isArray(chart?.dependencies) ? chart.dependencies : [];
    const dirs = [];
    for (const dependency of dependencies) {
      const repository = dependency?.repository;
      if (typeof repository !== "string" || !repository.startsWith("file://")) return null;
      const relative = repository.slice("file://".length);
      if (relative === "" || relative.startsWith("/")) return null;
      dirs.push(resolve(dir, relative));
    }
    for (const next of dirs) if (visit(next) === null) return null;
    return dependencies.length;
  };
  return (visit(chartDir) ?? 0) > 0;
}

/**
 * A scratch copy of the chart at `chartDir` (under `root`) and every `file://` chart it carries, each vendored
 * bottom-up with no network and none of the checkout's own `charts/` or `Chart.lock`, which is left as it was.
 * Returns the copy of `chartDir` to package.
 */
export function vendorInScratch(root, chartDir, scratch) {
  const done = new Set();
  const visit = (dir) => {
    const inside = relative(root, dir);
    if (inside.startsWith("..")) throw new Error(`${dir}: a chart outside ${root} cannot be vendored.`);
    const target = join(scratch, inside);
    if (done.has(target)) return target;
    done.add(target);
    cpSync(dir, target, {
      recursive: true,
      filter: (file) => dirname(file) !== dir || (basename(file) !== "charts" && basename(file) !== "Chart.lock"),
    });
    const chart = parse(readFileSync(join(dir, "Chart.yaml"), "utf8"));
    const dependencies = Array.isArray(chart?.dependencies) ? chart.dependencies : [];
    for (const dependency of dependencies) visit(resolve(dir, dependency.repository.slice("file://".length)));
    if (dependencies.length > 0) {
      execFileSync("helm", ["dependency", "update", "--skip-refresh", target], { stdio: "inherit" });
      // Its `generated` stamp is the clock's; the chart's own bytes are what is digested.
      rmSync(join(target, "Chart.lock"), { force: true });
    }
    return target;
  };
  return visit(chartDir);
}

function served(destination, version) {
  const result = spawnSync("helm", ["show", "chart", destination, "--version", version], { encoding: "utf8" });
  if (result.status === 0) return true;
  if (/not found|404/i.test(result.stderr)) return false;
  throw new Error(`helm show chart ${destination} --version ${version} failed: ${result.stderr.trim() || `exit ${result.status}`}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const dryRun = process.argv.includes("--dry-run");
    const charts = chartsToPublish({ units: JSON.parse(process.env.MOVED_UNITS || "[]"), order: releaseOrder() });
    if (charts.length === 0) console.log("publish-charts: the release moved no chart.");
    for (const chart of charts) {
      if (!chart.destination) throw new Error(`${chart.key}: its chart row names no destination.`);
      if (!dryRun && served(chart.destination, chart.version)) {
        console.log(`publish-charts: ${chart.destination}:${chart.version} is published already.`);
        continue;
      }
      console.log(`publish-charts: ${chart.destination}:${chart.version}${dryRun ? " (dry run)" : ""}`);
      if (dryRun) continue;
      const out = mkdtempSync(join(tmpdir(), "telo-chart-"));
      // A chart that carries another of the same commit (`file://`) packages it as it is there,
      // vendored offline and without the lock's clock stamp: the bytes `telo release` digests.
      let source = join(ROOT, chart.path);
      if (vendorsFileDependencies(source)) source = vendorInScratch(ROOT, source, mkdtempSync(join(tmpdir(), "telo-chart-src-")));
      execFileSync("helm", ["package", source, "--destination", out], { stdio: "inherit" });
      const [packaged] = readdirSync(out).filter((name) => name.endsWith(".tgz"));
      execFileSync("helm", ["push", join(out, packaged), pushBase(chart.destination)], { stdio: "inherit" });
    }
  } catch (error) {
    console.error(`::error::publish-charts: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
