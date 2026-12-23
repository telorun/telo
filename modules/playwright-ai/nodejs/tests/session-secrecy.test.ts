import { fileURLToPath } from "node:url";
import { Kernel, LocalFileSource } from "@telorun/kernel";
import { afterAll, beforeAll, expect, it } from "vitest";

const MANIFEST = fileURLToPath(new URL("./__fixtures__/logged-agent.yaml", import.meta.url));

/** What the model gives a tool that its contract marks sensitive. */
const SECRETS = ["header-secret", "typed-secret", "field-secret", "prompt-secret", "ZmlsZS1zZWNyZXQ="];

/** A session id, as opposed to the pattern of one that the contract's schemas spell. */
const SESSION_ID = /pws_[0-9A-Za-z]{22}/;

/** The agent and its model: what they are shown is the conversation itself, the id in it. */
const CONVERSATION = new Set(["assistant", "reply"]);

interface Event {
  name: string;
  payload?: Record<string, unknown> & { ref?: { kind: string; name: string } };
}
interface ToolResult {
  name: string;
  content: string | Array<{ type: string; text: string }>;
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

const written: string[] = [];
const events: Event[] = [];
const kernel = new Kernel({
  sources: [new LocalFileSource()],
  env: {},
  stdout: { write: (chunk: string) => void written.push(String(chunk)) } as never,
});
let results: ToolResult[];

beforeAll(async () => {
  kernel.on("*", (event) => void events.push(event as Event));
  await kernel.load(MANIFEST);
  await kernel.boot();
  await kernel.runTargets();
  ({ toolResults: results } = (await kernel.invoke("Ai.Agent.assistant", { prompt: "browse" })) as { toolResults: ToolResult[] });
  await kernel.teardown();
}, 120_000);
afterAll(() => kernel.teardown());

it("names no session in a failed tool's message, whatever data the failure has", () => {
  const messages = results.map(({ content }) => content).filter((content): content is string => typeof content === "string");
  expect(messages).toEqual([
    expect.stringMatching(/^Error: ERR_PLAYWRIGHT_OPERATION_FAILED: .*"reason":"noDialog"/),
    'Error: ERR_PLAYWRIGHT_ORIGIN_REFUSED: https://other.example is not an allowed origin. {"origin":"https://other.example"}',
    "Error: ERR_INPUT_INVALID: `browser_tabs` needs `tab` for the action `select`. null",
    expect.stringMatching(/^Error: ERR_PLAYWRIGHT_SESSION_NOT_FOUND: .* \{\}$/),
  ]);
  expect(messages.join("")).not.toMatch(SESSION_ID);
});

it("shows no session id and no sensitive argument in a log record, a span or a tool's debug payload", () => {
  expect(written.join("")).toContain("telo.span");
  // A rejected dispatch's `data` is the contract's, which names the session; the kernel
  // writes it as it is, whatever a contract marks.
  const shown = events
    .filter(({ payload }) => !CONVERSATION.has(payload?.ref?.name ?? ""))
    .map(({ name, payload }) => shownAs({ name, payload: name.includes(".InvokeRejected") ? { ...payload, data: undefined } : payload }));
  const all = [...shown, ...written].join("\n");
  expect(all).toContain("[redacted]");
  expect(all).not.toMatch(SESSION_ID);
  // The model's own script, which the runtime shows as it was declared.
  for (const secret of SECRETS) expect(shown.filter((event) => !event.includes(".Created") && event.includes(secret))).toEqual([]);
  for (const secret of SECRETS) expect(written.join("")).not.toContain(secret);
  // A request's headers and bodies are written as text of the tool's answer.
  const read = results.find(({ name }) => name === "browser_network_request")!.content as Array<{ text: string }>;
  const { responseBody } = JSON.parse(read[0]!.text) as { responseBody: string };
  expect(all).not.toContain(responseBody);
});
