// The engine as a Bun process runs it: one JSON line per event, then its ending.

import { startShareTunnel } from "../../src/index.js";
import { TestCredentialProvider } from "./test-credential-provider.js";

const [tunnelUrl, port] = process.argv.slice(2);
const line = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

const tunnel = startShareTunnel({
  tunnelUrl: tunnelUrl!,
  runnerUrl: "https://runner.test",
  credentials: new TestCredentialProvider(),
  ports: [{ name: "http", port: Number(port) }],
  onEvent: line,
});
line(await tunnel.ended);
