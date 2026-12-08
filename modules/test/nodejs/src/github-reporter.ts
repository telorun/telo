import type { ResourceContext } from "@telorun/sdk";
import { createHash, randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  ANNOTATIONS_PER_STEP,
  ANNOTATION_OVERFLOW,
  Workspace,
  annotationFor,
  escapeCommandMessage,
} from "./github-annotations.js";
import { summaryBlock } from "./github-summary.js";
import { readSuiteResult } from "./suite-result.js";


function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set, and GITHUB_ACTIONS is`);
  return value;
}

/**
 * Appends `lines` to the step's shared annotation budget in one write and reads
 * the file back: the position each line landed at says whether GitHub will
 * still show its annotation. The file is named by the step, so every reporter
 * call and every `telo` process of one step counts against the same ten.
 */
function takeBudgetPositions(runnerTemp: string, stepSummary: string, count: number): number[] {
  const directory = path.join(runnerTemp, "telo-annotations");
  const file = path.join(directory, createHash("sha256").update(stepSummary).digest("hex"));
  const token = randomUUID();
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.appendFileSync(file, Array.from({ length: count }, (_, i) => `${token}:${i}\n`).join(""));
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const positions = Array.from({ length: count }, (_, i) => lines.indexOf(`${token}:${i}`));
    if (positions.includes(-1)) throw new Error("the budget file does not hold the lines just appended");
    return positions;
  } catch (err) {
    throw new Error(`RUNNER_TEMP (${runnerTemp}) cannot hold the annotation budget: ${(err as Error).message}`);
  }
}

export async function create(_manifest: unknown, ctx: ResourceContext) {
  const env = ctx.env;
  return {
    invoke: async (input: unknown): Promise<void> => {
      if (!env.GITHUB_ACTIONS) return;
      const run = readSuiteResult(input);
      const stepSummary = required(env, "GITHUB_STEP_SUMMARY");
      const runnerTemp = required(env, "RUNNER_TEMP");
      const workspace = new Workspace(env.GITHUB_WORKSPACE);
      const failed = run.tests.filter((t) => t.status === "failed");

      if (failed.length > 0) {
        const counted = failed.slice(0, ANNOTATIONS_PER_STEP);
        const positions = takeBudgetPositions(runnerTemp, stepSummary, counted.length);
        counted.forEach((test, i) => {
          const position = positions[i]!;
          if (position < ANNOTATIONS_PER_STEP - 1) ctx.stdout.write(`${annotationFor(test, workspace)}\n`);
          else if (position === ANNOTATIONS_PER_STEP - 1) ctx.stdout.write(`::error::${escapeCommandMessage(ANNOTATION_OVERFLOW)}\n`);
        });
      }

      const server = env.GITHUB_SERVER_URL;
      const repository = env.GITHUB_REPOSITORY;
      const sha = env.GITHUB_SHA;
      const links =
        server && repository && sha
          ? { fileUrl: (rel: string) => `${server.replace(/\/$/, "")}/${repository}/blob/${sha}/${encodeURI(rel)}` }
          : undefined;
      const block = summaryBlock(run, (test) => workspace.relative(test.file), links);
      await fs.promises.appendFile(stepSummary, `${block}\n`, "utf8");
    },
  };
}
