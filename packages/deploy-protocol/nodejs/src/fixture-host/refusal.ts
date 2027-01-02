import type { Problem } from "../generated/shapes.js";
import { problem, type ProblemCode } from "../problems.js";

/** A refusal a handler throws. */
export class Refusal extends Error {
  readonly problem: Problem & Readonly<Record<string, unknown>>;
  constructor(code: ProblemCode, detail?: string, options?: Parameters<typeof problem>[2]) {
    super(code);
    this.problem = problem(code, detail, options);
  }
}
