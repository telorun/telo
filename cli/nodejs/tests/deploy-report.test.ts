import { describe, expect, it } from "vitest";

import { ControlPlaneRefusal } from "../src/deploy/deploy-error.js";
import { problemOf } from "../src/deploy/deploy-report.js";

/** What a person reads of a host's refusal: the host's detail, then the remedy the command names. */

describe("a stage_required refusal", () => {
  const refusal = new ControlPlaneRefusal("https://telo.apps.example.com", 422, {
    type: "about:blank",
    title: "stage required",
    status: 422,
    code: "stage_required",
    detail: "The project has no default stage.",
    stages: [
      { id: "stg_1", name: "Staging", slug: "staging" },
      { id: "stg_2", name: "Production", slug: "production" },
    ],
  });

  it("names the stages to pass with -s, once", () => {
    expect(problemOf(refusal)?.message).toBe("https://telo.apps.example.com: The project has no default stage. Name one with -s: staging, production.");
  });

  it("names the stages to promote from with --from under promote", () => {
    expect(problemOf(refusal.namingStageBy("--from"))?.message).toBe("https://telo.apps.example.com: The project has no default stage. Name the source with --from: staging, production.");
  });
});
