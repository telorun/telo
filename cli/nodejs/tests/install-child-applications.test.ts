import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeTarGz } from "@telorun/kernel";

import { install } from "../src/commands/install.js";
import { Output, installOutput } from "../src/output.js";

/**
 * `telo install` warms what an application boots: the application a resource
 * runs (`x-telo-application-source`), into the cache its parent shares, and the
 * files a local module's `sources:` block stages — which a run would otherwise
 * fetch on first use.
 */

const PAYLOAD = Buffer.from("payload bytes\n");
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

let server: http.Server;
let base: string;
let dir: string;
let restoreOutput: () => void;
let stdout: string[];
let stderr: string[];
const saved = { cache: process.env.TELO_CACHE_DIR };

beforeAll(async () => {
  const archive = await makeTarGz([{ name: "package/payload.txt", content: PAYLOAD }]);
  server = http.createServer((req, res) => {
    if (req.url === "/data-1.0.0.tgz") res.writeHead(200).end(archive);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-install-children-")));
  process.env.TELO_CACHE_DIR = path.join(dir, "cache");
  stdout = [];
  stderr = [];
  restoreOutput = installOutput(
    new Output({
      format: "json",
      stdout: { write: (chunk) => stdout.push(chunk) },
      stderr: { write: (chunk) => stderr.push(chunk) },
      env: { NO_COLOR: "1" },
    }),
  );
});

afterEach(() => {
  restoreOutput();
  process.exitCode = undefined;
  if (saved.cache === undefined) delete process.env.TELO_CACHE_DIR;
  else process.env.TELO_CACHE_DIR = saved.cache;
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): string {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

/** A library whose kind runs the application at `source`, staging one file. */
function library(sha256: string): void {
  write(
    "lib/telo.yaml",
    `kind: Telo.Library
metadata: { name: Acme, version: 1.0.0, license: MIT }
exports: { kinds: [Runs] }
assets: [./assets/]
sources:
  data:
    version: 1.0.0
    purl: pkg:generic/data
    url: ${base}/data-{version}.tgz
    archive: tar.gz
    notices: [./assets/payload.txt]
    entries:
      ./assets/payload.txt: { upstream: x, member: package/payload.txt, sha256: "${sha256}", executable: false }
---
kind: Telo.Definition
metadata: { name: Runs }
capability: Telo.Runnable
schema:
  type: object
  required: [source]
  additionalProperties: false
  properties:
    source: { type: string, x-telo-application-source: {} }
`,
  );
}

function application(name: string, body = ""): string {
  return write(
    `${name}/telo.yaml`,
    `kind: Telo.Application\nmetadata: { name: ${name[0]!.toUpperCase()}${name.slice(1)}, version: 1.0.0 }\n${body}`,
  );
}

const reported = () => JSON.parse(stdout.join("")) as { ok: boolean; installed: string[]; failed: string[] };

describe("telo install", () => {
  it("warms the application a resource runs, transitively, and stages a local module's sources", async () => {
    library(sha(PAYLOAD));
    application("leaf");
    application("middle", "imports: { Acme: ../lib }\ntargets: [!ref leaf]\n---\nkind: Acme.Runs\nmetadata: { name: leaf }\nsource: ../leaf/telo.yaml\n");
    const entry = application(
      "root",
      "imports: { Acme: ../lib }\ntargets: [!ref middle]\n---\nkind: Acme.Runs\nmetadata: { name: middle }\nsource: ../middle/telo.yaml\n",
    );

    await install({ paths: [entry] });

    expect(reported().ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "lib/assets/payload.txt"))).toEqual(PAYLOAD);
    // One analysis stamp per application the run boots: the root, its child and the child's.
    expect(fs.readdirSync(path.join(dir, "cache", "analysis")).length).toBe(3);
  });

  it("fails the install when a child application cannot be loaded", async () => {
    library(sha(PAYLOAD));
    const entry = application(
      "root",
      "imports: { Acme: ../lib }\ntargets: [!ref missing]\n---\nkind: Acme.Runs\nmetadata: { name: missing }\nsource: ../nowhere/telo.yaml\n",
    );

    await install({ paths: [entry] });

    expect(reported().ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(stderr.join("")).toContain("cannot resolve the application at '../nowhere/telo.yaml'");
  });

  it("refuses a staged file whose bytes do not match its pin, naming the file", async () => {
    library("0".repeat(64));
    const entry = application("root", "imports: { Acme: ../lib }\n");

    await install({ paths: [entry] });

    expect(reported().ok).toBe(false);
    expect(stderr.join("")).toContain("'assets/payload.txt' of source 'data' but its archive does not hold the pinned file");
    expect(fs.existsSync(path.join(dir, "lib/assets/payload.txt"))).toBe(false);
  });
});
