#!/usr/bin/env node
// Minimal MCP server speaking the stdio transport. Hand-rolled — no SDK
// dependency, since the fixture lives outside any package's node_modules and
// can't reliably resolve workspace dependencies. Lives under __fixtures__ so
// the kernel test runner skips it.
//
// Protocol: newline-delimited JSON-RPC 2.0 over stdin/stdout. Supports just
// what the stdio tests need: initialize, notifications/initialized,
// notifications/cancelled, tools/list, tools/call (echo; env_value, a variable of the process; wait_for_cancel, which
// never answers; cancelled_count, how many of those the client cancelled),
// prompts/list and prompts/get (greet, rendering its `who` argument). Started
// with `--malformed-prompt-list`, prompts/list answers `{ items: [] }`.

import { argv, stdin, stdout } from "node:process";

const malformedPromptList = argv.includes("--malformed-prompt-list");

stdin.setEncoding("utf8");
let buffer = "";
const waiting = new Set();
let cancelled = 0;

function write(envelope) {
  stdout.write(JSON.stringify(envelope) + "\n");
}

function handle(message) {
  const { id, method, params } = message ?? {};

  if (method === "initialize") {
    write({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: "mcp-client-stdio-fixture", version: "0.1.0" },
      },
    });
    return;
  }

  // notifications carry no id — no response.
  if (method === "notifications/initialized") return;
  if (method === "notifications/cancelled") {
    if (waiting.delete(params?.requestId)) cancelled++;
    return;
  }

  if (method === "tools/list") {
    write({
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "echo",
            description: "Echo the input message back.",
            inputSchema: {
              type: "object",
              properties: { message: { type: "string" } },
              required: ["message"],
            },
          },
          {
            name: "env_value",
            description: "Return an environment variable of this process.",
            inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
          },
        ],
      },
    });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (name === "wait_for_cancel") {
      waiting.add(id);
      return;
    }
    if (name === "env_value") {
      write({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(process.env[args.name] ?? "") }] } });
      return;
    }
    if (name === "cancelled_count") {
      write({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(cancelled) }] } });
      return;
    }
    if (name !== "echo") {
      write({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
        },
      });
      return;
    }
    write({
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: String(args.message ?? "") }],
      },
    });
    return;
  }

  if (method === "prompts/list") {
    if (malformedPromptList) {
      write({ jsonrpc: "2.0", id, result: { items: [] } });
      return;
    }
    write({
      jsonrpc: "2.0",
      id,
      result: {
        prompts: [
          {
            name: "greet",
            description: "Greets someone.",
            arguments: [{ name: "who", description: "Who to greet.", required: true }],
          },
        ],
      },
    });
    return;
  }

  if (method === "prompts/get") {
    if (params?.name !== "greet") {
      write({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown prompt: ${params?.name}` },
      });
      return;
    }
    write({
      jsonrpc: "2.0",
      id,
      result: {
        description: "A greeting",
        messages: [
          {
            role: "user",
            content: { type: "text", text: `Say hello to ${params?.arguments?.who ?? "nobody"}.` },
          },
        ],
      },
    });
    return;
  }

  if (id !== undefined && id !== null) {
    write({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch (err) {
      process.stderr.write(`fixture: malformed JSON-RPC: ${err.message}\n`);
    }
  }
});

stdin.on("end", () => process.exit(0));
