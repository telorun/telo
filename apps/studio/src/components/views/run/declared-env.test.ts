import type { ApplicationContract } from "@telorun/editor-protocol";
import { describe, expect, it } from "vitest";
import { declaredEnvEntries, findMissingRequiredEnv } from "./declared-env";

const entry = { description: "", required: false, arg: null };
const contract: ApplicationContract = {
  variables: [
    { ...entry, name: "port", env: "PORT", default: 3000, schema: { type: "integer", minimum: 1024 } },
    {
      ...entry,
      name: "logLevel",
      env: "LOG_LEVEL",
      default: "info",
      schema: { type: "string", enum: ["debug", "info", "warn", "error"] },
    },
    { ...entry, name: "region", env: "REGION", required: true, schema: { type: "string" } },
    { ...entry, name: "legacy", env: "", schema: { type: "string" } },
  ],
  secrets: [
    { description: "", name: "apiKey", env: "API_KEY", required: true, schema: { type: "string" } },
    { description: "", name: "mode", env: "MODE", required: true, requiredWhen: [{ "variables.x": "a" }], schema: { type: "string" } },
  ],
  ports: [],
  dimensions: [],
};

describe("declaredEnvEntries", () => {
  it("projects variables then secrets, skipping entries bound to no env var", () => {
    expect(declaredEnvEntries(contract)).toEqual([
      { name: "port", envVar: "PORT", type: "integer", secret: false, required: false, defaultText: "3000", constraints: "≥ 1024" },
      {
        name: "logLevel",
        envVar: "LOG_LEVEL",
        type: "string",
        secret: false,
        required: false,
        defaultText: "info",
        constraints: "enum: debug, info, warn, error",
      },
      { name: "region", envVar: "REGION", type: "string", secret: false, required: true, defaultText: undefined, constraints: undefined },
      { name: "apiKey", envVar: "API_KEY", type: "string", secret: true, required: true },
      { name: "mode", envVar: "MODE", type: "string", secret: true, required: false },
    ]);
  });
});

describe("findMissingRequiredEnv", () => {
  const entries = declaredEnvEntries(contract);

  it("flags required entries with no supplied value, a blank one counting as none", () => {
    expect(findMissingRequiredEnv(entries, {}).map((e) => e.envVar)).toEqual(["REGION", "API_KEY"]);
    expect(findMissingRequiredEnv(entries, { REGION: "  ", API_KEY: "k" }).map((e) => e.envVar)).toEqual(["REGION"]);
  });

  it("ignores entries that have a supplied value", () => {
    expect(findMissingRequiredEnv(entries, { REGION: "eu", API_KEY: "k" })).toEqual([]);
  });
});
