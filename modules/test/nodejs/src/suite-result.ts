import type { RuntimeFailure } from "@telorun/sdk";
import { durationNanos, timestampMillis } from "@telorun/sdk";
import { droppedMarker } from "./output-tail.js";

/** One test of a `Test.SuiteResult`, durations already in milliseconds. */
export interface ReportedTest {
  name: string;
  file: string;
  status: "passed" | "failed";
  durationMs: number;
  failure?: RuntimeFailure;
  cause?: string;
  output?: { text: string; droppedBytes: number };
}

/** A `Test.SuiteResult` as the reporters read it. */
export interface ReportedRun {
  suite: string;
  startedMs: number;
  durationMs: number;
  tests: ReportedTest[];
  cancelled?: { reason: string; notStarted: number };
}

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Reads the record a suite hands a reporter: its CEL instants and durations become milliseconds, its tests sorted by name. */
export function readSuiteResult(input: any): ReportedRun {
  const millis = (d: unknown) => Number(durationNanos(d as never)) / 1e6;
  const tests: ReportedTest[] = (input.tests as any[]).map((t) => ({
    name: t.name,
    file: t.file,
    status: t.status,
    durationMs: millis(t.duration),
    ...(t.failure ? { failure: t.failure } : {}),
    ...(t.cause !== undefined ? { cause: t.cause } : {}),
    ...(t.output ? { output: t.output } : {}),
  }));
  return {
    suite: input.suite,
    startedMs: timestampMillis(input.startedAt),
    durationMs: millis(input.duration),
    tests: tests.sort(byName),
    ...(input.cancelled ? { cancelled: input.cancelled } : {}),
  };
}

/** What a report shows beside a failed test: the retained tail with its drop marker. */
export function failureBody(test: ReportedTest): string {
  let body = "";
  if (test.output) {
    if (test.output.droppedBytes > 0) body += droppedMarker(test.output.droppedBytes);
    body += test.output.text;
  }
  return body;
}
