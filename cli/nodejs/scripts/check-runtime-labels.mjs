#!/usr/bin/env node
// Holds a runtime image's labels to what it runs, inside the image as it is built: the Node module version
// (`run.telo.runtime.abi`), the C library (`run.telo.runtime.libc`) and the deploy contract generations its
// CLI speaks (`run.telo.deploy.contracts`). A control plane describes an unreleased runtime by these labels.
//
//   node check-runtime-labels.mjs <abi> <libc> <contracts> <cli package directory>

import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [abi, libc, contracts, cli] = process.argv.slice(2);
if (!abi || !libc || !contracts || !cli) throw new Error("usage: check-runtime-labels.mjs <abi> <libc> <contracts> <cli package directory>");
const { DEPLOY_CONTRACTS } = await import(pathToFileURL(join(cli, "dist", "deploy", "deploy-contract.js")).href);
const actual = {
  "run.telo.runtime.abi": [abi, `node-${process.versions.modules}`],
  "run.telo.runtime.libc": [libc, process.report.getReport().header.glibcVersionRuntime ? "gnu" : "musl"],
  "run.telo.deploy.contracts": [contracts, DEPLOY_CONTRACTS.join(",")],
};
const ARG = { "run.telo.runtime.abi": "TELO_RUNTIME_ABI", "run.telo.runtime.libc": "TELO_RUNTIME_LIBC", "run.telo.deploy.contracts": "TELO_DEPLOY_CONTRACTS" };
const wrong = Object.entries(actual).filter(([, [labelled, is]]) => labelled !== is);
for (const [label, [labelled, is]] of wrong) console.error(`${label} is ${labelled}, and this image's is ${is}: set the build argument ${ARG[label]} in cli/nodejs/Dockerfile to ${is}.`);
if (wrong.length > 0) process.exit(1);
