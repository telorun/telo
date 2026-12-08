import * as path from "path";
import { failureBody, type ReportedRun, type ReportedTest } from "./suite-result.js";

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// Anything outside XML 1.0's Char production, a lone surrogate included.
const FORBIDDEN = /[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu;

function clean(text: string): string {
  return text.replace(ANSI, "").replace(FORBIDDEN, "�");
}

function escapeText(text: string): string {
  return clean(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#13;");
}

function escapeAttribute(text: string): string {
  return escapeText(text).replace(/"/g, "&quot;").replace(/\n/g, "&#10;").replace(/\t/g, "&#9;");
}

const seconds = (ms: number) => (ms / 1000).toFixed(3);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const directoryOf = (name: string) => path.posix.dirname(name);

/**
 * The JUnit document for every suite report of one run: one `<testsuite>` per
 * directory of each suite, sorted by suite then directory, its cases sorted by
 * name, so the file never depends on the order tests finished in.
 */
export function renderJUnit(runs: readonly ReportedRun[]): string {
  const suites = [...runs].sort((a, b) => compare(a.suite, b.suite));
  const groups = suites.flatMap((run) => {
    const byDirectory = new Map<string, ReportedTest[]>();
    for (const test of run.tests) {
      const dir = directoryOf(test.name);
      byDirectory.set(dir, [...(byDirectory.get(dir) ?? []), test]);
    }
    return [...byDirectory.keys()]
      .sort(compare)
      .map((dir) => ({ name: `${run.suite}:${dir}`, dir, tests: byDirectory.get(dir)!.sort((a, b) => compare(a.name, b.name)) }));
  });

  const all = suites.flatMap((run) => run.tests);
  const failures = all.filter((t) => t.status === "failed").length;
  const starts = suites.map((run) => run.startedMs);
  const earliest = Math.min(...starts);
  const latest = Math.max(...suites.map((run) => run.startedMs + run.durationMs));
  const names = [...new Set(suites.map((run) => run.suite))].sort(compare).join(", ");

  const lines = ['<?xml version="1.0" encoding="UTF-8"?>'];
  const rootAttributes = [
    `name="${escapeAttribute(names)}"`,
    `tests="${all.length}"`,
    `failures="${failures}"`,
    `errors="0"`,
    `skipped="0"`,
    `time="${suites.length ? seconds(latest - earliest) : "0.000"}"`,
    ...(suites.length ? [`timestamp="${new Date(earliest).toISOString()}"`] : []),
  ];
  lines.push(`<testsuites ${rootAttributes.join(" ")}>`);
  for (const group of groups) {
    const failed = group.tests.filter((t) => t.status === "failed").length;
    const time = group.tests.reduce((sum, t) => sum + t.durationMs, 0);
    lines.push(
      `  <testsuite name="${escapeAttribute(group.name)}" tests="${group.tests.length}" failures="${failed}" errors="0" skipped="0" time="${seconds(time)}">`,
    );
    for (const test of group.tests) {
      const head =
        `    <testcase classname="${escapeAttribute(group.dir)}" name="${escapeAttribute(path.posix.basename(test.name))}" ` +
        `file="${escapeAttribute(test.name)}" time="${seconds(test.durationMs)}"`;
      if (test.status === "passed") {
        lines.push(`${head}/>`);
        continue;
      }
      const type = test.failure?.code ? ` type="${escapeAttribute(test.failure.code)}"` : "";
      lines.push(`${head}>`);
      lines.push(`      <failure message="${escapeAttribute(test.cause ?? "")}"${type}>${escapeText(failureBody(test))}</failure>`);
      lines.push("    </testcase>");
    }
    lines.push("  </testsuite>");
  }
  lines.push("</testsuites>");
  return `${lines.join("\n")}\n`;
}
