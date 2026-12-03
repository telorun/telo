/**
 * The shape of `telo-workspace.yaml`, declared as data: the `release:` block
 * `@telorun/release` declares — with the keys each ecosystem a Telo host serves
 * reads on a unit entry — and the `env:` block `telo run` reads and the `audit:` block `telo audit` reads.
 *
 * One declaration read by the lenient reader and by the editor's completion, so
 * the editor never offers a key the checker rejects.
 */

import {
  releaseBlockSchema,
  type EcosystemAdapter,
  type WorkspaceBlockSchema,
  type WorkspaceKeySchema,
} from "@telorun/release";
import { TELO_RELEASE_ADAPTERS } from "./telo-adapter.js";

/** Keys an `env.files` entry may carry in its object form. A bare filename is
 *  an entry that is not sensitive. */
export const ENV_FILE_ENTRY_KEYS: Readonly<Record<string, WorkspaceKeySchema>> = {
  name: {
    type: "string",
    description: "The filename collected in each directory the walk visits. A / or a glob is an error.",
    examples: [".env", ".env.local"],
  },
  sensitive: {
    type: "boolean",
    description:
      "The file holds values that must not be committed or synced: secrets and sensitive need fields are written to it, and a secret read from any other file is warned about. It does not affect log redaction.",
  },
};

export const ENV_BLOCK_SCHEMA: WorkspaceBlockSchema = {
  description: "How `telo run` resolves a manifest's environment.",
  properties: {
    roots: {
      type: "string[]",
      description:
        "How far up the .env walk may climb. Workspace-relative, gitignore-style, matched against each ancestor directory; the nearest match stops the walk. Omitted: the walk stops at this file.",
    },
    files: {
      type: "entry[]",
      description:
        "Which files are collected in each directory, later winning within one directory. Each is a filename, or { name, sensitive } — a sensitive file holds values that must not be committed or synced. Filenames only — a / or a glob is an error. Declaring it replaces the default [.env, { name: .env.local, sensitive: true }]; [] collects none.",
      examples: [".env", ".env.local"],
      entry: { key: "name", properties: ENV_FILE_ENTRY_KEYS },
    },
  },
};

/** Keys an `audit.ignore` entry carries; all three are required. */
export const AUDIT_IGNORE_ENTRY_KEYS: Readonly<Record<string, WorkspaceKeySchema>> = {
  id: {
    type: "string",
    description: "The advisory accepted: its id, or any alias of it (GHSA-…, CVE-…).",
    examples: ["GHSA-83w8-p2f5-377r", "CVE-2026-15074"],
  },
  reason: {
    type: "string",
    description: "Why the advisory is accepted. Required: an acceptance with no reason is refused.",
  },
  expires: {
    type: "string",
    description: "The last day the acceptance holds, as YYYY-MM-DD. After it the advisory is an error again.",
    examples: ["2026-12-31"],
  },
};

export const AUDIT_BLOCK_SCHEMA: WorkspaceBlockSchema = {
  description: "How `telo audit` judges an application's components.",
  properties: {
    ignore: {
      type: "entry[]",
      description:
        "Advisories accepted until a date, each { id, reason, expires } with all three required. An entry matches an advisory whose id or any alias equals its id.",
      examples: ["GHSA-83w8-p2f5-377r"],
      entry: { key: "id", properties: AUDIT_IGNORE_ENTRY_KEYS },
    },
  },
};

export const TELO_BLOCK_SCHEMA: WorkspaceBlockSchema = {
  description:
    "The telo version this workspace's applications are deployed on: `telo: 0.150.0`, or the long form below. Only deploying reads it.",
  properties: {
    version: {
      type: "string",
      description: "The exact published telo version every application deploys on: a full major.minor.patch, a candidate as 0.150.0-rc.1. Ranges are refused.",
      examples: ["0.150.0"],
    },
    overrides: {
      type: "mapping",
      description:
        "Applications that deploy on another version, keyed by the application's workspace-relative path or an oci:// repository, each valued with an exact version. A path must name a Telo.Application.",
      examples: ["apps/worker", "oci://ghcr.io/acme/status"],
    },
  },
};

export const DEPLOY_STAGE_KEYS: Readonly<Record<string, WorkspaceKeySchema>> = {
  controlPlane: {
    type: "string",
    description: "Another control plane for this stage. It never inherits the block's project: a deploy there creates or links one.",
    examples: ["https://console.telo.cloud/acme"],
  },
  project: {
    type: "string",
    description: "Another project for this stage, on the block's control plane unless the stage names its own.",
  },
};

export const DEPLOY_BLOCK_SCHEMA: WorkspaceBlockSchema = {
  description: "Where `telo deploy` and Studio deploy this workspace's applications.",
  properties: {
    controlPlane: {
      type: "string",
      description: "The control plane's address: an https URL, which may carry a path (http only for localhost). No query, fragment or credentials.",
      examples: ["https://console.telo.cloud/acme"],
    },
    project: {
      type: "string",
      description: "The project's id as the control plane printed it. Absent until the first deploy has created or chosen one.",
    },
    stages: {
      type: "mapping",
      description:
        "Stages that differ from the block, each { controlPlane?, project? }. The stages themselves are kept at the control plane; an entry only says where one deploys differently.",
    },
  },
};

/**
 * Every block, and every key in it, is optional — a marker whose whole content
 * is comments is valid, and is what a runner seeds for the cache anchor alone.
 */
export function workspaceSchema(
  adapters: readonly EcosystemAdapter[],
): Readonly<Record<string, WorkspaceBlockSchema>> {
  return {
    release: releaseBlockSchema(adapters),
    env: ENV_BLOCK_SCHEMA,
    audit: AUDIT_BLOCK_SCHEMA,
    telo: TELO_BLOCK_SCHEMA,
    deploy: DEPLOY_BLOCK_SCHEMA,
  };
}

/** The marker as a Telo host reads it. */
export const WORKSPACE_SCHEMA = workspaceSchema(TELO_RELEASE_ADAPTERS);

export const WORKSPACE_BLOCKS: readonly string[] = Object.keys(WORKSPACE_SCHEMA);

/** One `env.files` entry. A bare filename in the file normalizes to this, not
 *  sensitive. */
export interface EnvFileEntry {
  readonly name: string;
  readonly sensitive: boolean;
}

/** Built-in when `env.files` is absent, `.env.local` the one holding secrets. */
export const DEFAULT_ENV_FILES: readonly EnvFileEntry[] = [
  { name: ".env", sensitive: false },
  { name: ".env.local", sensitive: true },
];
