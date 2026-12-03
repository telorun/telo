#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const usage = `Usage: telo-deploy-conformance <address> [options]

Checks a deploy host against the protocol. The admin token is read from TELO_DEPLOY_TOKEN.

  --ref <repository>    a published application to deploy: host/path
  --version <version>   its tag or digest
  --archive <digest>    an archive, in their place
  --archive-file <path> its bytes, stored in the project worked in
  --application <name>  its application's metadata.name
  --telo <version>      the telo it runs on
  --project <name>      where to work, on a host that creates no projects
  --app <name>
  -o, --output json     the report as JSON
`;

let values, positionals;
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: { ref: { type: "string" }, version: { type: "string" }, archive: { type: "string" }, "archive-file": { type: "string" }, application: { type: "string" }, telo: { type: "string" }, project: { type: "string" }, app: { type: "string" }, output: { type: "string", short: "o" }, help: { type: "boolean", short: "h" } },
  }));
} catch (error) {
  process.stderr.write(`${error.message}\n\n${usage}`);
  process.exit(2);
}
const token = process.env.TELO_DEPLOY_TOKEN?.trim();
if (values.help) {
  process.stdout.write(usage);
  process.exit(0);
}
if (positionals.length !== 1 || !token || (values.output !== undefined && values.output !== "json") || (values.version !== undefined && values.archive !== undefined) || (values.ref !== undefined && values.version === undefined)) {
  process.stderr.write(`${positionals.length === 1 && !token ? "TELO_DEPLOY_TOKEN is not set.\n\n" : ""}${usage}`);
  process.exit(2);
}

const marks = { passed: "ok  ", failed: "FAIL", skipped: "skip" };
try {
  const { runConformance } = await import("../dist/conformance/index.js");
  const report = await runConformance({
    address: positionals[0],
    token,
    project: values.project,
    ...(values["archive-file"] ? { archive: new Uint8Array(readFileSync(values["archive-file"])) } : {}),
    application: values.application,
    app: values.app,
    ...(values.archive ? { version: { type: "archive", digest: values.archive } } : values.version ? { version: { type: "oci", version: values.version, ...(values.ref ? { ref: values.ref } : {}) } } : {}),
    ...(values.telo ? { runtime: { telo: values.telo } } : {}),
    onCheck: ({ id, outcome, detail }) => process.stderr.write(`${marks[outcome]} ${id}${detail ? `: ${detail}` : ""}\n`),
  });
  const count = (outcome) => report.checks.filter((check) => check.outcome === outcome).length;
  if (values.output === "json") process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(`${report.address}: ${count("passed")} passed, ${count("failed")} failed, ${count("skipped")} skipped\n`);
  process.exitCode = report.passed ? 0 : 1;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
