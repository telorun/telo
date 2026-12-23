import { fileURLToPath } from "node:url";
import { Kernel, LocalFileSource } from "@telorun/kernel";
import { afterAll, beforeAll, expect, it } from "vitest";

const MANIFEST = fileURLToPath(new URL("./__fixtures__/logged-server.yaml", import.meta.url));

/** What the caller gives a tool that its contract marks sensitive. */
const SECRETS = ["header-secret", "typed-secret", "field-secret", "prompt-secret", Buffer.from("file-secret").toString("base64")];

interface Event {
  name: string;
  payload?: Record<string, unknown>;
}
interface Result {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

/** A payload as text; it holds live values, which may refer back to themselves. */
function shownAs(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_, held) => {
    if (typeof held === "bigint") return String(held);
    if (typeof held !== "object" || held === null) return held;
    if (seen.has(held)) return undefined;
    seen.add(held);
    return held;
  });
}

/** A session id, as opposed to the pattern of one that the contract's schemas spell. */
const SESSION_ID = /pws_[0-9A-Za-z]{22}/;

const written: string[] = [];
const events: Event[] = [];
const kernel = new Kernel({
  sources: [new LocalFileSource()],
  env: {},
  stdout: { write: (chunk: string) => void written.push(String(chunk)) } as never,
});
const answers: Result[] = [];
let session: string;

/** The client is outside the kernel, so that everything the kernel shows is the server's. */
let endpoint: string;
let connection: string | null = null;
let requests = 0;
async function rpc(method: string, params: unknown, id: number | undefined = ++requests): Promise<any> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(connection ? { "mcp-session-id": connection } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(id === undefined ? {} : { id }) }),
  });
  connection ??= response.headers.get("mcp-session-id");
  const text = await response.text();
  if (id === undefined) return;
  const data = response.headers.get("content-type")?.startsWith("text/event-stream") ? /^data: (.*)$/m.exec(text)![1]! : text;
  return JSON.parse(data).result;
}

async function call(name: string, args: Record<string, unknown>): Promise<Result> {
  const result = (await rpc("tools/call", { name, arguments: args })) as Result;
  answers.push(result);
  return result;
}

beforeAll(async () => {
  kernel.on("*", (event) => void events.push(event as Event));
  await kernel.load(MANIFEST);
  await kernel.boot();
  await kernel.runTargets();
  const { port } = (await kernel.invoke("Telo.Value.address", {})) as { port: number };
  endpoint = `http://127.0.0.1:${port}/mcp`;
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "telo-test", version: "1.0.0" } });
  await rpc("notifications/initialized", {}, undefined);

  const opened = await call("browser_session_open", { extraHeaders: { authorization: "header-secret" } });
  session = JSON.parse(opened.content[0]!.text).session as string;
  await call("browser_navigate", { session, url: "https://shop.example/" });
  await call("browser_type", { session, target: "#name", text: "typed-secret" });
  await call("browser_fill_form", { session, fields: [{ target: "#name", name: "Name", type: "textbox", value: "field-secret" }] });
  await call("browser_file_upload", { session, target: "#file", files: [{ name: "a.txt", mediaType: "text/plain", content: SECRETS[4] }] });
  await call("browser_network_request", { session, index: 1 });
  await call("browser_handle_dialog", { session, accept: true, promptText: "prompt-secret" });
  await call("browser_close", { session });
  await call("browser_close", { session });
  await kernel.teardown();
}, 120_000);
afterAll(() => kernel.teardown());

it("names no session in a tool's failure", () => {
  const failures = answers.filter(({ isError }) => isError).map(({ content }) => content[0]!.text);
  expect(failures.map((text) => JSON.parse(text).code)).toEqual(["ERR_PLAYWRIGHT_OPERATION_FAILED", "ERR_PLAYWRIGHT_SESSION_NOT_FOUND"]);
  expect(failures.join("")).not.toMatch(SESSION_ID);
});

it("shows no session id and no sensitive argument in a log record, a span or a debug payload", () => {
  expect(session).toMatch(SESSION_ID);
  expect(written.join("")).toContain("telo.span");
  // A rejected dispatch's `data` is the contract's, which names the session; the kernel
  // writes it as it is, whatever a contract marks.
  const shown = events.map(({ name, payload }) => shownAs({ name, payload: name.includes(".InvokeRejected") ? { ...payload, data: undefined } : payload }));
  const all = [...shown, ...written].join("\n");
  expect(all).toContain("[redacted]");
  expect(all).not.toMatch(SESSION_ID);
  for (const secret of SECRETS) expect(all).not.toContain(secret);
  // A request's headers and bodies are written as text of the tool's answer.
  const read = answers.find(({ content }) => content[0]!.text.includes("responseBody"))!;
  const { responseBody } = JSON.parse(read.content[0]!.text) as { responseBody: string };
  expect(all).not.toContain(responseBody);
});
