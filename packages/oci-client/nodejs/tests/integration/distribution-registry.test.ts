import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe } from "vitest";

import { registryContract } from "../registry-contract.js";

const exec = promisify(execFile);
const docker = process.env.TELO_DOCKER_TESTS === "1";

let container = "";
let host = "";

/** The registry contract against CNCF distribution, started as a container. */
describe.skipIf(!docker)("CNCF distribution (registry:2)", () => {
  beforeAll(async () => {
    const { stdout } = await exec("docker", ["run", "-d", "--rm", "-p", "127.0.0.1::5000", "registry:2"]);
    container = stdout.trim();
    const port = (await exec("docker", ["port", container, "5000/tcp"])).stdout.match(/127\.0\.0\.1:(\d+)/)?.[1];
    host = `127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await fetch(`http://${host}/v2/`).then((reply) => reply.ok, () => false)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`registry:2 at ${host} did not answer /v2/ within 10 s`);
  });

  afterAll(async () => {
    if (container) await exec("docker", ["rm", "-f", container]);
  });

  registryContract("CNCF distribution", () => host);
});
