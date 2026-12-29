import assert from "node:assert/strict";
import { after, before, test } from "node:test";

// Tested directly: only the reader's browser runs this call, so no page the
// server answers shows its result.
import { searchModules } from "../app/api.ts";
import { sendJson, startStubHub } from "./harness.mjs";

const REQUEST = {
  query: "",
  category: "tools",
  publisher: "",
  sort: "relevance",
  runtime: "",
  type: "all",
  showDeprecated: false,
  hideContractOnly: false,
  purpose: "starter",
  offset: 0,
};

let hub;

before(async () => {
  hub = await startStubHub();
});

after(async () => {
  await hub?.close();
});

test("a category the purpose holds nothing of is an empty listing", async () => {
  hub.handle = (req, res) =>
    sendJson(res, 400, { code: "ERR_UNKNOWN_CATEGORY", error: 'unknown category "tools"' });
  const result = await searchModules(hub.origin, REQUEST);
  assert.deepEqual([result.ok, result.hits, result.total], [true, [], 0]);
});

test("any other refusal is shown with the hub's message", async () => {
  hub.handle = (req, res) =>
    sendJson(res, 400, { code: "ERR_UNKNOWN_PURPOSE", error: "unknown purpose in [x]" });
  assert.deepEqual(await searchModules(hub.origin, REQUEST), {
    ok: false,
    error: "unknown purpose in [x]",
  });
});
