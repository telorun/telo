import type { ReportedRun, ReportedTest } from "./suite-result.js";

/** The longest cause a summary cell shows, in characters. */
export const SUMMARY_CAUSE_MAX_CHARS = 300;
/** One suite's block of the step summary, in bytes. */
export const SUMMARY_BLOCK_MAX_BYTES = 64 * 1024;

export interface SummaryLinks {
  /** The URL of a repository file at the commit, for a workspace-relative path. */
  fileUrl(relativePath: string): string;
}

export function summaryCause(cause: string): string {
  const oneLine = cause.replace(/\s*[\r\n]+\s*/g, " ");
  const cut = [...oneLine].length > SUMMARY_CAUSE_MAX_CHARS ? `${[...oneLine].slice(0, SUMMARY_CAUSE_MAX_CHARS - 1).join("")}…` : oneLine;
  return cut.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/`/g, "\\`").replace(/</g, "&lt;");
}

export function summaryHeading(run: ReportedRun): string {
  const failed = run.tests.filter((t) => t.status === "failed").length;
  const cancelled = run.cancelled ? `; cancelled: ${run.cancelled.reason}, ${run.cancelled.notStarted} not started` : "";
  return `### Test.Suite ${run.suite}: ${failed} failed, ${run.tests.length - failed} passed, ${run.tests.length} total${cancelled}`;
}

/** The block appended to `GITHUB_STEP_SUMMARY` for one suite, at most {@link SUMMARY_BLOCK_MAX_BYTES}. */
export function summaryBlock(
  run: ReportedRun,
  relativeFile: (test: ReportedTest) => string | undefined,
  links: SummaryLinks | undefined,
): string {
  const failed = run.tests.filter((t) => t.status === "failed");
  let block = `${summaryHeading(run)}\n\n`;
  if (failed.length === 0) return block;
  block += "| Test | Cause | Time |\n| --- | --- | --- |\n";
  const overflow = (n: number) => `| … ${n} more failed tests — see the JUnit report or the job log |  |  |\n`;
  let used = Buffer.byteLength(block);
  for (let i = 0; i < failed.length; i++) {
    const test = failed[i]!;
    const rel = relativeFile(test);
    const label = links && rel !== undefined ? `[${test.name}](${links.fileUrl(rel)})` : test.name;
    const row = `| ${label} | ${summaryCause(test.cause ?? "")} | ${(test.durationMs / 1000).toFixed(3)}s |\n`;
    const rest = failed.length - i;
    const needsOverflow = rest > 1;
    const reserve = needsOverflow ? Buffer.byteLength(overflow(rest - 1)) : 0;
    if (used + Buffer.byteLength(row) + reserve > SUMMARY_BLOCK_MAX_BYTES) {
      block += overflow(rest);
      return block;
    }
    block += row;
    used += Buffer.byteLength(row);
  }
  return block;
}
