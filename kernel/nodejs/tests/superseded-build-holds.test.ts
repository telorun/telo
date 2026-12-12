import type { Logger } from "@telorun/sdk";
import { realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it } from "vitest";
import { holdBuild } from "../src/controller-loaders/superseded-builds.js";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

let family: string;

beforeEach(async () => {
  family = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), "telo-build-holds-"));
});

afterEach(async () => {
  await fs.rm(family, { recursive: true, force: true });
});

it("holds a build for the process without keeping alive the logger of the kernel that took it", async () => {
  const dir = path.join(family, "entry");
  await fs.mkdir(dir);
  let logger: Logger | undefined = { warn() {} } as unknown as Logger;
  const taken = new WeakRef(logger);

  expect(await holdBuild(dir, logger)).toBe(true);
  logger = undefined;
  // A turn for anything the hold awaited to let go of its frame.
  await new Promise((resolve) => setImmediate(resolve));
  gc();

  expect(taken.deref()).toBeUndefined();
});
