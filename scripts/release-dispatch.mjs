#!/usr/bin/env node
// A release workflow started for a tag works only on a release the dispatched branch made:
// `--tag` must be a release tag whose release commit (`release-commit.mjs`) HEAD holds.
// The signing environment admits `release/*` alone, and without this a started job would
// check out and sign whatever ref it was handed. The admitted commit is what every later
// job checks out, so a branch named like the tag, or a tag moved after admission, builds
// nothing.
//
// Usage: node scripts/release-dispatch.mjs --ref <github.ref> --tag <tag> [--version <version>]
//   refuses naming why: a run not dispatched from a `release/*` branch, so none runs in the
//   default branch's context; `--version` also requires the tag to be `v<version>`. Writes
//   the step outputs `commit` (the commit the tag names) and, with `--version`, `version` and `channel`.

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { refuse, setOutput } from "./release-actions-output.mjs";
import { RELEASE_TAG, releaseCommitOf } from "./release-commit.mjs";
import { ROOT, channelOf } from "./version-line.mjs";

const RELEASE_TAG_NAME = new RegExp(`^${RELEASE_TAG}$`);

function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function failed(args, run) {
  return new Error(`git ${args.join(" ")} exited ${run.status ?? run.signal}: ${(run.error?.message || run.stderr || "").trim()}`);
}

/** `{ commit }` the release tag `tag` names, or `{ refusal }` when it is no release
 *  the checkout at `cwd` made. Throws when git itself fails. */
export function admitDispatch({ cwd = ROOT, ref, tag, version }) {
  if (!/^refs\/heads\/release\/[^/]+$/.test(ref ?? "")) {
    return { refusal: `the run was dispatched from ${ref}: dispatch it from the release branch that made ${tag}.` };
  }
  if (version !== undefined && tag !== `v${version}`) {
    return { refusal: `the tag is ${tag}, but version ${version} is released as v${version}.` };
  }
  if (!RELEASE_TAG_NAME.test(tag)) return { refusal: `${tag} is not a release tag (v<x.y.z>, modules-<x.y>-<n> or packages-<x.y>-<n>).` };
  const resolve = ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`];
  const resolved = git(cwd, resolve);
  if (resolved.status === 1) return { refusal: `${tag} is no tag of a commit.` };
  if (resolved.status !== 0) throw failed(resolve, resolved);
  const commit = resolved.stdout.trim();
  const release = releaseCommitOf({ cwd, tag });
  const ancestor = ["merge-base", "--is-ancestor", release, "HEAD"];
  const held = git(cwd, ancestor);
  if (held.status === 1) {
    return {
      refusal: `the release commit of ${tag} (${release.slice(0, 12)}) is not on this branch: run the workflow from the release branch that made it.`,
    };
  }
  if (held.status !== 0) throw failed(ancestor, held);
  return { commit };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({ options: { ref: { type: "string" }, tag: { type: "string" }, version: { type: "string" } } });
  if (!values.ref || !values.tag) refuse("release-dispatch: --ref and --tag are required.");
  const { commit, refusal } = admitDispatch({ ref: values.ref, tag: values.tag, version: values.version });
  if (refusal) refuse(`release-dispatch: ${refusal}`);
  setOutput("commit", commit);
  if (values.version !== undefined) setOutput("version", values.version);
  if (values.version !== undefined) setOutput("channel", channelOf({ cliVersion: values.version }));
  console.log(`release-dispatch: ${values.tag} (${commit.slice(0, 12)}) is a release of this branch.`);
}
