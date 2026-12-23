import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

/** Each Playwright MCP tool, the kinds it dispatches to and its arguments, named as Playwright MCP 0.0.88 names them but for the differences in this module's docs. */
const SAFE: Record<string, { kinds: string[]; args: string[] }> = {
  browser_click: tool("Click", "element target doubleClick button modifiers"),
  browser_close: tool("CloseSession", ""),
  browser_console_messages: tool("ListConsoleMessages", "level all cursor limit"),
  browser_drag: tool("Drag", "startElement startTarget endElement endTarget"),
  browser_drop: tool("Drop", "element target files data"),
  browser_emulate_media: tool("EmulateMedia", "colorScheme reducedMotion forcedColors contrast media"),
  browser_evaluate: tool("Evaluate", "element target function"),
  browser_file_upload: tool("UploadFiles", "target files"),
  browser_fill_form: tool("FillForm", "fields"),
  browser_find: tool("FindElements", "text regex maxResults"),
  browser_handle_dialog: tool("HandleDialog", "accept promptText"),
  browser_hover: tool("Hover", "element target"),
  browser_navigate: tool("Navigate", "url"),
  browser_navigate_back: tool("NavigateBack", ""),
  browser_network_request: tool("GetNetworkRequest", "index part"),
  browser_network_requests: tool("ListNetworkRequests", "static filter all cursor limit"),
  browser_press_key: tool("PressKey", "key"),
  browser_resize: tool("ResizeViewport", "width height"),
  browser_select_option: tool("SelectOption", "element target values"),
  browser_snapshot: tool("TakeSnapshot", "target depth boxes"),
  browser_take_screenshot: tool("TakeScreenshot", "element target type fullPage scale omitBackground"),
  browser_type: tool("TypeText", "element target text submit slowly"),
  browser_wait_for: tool("WaitFor", "time text textGone"),
  browser_tabs: tool("ListTabs OpenTab CloseTab SelectTab", "action tab url"),
  browser_session_open: {
    kinds: ["OpenSession"],
    args: ["viewport", "userAgent", "locale", "timeZone", "extraHeaders", "replay"],
  },
  browser_content: tool("GetContent", "maxBytes"),
};
const UNSAFE: Record<string, { kinds: string[]; args: string[] }> = {
  browser_run_code_unsafe: tool("RunCode", "code"),
};

/** A tool of an open session, which takes `session` before its own arguments. */
function tool(kinds: string, args: string): { kinds: string[]; args: string[] } {
  return { kinds: kinds.split(" "), args: ["session", ...args.split(" ").filter(Boolean)] };
}

interface Entry {
  name: string;
  advertised: Record<string, unknown>;
  accepted: unknown;
  kinds: string[];
}

function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

/** The kinds a handler invokes, in the order it writes them. */
function invoked(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(invoked);
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const kind = key === "invoke" ? (value as { kind?: string }).kind : undefined;
    return kind ? [kind.replace(/^Playwright\./, "")] : invoked(value);
  });
}

function bundles(module: "playwright-mcp" | "playwright-ai"): { safe: Entry[]; unsafe: Entry[] } {
  const documents = parseAllDocuments(read(`../../../${module}/telo.yaml`), { logLevel: "error" }).map(
    (document) => document.toJS({ maxAliasCount: -1 }),
  );
  const mcp = module === "playwright-mcp";
  const entries = (name: string): Entry[] => {
    const bundle = documents.find((document) => document.metadata?.name === name);
    return (mcp ? bundle.entries : bundle.tools).map((entry: any) => ({
      name: entry.name,
      advertised: mcp ? entry.argumentsSchema : entry.parameters,
      accepted: (mcp ? entry.handler : entry.tool).inputType.schema,
      kinds: invoked(mcp ? entry.handler : entry.tool),
    }));
  };
  return mcp
    ? { safe: entries("Tools"), unsafe: entries("UnsafeTools") }
    : { safe: entries("tools"), unsafe: entries("unsafeTools") };
}

/** A contract's redaction marks are the one thing it says that the advertised schema may not. */
function unmarked(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(unmarked);
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => key !== "x-telo-sensitive")
      .map(([key, value]) => [key, unmarked(value)]),
  );
}

const mcp = bundles("playwright-mcp");
const ai = bundles("playwright-ai");

describe("the browser tool lists", () => {
  it("cover every operation of the contract", () => {
    const operations: { kind: string }[] = JSON.parse(read("../../../playwright/operations.json"));
    const tabled = Object.values({ ...SAFE, ...UNSAFE }).flatMap(({ kinds }) => kinds);

    expect(tabled.sort()).toEqual(
      [...operations.map(({ kind }) => kind), "OpenSession", "CloseSession"].sort(),
    );
  });

  it.each([
    ["playwright-mcp", mcp],
    ["playwright-ai", ai],
  ] as const)("%s names each tool, its arguments and its operations as the table does", (_, lists) => {
    const described = (entries: Entry[]) =>
      Object.fromEntries(
        entries.map((entry) => [
          entry.name,
          {
            kinds: entry.kinds,
            args: Object.keys(entry.advertised.properties as object).sort(),
          },
        ]),
      );
    const expected = (table: typeof SAFE) =>
      Object.fromEntries(
        Object.entries(table).map(([name, { kinds, args }]) => [name, { kinds, args: [...args].sort() }]),
      );

    expect(described(lists.safe)).toEqual(expected(SAFE));
    expect(described(lists.unsafe)).toEqual(expected(UNSAFE));
  });

  it("advertise the same argument schemas, and accept nothing else", () => {
    const schemas = (entries: Entry[]) =>
      Object.fromEntries(entries.map((entry) => [entry.name, entry.advertised]));

    expect(schemas([...ai.safe, ...ai.unsafe])).toEqual(schemas([...mcp.safe, ...mcp.unsafe]));
    for (const entry of [...mcp.safe, ...mcp.unsafe, ...ai.safe, ...ai.unsafe]) {
      expect(unmarked(entry.accepted), entry.name).toEqual(entry.advertised);
      expect(entry.advertised.additionalProperties, entry.name).toBe(false);
    }
  });
});
