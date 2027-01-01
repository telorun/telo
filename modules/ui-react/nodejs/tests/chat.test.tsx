// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { BUNDLE, loadFixtureComponents, render, uiTexts, wireText, type Rendered } from "./harness.js";
import { FakeIntersections } from "./intersections.js";
import { address, buttonOf, call as mutationCall, component, navigateTo, queryNode } from "./spec-nodes.js";
import { visitorStorageKey } from "../src/browser/identity.js";
import { transcriptMarkdown } from "../src/browser/chat/chat-blocks.js";
import { boundTo, expressionOf } from "./delegated-support.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

// The markdown renderer is a chunk fetched on first use; transforming it is slower than a test waits.
await import("../src/browser/markdown/markdown-view.js");

// jsdom has no object URLs; a file's preview is named after it.
const revoked = vi.fn();
const nameObjectUrls = () => Object.assign(URL, { createObjectURL: (blob: Blob) => `blob:${(blob as File).name}`, revokeObjectURL: revoked });
nameObjectUrls();

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const ATTACHMENTS = { accepts: [{ type: "image", mediaTypes: ["image/png"], maxBytes: 1048576 }], maxPerMessage: 2 };

/** A `command` node over the chat's `chat` root. */
const command = (name: string, text: string, button: Record<string, unknown> = { type: "text" }) => ({
  type: "command",
  command: { root: "chat", path: [name] },
  text: wireText(text),
  button,
  fill: false,
});

/** The header `ui` fills when none is written: a bar whose end holds the export command. */
const DEFAULT_HEADER = [{ type: "bar", start: [], center: [], end: [command("exportTranscript", "Export")], fill: false }];

const chat = (spec: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: "chat",
  spec,
  basePath: "/api/chat",
  header: DEFAULT_HEADER,
  placeholder: null,
  starters: [],
  show: { reasoning: true, toolDetail: true, usage: true, copy: true },
  buttons: {
    copy: { type: "text" },
    edit: { type: "text" },
    regenerate: { type: "text" },
    attach: { type: "text" },
    send: { type: "text" },
    stop: { type: "text" },
  },
  composer: { actions: "inside" },
  conversation: { parameter: "conversation" },
  messageContext: null,
  invalidates: [],
  ...extra,
});

interface Call {
  method: string;
  path: string;
  search: string;
  headers: Headers;
  body?: any;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": status >= 400 ? "application/problem+json" : "application/json" } });

/** A stream of events as a server writes them: each frame's `id` its position. */
const stream = (...frames: [string, string, Record<string, unknown>][]) =>
  new Response(frames.map(([id, type, data]) => `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });

/** Wait for what the page does on its own — a stream's events arriving — letting React draw between looks. */
async function eventually(check: () => void, timeout = 3000): Promise<void> {
  // Read off the performance clock, which a test faking the date leaves running.
  const until = performance.now() + timeout;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (performance.now() > until) throw error;
    }
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 25)));
  }
}

/** A stored entry as the endpoint answers it. */
const entry = (id: string, parent: string | null, role: "user" | "assistant", text: string, extra: Record<string, unknown> = {}) => ({
  id,
  parent,
  turn: "t0",
  siblings: { position: 1, count: 1, previous: null, next: null },
  role,
  parts: [{ type: "text", text }],
  ...extra,
});

/** A branch as pages of it read: newest first. */
const page = (rows: unknown[]) => json({ rows: [...rows].reverse(), total: rows.length, next: null });

/** Links a viewer follows to choose the conversation the page shows. */
const LINKS = [
  { type: "link", text: "to new", to: navigateTo(address("/")) },
  { type: "link", text: "to c1", to: navigateTo(address("/", {}, { conversation: { value: "c1" } })) },
  { type: "link", text: "to c2", to: navigateTo(address("/", {}, { conversation: { value: "c2" } })) },
];

/** Follow the link choosing a conversation, or a new one. */
const go = (r: Rendered, id: string | undefined) => r.click(r.parts("link").find((each) => each.textContent === `to ${id ?? "new"}`) as Element);

/** Show a page holding `node`, with the conversation endpoint answered by `handler`. */
async function show(node: unknown, handler: (call: Call) => Response | Promise<Response> | undefined = () => undefined, options: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  rendered = await render({
    path: "/",
    pages: { "/": { title: "Chat", children: [...LINKS, ...(Array.isArray(node) ? node : [node])] as never } },
    ...options,
    answers: {
      ...(options.answers as Record<string, never> | undefined),
      [`${(options.prefix as string | undefined) ?? ""}/api/chat`]: ({ method, url, init }) => {
        const call: Call = {
          method,
          path: url.pathname.slice(url.pathname.indexOf("/api/chat") + "/api/chat".length),
          search: url.search,
          headers: new Headers(init?.headers),
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        };
        calls.push(call);
        return handler(call) ?? json({ status: 404, code: "ERR_NOT_FOUND", detail: `${call.method} ${call.path}` }, 404);
      },
    },
  });
  return { r: rendered, calls };
}

const textarea = (r: Rendered) => r.container.querySelector<HTMLTextAreaElement>('[data-telo-part="chat-composer"] textarea') as HTMLTextAreaElement;
const say = async (r: Rendered, message: string) => {
  await r.enter(textarea(r), message);
  await r.commit(textarea(r), "enter");
};

describe("what the spec offers", () => {
  it("draws no upload control without attachments, and the stop control only while a reply is written", async () => {
    const { r } = await show(chat({ operations: ["cancel"] }));
    expect(r.parts("chat-composer")).toHaveLength(1);
    for (const part of ["chat-attach", "chat-drop", "chat-stop"]) expect(r.parts(part), part).toEqual([]);
    r.unmount();
    const offered = await show(chat({ attachments: ATTACHMENTS, operations: ["branch", "cancel"] }));
    expect(offered.r.parts("chat-attach")).toHaveLength(1);
    expect(offered.r.parts("chat-stop")).toEqual([]);
  });

  it("names the message box chatMessage in the request's language, whatever the placeholder", async () => {
    const { r } = await show(chat({ operations: [] }, { placeholder: wireText("Zapytaj o cokolwiek", "pl") }), undefined, {
      lang: "pl",
      messages: { chatMessage: wireText("Wiadomość", "pl") },
    });
    expect(textarea(r).getAttribute("aria-label")).toBe("Wiadomość");
    expect(r.part("chat-placeholder").textContent).toBe("Zapytaj o cokolwiek");
    expect(textarea(r).getAttribute("aria-describedby")).toContain(r.part("chat-placeholder").id);
  });
});

describe("the header", () => {
  const stored = (call: Call) => {
    if (call.path === "/conversations/c1") return json({ id: "c1", title: "Quarterly plan", archived: false, turn: "t0", running: false });
    if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi"), entry("e2", "e1", "assistant", "Hello")]);
    return undefined;
  };
  const commandPart = (r: Rendered, name: string) => r.container.querySelector<HTMLButtonElement>(`[data-telo-part="command"][data-command="chat.${name}"]`);

  it("downloads the transcript as Markdown when the export command is pressed, once the transcript holds a message", async () => {
    const created: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => (created.push(blob), "blob:transcript"));
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    const { r } = await show(chat({ operations: [] }), stored);
    expect(commandPart(r, "exportTranscript")?.disabled).toBe(true);
    await go(r, "c1");
    await eventually(() => expect(commandPart(r, "exportTranscript")?.disabled).toBe(false));
    await r.click(commandPart(r, "exportTranscript") as Element);
    expect(clicked).toEqual(["conversation.md"]);
    const written = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(created[0]);
    });
    expect(written).toContain("Hello");
    click.mockRestore();
  });

  it("offers stop only where the endpoint cancels, and disables it while no reply is written", async () => {
    const header = [{ type: "bar", start: [], center: [], end: [command("stop", "Stop", { type: "icon", icon: null, label: "hidden" })], fill: false }];
    const without = await show(chat({ operations: [] }, { header }), stored);
    expect(commandPart(without.r, "stop")).toBeNull();
    without.r.unmount();
    const { r } = await show(chat({ operations: ["cancel"] }, { header }), stored);
    const stop = commandPart(r, "stop") as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect(stop.getAttribute("aria-label")).toBe("Stop");
    expect(stop.getAttribute("data-button")).toBe("icon");
  });

  it("reads the open conversation's summary, and opens a new conversation by clearing the parameter", async () => {
    const header = [
      {
        type: "bar",
        start: [{ type: "value", value: boundTo("conversation", "title"), present: { type: ["string", "null"] }, labels: [], style: "heading", fill: false }],
        center: [],
        end: [command("newConversation", "New conversation")],
        fill: false,
      },
    ];
    const { r } = await show(chat({ operations: [] }, { header }), stored);
    expect(commandPart(r, "newConversation")?.disabled).toBe(true);
    await go(r, "c1");
    await eventually(() => expect(r.part("bar-start").textContent).toBe("Quarterly plan"));
    await r.click(commandPart(r, "newConversation") as Element);
    await eventually(() => expect(window.location.search).toBe(""));
    await eventually(() => expect(r.part("bar-start").textContent).toBe(""));
  });

  it("binds conversation to null for a new conversation, and to nothing while an open one's summary is read", async () => {
    const header = [
      {
        type: "bar",
        start: [
          { type: "value", value: boundTo("conversation", "title"), present: { type: ["string", "null"] }, labels: [], style: "heading", fill: false },
          { type: "text", text: "New conversation", visible: expressionOf("conversation == null") },
        ],
        center: [],
        end: [],
        fill: false,
      },
    ];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { r } = await show(chat({ operations: [] }, { header }), (call) =>
      call.path === "/conversations/c1" ? held.then(() => stored(call) as Response) : stored(call),
    );
    // A node a condition hides stays mounted, so what is drawn is read through its wrapper.
    const label = () => [...r.part("bar-start").querySelectorAll<HTMLElement>(":scope > div")].find((each) => each.textContent === "New conversation") as HTMLElement;
    expect(label().style.display).toBe("contents");
    await go(r, "c1");
    await eventually(() => expect(label().style.display).toBe("none"));
    expect(r.part("bar-start").textContent).toBe("New conversation");
    release();
    await eventually(() => expect(r.part("bar-start").textContent).toBe("Quarterly planNew conversation"));
    expect(label().style.display).toBe("none");
  });

  it("is not drawn when it holds no nodes", async () => {
    const { r } = await show(chat({ operations: [] }, { header: [] }));
    expect(r.parts("chat-header")).toEqual([]);
  });
});

describe("the buttons the page configures", () => {
  const stored = (call: Call) => {
    if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
    if (call.path === "/conversations/c1/entries") {
      return page([entry("e1", null, "user", "Hi"), entry("e2", "e1", "assistant", "Hello", { parts: [{ type: "text", text: "```js\nlet a;\n```" }] })]);
    }
    return undefined;
  };

  it("draws no message copy button when show.copy is off, and leaves a code block's own copy button", async () => {
    const show_ = { reasoning: true, toolDetail: true, usage: true, copy: false };
    const { r } = await show(chat({ operations: [] }, { show: show_ }), stored);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(2));
    expect(r.parts("chat-copy")).toEqual([]);
    await eventually(() => expect(r.container.textContent).toContain("Copy code"));
  });

  it("makes each message focusable and moves the focus between messages with Page Down and Page Up", async () => {
    const { r } = await show(chat({ operations: [] }), stored);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(2));
    const [first, second] = r.parts("chat-message");
    expect(first.getAttribute("tabindex")).toBe("-1");
    const press = (target: Element, key: string) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
    first.focus();
    await press(first, "PageDown");
    expect(document.activeElement).toBe(second);
    await press(second, "PageUp");
    expect(document.activeElement).toBe(first);
  });

  it("draws an icon the page supplies as a glyph served by its digest, its text the button's name and shown beside it on request", async () => {
    const buttons = {
      ...chat({ operations: ["branch"] }).buttons,
      regenerate: { type: "icon", icon: { digest: "d".repeat(64), name: "mark.svg" }, label: "hidden" },
      edit: { type: "icon", icon: { digest: "d".repeat(64), name: "mark.svg" }, label: "shown" },
    };
    const { r } = await show(chat({ operations: ["branch"] }, { buttons }), stored);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(2));
    const regenerate = r.part("chat-regenerate");
    expect(regenerate.getAttribute("aria-label")).toBe("Regenerate");
    expect(regenerate.textContent).toBe("");
    expect(regenerate.querySelector<HTMLElement>('[data-telo-part="glyph"]')?.style.getPropertyValue("--ui-react-glyph")).toBe(`url("/_telo/ui/assets/${"d".repeat(64)}/mark.svg")`);
    const edit = r.part("chat-edit");
    expect(edit.getAttribute("aria-label")).toBeNull();
    expect(edit.textContent).toBe("Edit message");
    expect(edit.querySelector('[data-telo-part="glyph"]')).not.toBeNull();
  });
});

describe("a copy button", () => {
  const stored = (call: Call) => {
    if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
    if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi"), entry("e2", "e1", "assistant", "Hello")]);
    return undefined;
  };
  const buttons = { ...chat({ operations: [] }).buttons, copy: { type: "icon", icon: null, label: "hidden" } };
  const announcer = (r: Rendered) => r.part("chat-announcer").textContent;
  afterEach(() => vi.useRealTimers());

  it("draws a check mark named Copied and announces it once, then reverts; a failed copy draws the failure instead", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { r } = await show(chat({ operations: [] }, { buttons }), stored);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-copy")).toHaveLength(2));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const button = () => r.parts("chat-copy")[1];
    expect(button().getAttribute("aria-label")).toBe("Copy message");
    expect(button().querySelector(".lucide-copy")).not.toBeNull();
    await act(async () => button().dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(writeText).toHaveBeenCalledWith("Hello");
    expect(button().getAttribute("aria-label")).toBe("Copied");
    expect(button().querySelector(".lucide-check")).not.toBeNull();
    expect(announcer(r)).toBe("Copied");
    expect(document.querySelectorAll('[data-telo-part="toast"]')).toHaveLength(0);
    await act(async () => void vi.advanceTimersByTime(2000));
    expect(button().getAttribute("aria-label")).toBe("Copy message");
    expect(button().querySelector(".lucide-copy")).not.toBeNull();
    expect(announcer(r)).toBe("");
    await act(async () => button().dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(button().getAttribute("aria-label")).toBe("Copy message");
    expect(announcer(r)).toBe("");
    expect(r.container.textContent).toContain("ERR_UI_COPY_FAILED");
    // The copy and its failure stay where they happen: the toaster holds nothing.
    expect(document.querySelectorAll('[data-telo-part="toast"]')).toHaveLength(0);
  });
});

describe("starters", () => {
  const starters = [
    { prompt: wireText("Say hi"), onChoose: "send" },
    { prompt: wireText("Summarise the attached PDF"), onChoose: "fill" },
  ];

  it("send at once, or only fill the message box, replacing the draft, focused with the caret at the end", async () => {
    const { r, calls } = await show(chat({ operations: [] }, { starters }), (call) => (call.method === "POST" ? json({ conversation: "c1", turn: "t1" }) : undefined));
    await r.enter(textarea(r), "a draft");
    const [, fill] = r.parts("chat-starter");
    await r.click(fill);
    expect(textarea(r).value).toBe("Summarise the attached PDF");
    expect(document.activeElement).toBe(textarea(r));
    expect(textarea(r).selectionStart).toBe("Summarise the attached PDF".length);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);

    await r.click(r.parts("chat-starter")[0]);
    await eventually(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ message: "Say hi", attachments: [] });
  });
});

describe("a turn", () => {
  it("draws its events, resumes a dropped stream from the last id, and is resumed by an approval", async () => {
    let events = 0;
    const entries = [
      entry("e1", null, "user", "Hello"),
      entry("e2", "e1", "assistant", "Hello there Done"),
    ];
    const messageContext = { product: { value: "kettle" } };
    const { r, calls } = await show(chat({ operations: ["cancel"] }, { messageContext }), (call) => {
      if (call.method === "POST" && call.path === "/turns") return json({ conversation: "c1", turn: `t${calls.filter((each) => each.method === "POST").length}` });
      if (call.path.endsWith("/events")) {
        events += 1;
        if (events === 1) return stream(["1", "reasoning-delta", { text: "Thinking it over" }], ["2", "text-delta", { text: "Hello" }]);
        if (events === 2) {
          return stream(
            ["3", "text-delta", { text: " there" }],
            ["4", "tool-call", { name: "run", id: "call_1", arguments: { cmd: "ls" } }],
            ["5", "approval-request", { id: "a1", toolCallId: "call_1", name: "run", arguments: { cmd: "ls" } }],
            ["6", "turn-end", { reason: "approval" }],
          );
        }
        return stream(["7", "tool-result", { id: "call_1", result: "ok" }], ["8", "text-delta", { text: " Done" }], ["9", "turn-end", { reason: "stop" }]);
      }
      if (call.path === "/conversations/c1/entries") return page(entries);
      return undefined;
    });
    await say(r, "Hello");
    const sent = calls.find((call) => call.method === "POST") as Call;
    expect(sent.body).toEqual({ message: "Hello", attachments: [], messageContext: { product: "kettle" } });
    expect(sent.headers.get("idempotency-key")).toBeTruthy();

    await eventually(() => expect(r.parts("chat-approval")).toHaveLength(1));
    const eventCalls = calls.filter((call) => call.path.endsWith("/events"));
    expect(eventCalls.map((call) => call.headers.get("last-event-id"))).toEqual([null, "2"]);
    expect(r.part("chat-reasoning")).toBeTruthy();
    expect(r.part("chat-tool-name").textContent).toBe("Tool: run");
    expect(r.part("chat-approval-title").textContent).toBe("Approval needed to run run");
    expect(r.parts("chat-message").at(-1)?.textContent).toContain("Hello there");
    expect(r.part("chat-turn-note").textContent).toBe("Waiting for your approval.");

    await r.enter(r.container.querySelector('[data-telo-part="chat-approval"] input') as Element, "not needed");
    await r.click(r.part("chat-approve"));
    const resumed = calls.filter((call) => call.method === "POST").at(-1) as Call;
    expect(resumed.body).toEqual({ conversation: "c1", message: "", attachments: [], approvals: [{ id: "a1", approved: true }] });
    await eventually(() => expect(r.parts("chat-message").at(-1)?.textContent).toContain("Hello there Done"));
    expect(r.parts("chat-approval")).toEqual([]);
    expect(calls.filter((call) => call.path.endsWith("/events"))).toHaveLength(3);
  });

  it("sends on Enter from a box part that is not a native text area, and not from a button", async () => {
    const { r, calls } = await show(chat({ operations: [] }), (call) => (call.method === "POST" ? json({ conversation: "c1", turn: "t1" }) : undefined));
    await r.enter(textarea(r), "Hello");
    const box = r.part("chat-input");
    const custom = document.createElement("div");
    const button = document.createElement("button");
    box.append(custom, button);
    const press = (target: Element) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    await press(button);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
    await press(custom);
    await eventually(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
  });

  it("branches an edited message beside its parent", async () => {
    const entries = [
      entry("e1", null, "user", "Hi"),
      entry("e2", "e1", "assistant", "Hello"),
      entry("e3", "e2", "user", "Thanks"),
      entry("e4", "e3", "assistant", "Welcome"),
    ];
    const { r, calls } = await show(chat({ operations: ["branch"] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page(entries);
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
      return undefined;
    });
    await go(r, "c1");
    expect(r.parts("chat-edit")).toHaveLength(2);
    await r.click(r.parts("chat-edit")[1]);
    await r.enter(r.container.querySelector('[data-telo-part="chat-edit-form"] textarea') as Element, "Thanks a lot");
    await r.click(r.part("submit"));
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ conversation: "c1", parent: "e2", message: "Thanks a lot", attachments: [] });
  });

  it("branches an edited root beside the existing roots with a null parent", async () => {
    const { r, calls } = await show(chat({ operations: ["branch"] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi"), entry("e2", "e1", "assistant", "Hello")]);
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
      return undefined;
    });
    await go(r, "c1");
    await r.click(r.part("chat-edit"));
    await r.enter(r.container.querySelector('[data-telo-part="chat-edit-form"] textarea') as Element, "Hey");
    await r.click(r.part("submit"));
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ conversation: "c1", parent: null, message: "Hey", attachments: [] });
  });

  it("shows where a reloaded message stands among its siblings and reads the sibling's branch through it", async () => {
    const { r, calls } = await show(chat({ operations: ["branch"] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") {
        if (call.search.includes("through=e1c")) return page([entry("e1", null, "user", "Hi"), entry("e1c", "e1", "assistant", "Third")]);
        return page([entry("e1", null, "user", "Hi"), entry("e1b", "e1", "assistant", "Second", { siblings: { position: 2, count: 3, previous: "e1a", next: "e1c" } })]);
      }
      return undefined;
    });
    await go(r, "c1");
    expect(r.part("chat-branch-position").textContent).toBe("2 of 3");
    await r.click(r.part("chat-branch-next"));
    await eventually(() => expect(r.parts("chat-message").at(-1)?.textContent).toContain("Third"));
    expect(calls.filter((call) => call.path.endsWith("/entries")).at(-1)?.search).toContain("through=e1c");
  });

  it("draws a pending approval after a reload and resumes the turn from the entry holding the call", async () => {
    const waiting = entry("e2", "e1", "assistant", "Running it", {
      toolCalls: [{ id: "call_1", name: "run", arguments: { cmd: "ls" }, approval: { id: "a1", decision: null } }],
    });
    const { r, calls } = await show(chat({ operations: ["cancel"] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Go"), waiting]);
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return stream(["1", "tool-result", { id: "call_1", result: "ok" }], ["2", "text-delta", { text: " Done" }], ["3", "turn-end", { reason: "stop" }]);
      return undefined;
    });
    await go(r, "c1");
    expect(r.parts("chat-approval")).toHaveLength(1);
    await r.click(r.part("chat-approve"));
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ conversation: "c1", parent: "e2", message: "", attachments: [], approvals: [{ id: "a1", approved: true }] });
  });

  it("draws one card and one answered call where a result follows the entry holding the calls, and approves from that entry", async () => {
    const asking = entry("e2", "e1", "assistant", "", {
      parts: [],
      toolCalls: [
        { id: "call_1", name: "look", arguments: {} },
        { id: "call_2", name: "run", arguments: { cmd: "ls" }, approval: { id: "a1", decision: null } },
      ],
    });
    const answered = entry("e3", "e2", "assistant", "", { parts: [], toolResults: [{ id: "call_1", result: "found" }] });
    const { r, calls } = await show(chat({ operations: ["cancel"] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Go"), asking, answered]);
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return stream(["1", "tool-result", { id: "call_2", result: "ok" }], ["2", "turn-end", { reason: "stop" }]);
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-approval")).toHaveLength(1));
    // The gated call draws no result yet; the other one is answered.
    expect(r.parts("chat-tool").map((each) => each.getAttribute("data-status"))).toEqual(["done", "running"]);
    await r.click(r.part("chat-approve"));
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ conversation: "c1", parent: "e2", message: "", attachments: [], approvals: [{ id: "a1", approved: true }] });
  });

  it("draws a reply stored as an entry of calls, one per result and one answer as one message, each call answered", async () => {
    const stored = [
      entry("e1", null, "user", "Convert it"),
      entry("e2", "e1", "assistant", "", {
        parts: [],
        toolCalls: [
          { id: "call_1", name: "convert", arguments: { to: "PLN" } },
          { id: "call_2", name: "convert", arguments: { to: "USD" } },
        ],
        usage: { inputTokens: 10, outputTokens: 2 },
      }),
      entry("e3", "e2", "assistant", "", { parts: [], toolResults: [{ id: "call_1", result: { amount: 1098 } }] }),
      entry("e4", "e3", "assistant", "", { parts: [], toolResults: [{ id: "call_2", result: "unavailable", isError: true }] }),
      entry("e5", "e4", "assistant", "Done.", { usage: { inputTokens: 20, outputTokens: 5 } }),
    ];
    const { r } = await show(chat({ operations: [] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page(stored);
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message").map((each) => each.getAttribute("data-role"))).toEqual(["user", "assistant"]));
    expect(r.parts("chat-tool").map((each) => each.getAttribute("data-status"))).toEqual(["done", "failed"]);
    expect(r.parts("chat-message").map((each) => each.getAttribute("aria-posinset"))).toEqual(["1", "2"]);
    expect(r.parts("chat-message")[1].textContent).toContain("Done.");
    expect(r.part("chat-usage").textContent).toContain("30");
    const markdown = transcriptMarkdown(stored as never, { user: "You", assistant: "Assistant", notification: () => "" }, "/api/chat");
    expect(markdown.match(/## Assistant/g)).toHaveLength(1);
    expect(markdown).toContain('"amount": 1098');
  });

  it("draws a call's arguments each under its name, a text as written with its line breaks and anything nested as JSON", async () => {
    const waiting = entry("e2", "e1", "assistant", "Saving", {
      toolCalls: [{ id: "call_1", name: "save", arguments: { filename: "plan", content: "# Plan\n\n- one", options: { overwrite: true }, retries: 2 }, approval: { id: "a1", decision: null } }],
    });
    const { r } = await show(chat({ operations: ["cancel"] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Go"), waiting]);
      return undefined;
    });
    await go(r, "c1");
    const card = r.part("chat-approval");
    const text = (part: string) => [...card.querySelectorAll(`[data-telo-part="${part}"]`)].map((each) => each.textContent);
    expect(text("chat-tool-label")).toEqual(["filename", "content", "options", "retries"]);
    expect(text("chat-tool-data")).toEqual(["plan", "# Plan\n\n- one", '{\n  "overwrite": true\n}', "2"]);
  });

  it("draws an approval as one line: unfolded while it waits, folded once decided, with its state as a glyph at the end", async () => {
    const call = (id: string, approval: Record<string, unknown>) => ({ id, name: "run", arguments: { cmd: id }, approval });
    const stored = entry("e2", "e1", "assistant", "", {
      parts: [],
      toolCalls: [
        call("c1", { id: "a1", decision: null }),
        call("c2", { id: "a2", decision: { approved: true } }),
        call("c3", { id: "a3", decision: { approved: false, reason: "too risky" } }),
      ],
    });
    const { r } = await show(chat({ operations: ["cancel"] }), (request) => {
      if (request.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (request.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Go"), stored]);
      return undefined;
    });
    await go(r, "c1");
    const cards = r.parts("chat-approval");
    const read = (card: Element) => ({
      status: card.getAttribute("data-status"),
      open: card.querySelector('[data-telo-part="chat-approval-toggle"]')?.getAttribute("aria-expanded"),
      data: card.querySelectorAll('[data-telo-part="chat-tool-data"]').length,
      state: card.querySelector('[data-telo-part="chat-approval-state"]')?.getAttribute("aria-label"),
      decision: card.querySelector('[data-telo-part="chat-approval-decision"]')?.textContent ?? null,
    });
    expect(cards.map(read)).toEqual([
      { status: "pending", open: "true", data: 1, state: "Waiting for your approval.", decision: null },
      { status: "approved", open: "false", data: 0, state: "Approved", decision: "Approved" },
      { status: "rejected", open: "false", data: 0, state: "Rejected: too risky", decision: "Rejected: too risky" },
    ]);
    await r.click(cards[1].querySelector('[data-telo-part="chat-approval-toggle"]') as Element);
    expect(read(r.parts("chat-approval")[1])).toMatchObject({ open: "true", data: 1 });
  });

  it("reopens a running turn by setting its entries aside and tailing its events from the start", async () => {
    let tail: ReadableStreamDefaultController<Uint8Array> | undefined;
    const encoder = new TextEncoder();
    const frame = (id: string, type: string, data: Record<string, unknown>) => encoder.encode(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    let finished = false;
    const { r, calls } = await show(chat({ operations: ["cancel"] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t2", running: !finished });
      if (call.path === "/conversations/c1/entries") {
        const running = (id: string, parent: string | null, role: "user" | "assistant", text: string) => entry(id, parent, role, text, { turn: "t2" });
        return finished
          ? page([entry("e1", null, "user", "Earlier"), entry("e2", "e1", "assistant", "Earlier answer"), running("e3", "e2", "user", "Go on"), running("e4", "e3", "assistant", "Partial text")])
          : page([entry("e1", null, "user", "Earlier"), entry("e2", "e1", "assistant", "Earlier answer"), running("e3", "e2", "user", "Go on"), running("e4", "e3", "assistant", "Partial")]);
      }
      if (call.path === "/turns/t2/events") {
        return new Response(new ReadableStream<Uint8Array>({ start: (controller) => ((tail = controller), controller.enqueue(frame("1", "text-delta", { text: "Partial" }))) }), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message").at(-1)?.textContent).toContain("Partial"));
    expect(r.container.textContent?.split("Partial").length).toBe(2);
    expect(r.container.textContent).toContain("Go on");
    expect(calls.filter((call) => call.path === "/turns/t2/events").map((call) => call.headers.get("last-event-id"))).toEqual([null]);
    finished = true;
    await act(async () => {
      tail?.enqueue(frame("2", "text-delta", { text: " text" }));
      tail?.enqueue(frame("3", "turn-end", { reason: "stop" }));
      tail?.close();
    });
    await eventually(() => expect(r.container.textContent).toContain("Partial text"));
    expect(r.container.textContent?.split("Partial text").length).toBe(2);
  });

  it("shows a refused request with its findings, a failed one with its status's code, and a body the contract refuses", async () => {
    let posts = 0;
    const { r } = await show(chat({ operations: [] }), (call) => {
      if (call.method !== "POST") return undefined;
      posts += 1;
      if (posts === 1) {
        return json({ status: 400, code: "ERR_INPUT_INVALID", detail: "Refused.", data: { issues: [{ pointer: "/body/message", keyword: "required", params: { missingProperty: "message" } }] } }, 400);
      }
      if (posts === 2) return new Response(null, { status: 502 });
      return json({ nothing: true });
    });
    await say(r, "Hello");
    expect([r.part("error-code").textContent, r.part("error-message").textContent]).toEqual(["ERR_INPUT_INVALID", "message: Is required"]);
    await r.click(r.part("chat-retry"));
    expect(r.part("error-code").textContent).toBe("ERR_UI_REQUEST_FAILED");
    await r.click(r.part("chat-retry"));
    expect(r.part("error-code").textContent).toBe("ERR_UI_RESPONSE_INVALID");
  });

  it("keeps one idempotency key for a send, Try again included, and a new key for the next send", async () => {
    const { r, calls } = await show(chat({ operations: [] }), (call) => (call.method === "POST" ? new Response(null, { status: 502 }) : undefined));
    await say(r, "Hello");
    await r.click(r.part("chat-retry"));
    await say(r, "Again");
    const keys = calls.filter((call) => call.method === "POST").map((call) => call.headers.get("idempotency-key"));
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("the message context", () => {
  const messageContext = { product: boundTo("query", "product"), color: boundTo("query", "color"), shop: boundTo("params", "shop") };
  const to = (text: string, path: string, query: Record<string, string> = {}) => ({
    type: "link",
    text,
    to: navigateTo(address(path, {}, Object.fromEntries(Object.entries(query).map(([name, value]) => [name, { value }])))),
  });
  const links = [
    to("bare", "/shop/north"),
    to("mug", "/shop/north", { product: "mug", color: "red" }),
    to("c2", "/shop/north", { conversation: "c2" }),
    to("elsewhere", "/elsewhere"),
  ];
  const follow = (r: Rendered, text: string) => r.click(r.parts("link").find((each) => each.textContent === text) as Element);

  /** A shop's page holding the chat, a send to its endpoint answered by `post`, which defaults to admitting it. */
  async function shop(extra: Record<string, unknown>, post: (number: number) => Response | Promise<Response> | undefined = () => undefined) {
    const posts: { key: string; body: any }[] = [];
    const reports: string[] = [];
    const { r } = await show(
      [],
      (call) => {
        if (call.method === "POST") {
          posts.push({ key: call.headers.get("idempotency-key") as string, body: call.body });
          return post(posts.length) ?? json({ conversation: "c1", turn: `t${posts.length}` });
        }
        if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
        if (/^\/conversations\/c[12]$/.test(call.path)) return json({ id: call.path.slice(-2), title: null, archived: false, turn: null, running: false });
        if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi"), entry("e2", "e1", "assistant", "Hello")]);
        if (call.path === "/conversations/c2/entries") return page([]);
        return undefined;
      },
      {
        path: "/shop/north?product=kettle",
        report: (message: string) => void reports.push(message),
        pages: {
          "/shop/{shop}": {
            title: "Shop",
            query: { product: { type: "string" }, color: { type: "string" }, conversation: { type: "string" } },
            children: [...links, chat({ operations: ["branch"] }, { messageContext, ...extra })],
          },
          "/elsewhere": { title: "Elsewhere", children: [to("back", "/shop/north", { product: "kettle" })] },
        },
      },
    );
    return { r, posts, reports };
  }

  /** A refusal of the request, one finding at each pointer. */
  const refused = (...pointers: string[]) =>
    json({ status: 400, code: "ERR_INPUT_INVALID", detail: "Refused.", data: { issues: pointers.map((pointer) => ({ pointer, keyword: "maxLength", params: { limit: 3 } })) } }, 400);

  /** The send is over once its turn has ended and the stored branch is drawn. */
  const answered = (r: Rendered) => eventually(() => expect(r.part("chat").getAttribute("data-state")).toBe("idle"));

  it("is what the page's bindings hold at each send, a resent message included, and is absent when they hold nothing", async () => {
    const { r, posts } = await shop({ conversation: null });
    await say(r, "Hi");
    await answered(r);
    expect(posts[0].body.messageContext).toEqual({ product: "kettle", shop: "north" });
    await follow(r, "mug");
    await r.click(r.part("chat-regenerate"));
    await answered(r);
    expect(posts[1].body.messageContext).toEqual({ product: "mug", color: "red", shop: "north" });
    r.unmount();

    const none = await shop({ conversation: null, messageContext: { product: boundTo("query", "color") } });
    await say(none.r, "Hi");
    expect(none.posts[0].body).toEqual({ message: "Hi", attachments: [] });
  });

  it("goes without the context after a refusal of it alone, and leaves the refused one out until it changes", async () => {
    const answers = [() => refused("/body/messageContext/product"), () => new Response(null, { status: 502 })];
    const { r, posts, reports } = await shop({ conversation: null }, (number) => answers[number - 1]?.());
    await say(r, "Hi");
    await eventually(() => expect(r.part("error-code").textContent).toBe("ERR_UI_REQUEST_FAILED"));
    expect(posts.map((post) => post.body)).toEqual([
      { message: "Hi", attachments: [], messageContext: { product: "kettle", shop: "north" } },
      { message: "Hi", attachments: [] },
    ]);
    expect(posts[1].key).not.toBe(posts[0].key);

    await follow(r, "mug");
    await r.click(r.part("chat-retry"));
    await answered(r);
    expect(posts[2]).toEqual(posts[1]);

    await follow(r, "elsewhere");
    await eventually(() => expect(r.parts("chat")).toEqual([]));
    await follow(r, "back");
    await eventually(() => expect(r.parts("chat")).toHaveLength(1));
    await say(r, "Again");
    await answered(r);
    expect(posts[3].body).toEqual({ message: "Again", attachments: [] });
    await follow(r, "mug");
    await say(r, "More");
    await answered(r);
    expect(posts[4].body.messageContext).toEqual({ product: "mug", color: "red", shop: "north" });
    expect(posts).toHaveLength(5);
    expect(reports).toEqual(["The endpoint at '/api/chat' refused this page's message context, so the message is sent without it: product (maxLength)."]);
  });

  it("reports a missing property once, by the name its pointer holds", async () => {
    const missing = { pointer: "/body/messageContext/size", keyword: "required", params: { missingProperty: "size" } };
    const { r, reports } = await shop({ conversation: null }, (number) =>
      number === 1 ? json({ status: 400, code: "ERR_INPUT_INVALID", detail: "Refused.", data: { issues: [missing] } }, 400) : undefined,
    );
    await say(r, "Hi");
    await answered(r);
    expect(reports).toEqual(["The endpoint at '/api/chat' refused this page's message context, so the message is sent without it: size (required)."]);
  });

  it("shows a refusal holding any other finding, and sends nothing again", async () => {
    const { r, posts } = await shop({ conversation: null }, () => refused("/body/messageContext/product", "/body/message"));
    await say(r, "Hi");
    await eventually(() => expect(r.part("error-code").textContent).toBe("ERR_INPUT_INVALID"));
    expect(posts).toHaveLength(1);
  });

  it("is the one a message was first sent with when Try again repeats it from the draft", async () => {
    let fail = (): void => {};
    const held = new Promise<Response>((resolve) => (fail = () => resolve(new Response(null, { status: 502 }))));
    const { r, posts } = await shop({}, (number) => (number === 1 ? held : undefined));
    await say(r, "Hi");
    await follow(r, "c2");
    await act(async () => fail());
    await follow(r, "mug");
    await eventually(() => expect(r.parts("chat-retry")).toHaveLength(1));
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual(posts[0]);
  });
});

describe("a new conversation where no parameter names one", () => {
  it("is an empty chat until its first message creates a conversation", async () => {
    const header = [{ type: "bar", start: [], center: [], end: [command("newConversation", "New conversation")], fill: false }];
    const posts: unknown[] = [];
    const { r, calls } = await show(chat({ operations: [] }, { conversation: null, header }), (call) => {
      if (call.method === "POST") return (posts.push(call.body), json({ conversation: `c${posts.length}`, turn: `t${posts.length}` }));
      if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
      if (/^\/conversations\/c\d$/.test(call.path)) return json({ id: call.path.slice(-2), title: null, archived: false, turn: null, running: false });
      if (call.path.endsWith("/entries")) return page([entry("e1", null, "user", "Hi")]);
      return undefined;
    });
    await say(r, "Hi");
    await eventually(() => expect(r.part("chat").getAttribute("data-state")).toBe("idle"));
    const asked = calls.length;
    await r.click(r.container.querySelector('[data-command="chat.newConversation"]') as Element);
    expect(r.parts("chat-message")).toEqual([]);
    expect(calls).toHaveLength(asked);
    await say(r, "Another");
    await eventually(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({ message: "Another", attachments: [] });
  });
});

/** An upload, as the page makes one. */
class FakeUpload {
  static all: FakeUpload[] = [];
  upload: { onprogress?: (event: unknown) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  status = 0;
  statusText = "";
  responseText = "";
  withCredentials = false;
  method = "";
  url = "";
  body?: FormData;
  constructor() {
    FakeUpload.all.push(this);
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  readonly headers: Record<string, string> = {};
  aborted = false;
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: FormData) {
    this.body = body;
    this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

function file(name: string, type: string, size: number): File {
  const made = new File(["x"], name, { type });
  Object.defineProperty(made, "size", { value: size });
  return made;
}

async function drop(r: Rendered, files: File[]) {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files } });
  await act(async () => r.part("chat-composer").dispatchEvent(event));
  await r.settle();
}

describe("attachments", () => {
  it("are checked before any upload, uploaded as multipart with progress, and sent by id", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const { r, calls } = await show(chat({ attachments: ATTACHMENTS, operations: [] }), (call) => {
      if (call.method === "POST" && call.path === "/turns") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
      if (call.path.endsWith("/entries")) return page([]);
      return undefined;
    });
    await drop(r, [file("a.png", "image/png", 10), file("run.exe", "application/x-msdownload", 10), file("huge.png", "image/png", 2 * 1048576), file("b.png", "image/png", 10), file("c.png", "image/png", 10)]);

    expect(r.parts("chat-attachment-refusals")[0].textContent).toMatch(
      /^run\.exe is not an accepted file typehuge\.png is larger than 1\s?MBToo many files\. Limit per message: 2$/,
    );
    expect(FakeUpload.all.map((upload) => [upload.method, upload.url, (upload.body?.get("file") as File).name])).toEqual([
      ["POST", "/api/chat/attachments", "a.png"],
      ["POST", "/api/chat/attachments", "b.png"],
    ]);
    expect(r.parts("chat-attachment-progress").map((each) => each.getAttribute("aria-valuenow"))).toEqual(["25", "25"]);

    await act(async () => {
      FakeUpload.all[0].answer(200, { id: "att_1", mediaType: "image/png", size: 10 });
      FakeUpload.all[1].answer(400, { status: 400, code: "ERR_ATTACHMENT_REFUSED", detail: "Not today." });
    });
    await r.settle();
    expect(r.parts("chat-attachment-item").map((each) => each.getAttribute("data-status"))).toEqual(["done", "failed"]);
    expect(r.part("chat-attachment-problem").textContent).toBe("Uploading b.png failed: Not today.");

    await r.click(r.parts("chat-attachment-remove")[1]);
    await say(r, "See this");
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ message: "See this", attachments: ["att_1"] });
  });
});

describe("an attachment's media type", () => {
  it("is uploaded as the one it was judged by, not the browser's", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const offer = { accepts: [{ type: "file", mediaTypes: ["text/csv"], maxBytes: 1048576 }], maxPerMessage: 2 };
    const { r } = await show(chat({ attachments: offer, operations: [] }));
    await drop(r, [file("rows.csv", "application/vnd.ms-excel", 10)]);
    expect(FakeUpload.all.map((upload) => (upload.body?.get("file") as File).type)).toEqual(["text/csv"]);
  });
});

describe("pictures", () => {
  beforeEach(() => void nameObjectUrls());
  const media = (id: string, name: string) => ({ type: "image", url: `conversations/c1/attachments/${id}`, mediaType: "image/png", name });
  const stored = (call: Call) => {
    if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
    if (call.path === "/conversations/c1/entries") {
      return page([
        entry("e1", null, "user", "Look", { parts: [{ type: "text", text: "Look" }, media("att_1", "a.png")] }),
        entry("e2", "e1", "assistant", "Seen", { parts: [{ type: "text", text: "Seen" }, media("att_2", "b.png"), media("att_3", "c.png")] }),
      ]);
    }
    return undefined;
  };
  const position = (r: Rendered) => r.part("media-viewer-position").textContent;
  const key = (name: string) => act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));

  it("show as a thumbnail from the file the moment it is attached, released when the chip goes", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const { r } = await show(chat({ attachments: ATTACHMENTS, operations: [] }));
    await drop(r, [file("a.png", "image/png", 10)]);
    const thumbnail = r.part("chat-attachment-thumbnail");
    expect([thumbnail.getAttribute("src"), thumbnail.getAttribute("alt")]).toEqual(["blob:a.png", "a.png"]);
    await r.click(r.part("chat-attachment-remove"));
    expect(r.parts("chat-attachment-thumbnail")).toEqual([]);
    expect(revoked).toHaveBeenCalledWith("blob:a.png");
  });

  it("are on the message just sent before its reply ends", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const { r } = await show(chat({ attachments: ATTACHMENTS, operations: [] }), (call) => {
      if (call.method === "POST" && call.path === "/turns") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return new Promise<Response>(() => undefined);
      return undefined;
    });
    await drop(r, [file("a.png", "image/png", 10)]);
    await act(async () => FakeUpload.all[0].answer(200, { id: "att_1", mediaType: "image/png", size: 10 }));
    await r.settle();
    await say(r, "See this");
    const sent = r.parts("chat-image");
    expect(sent.map((each) => [each.getAttribute("src"), each.getAttribute("alt")])).toEqual([["blob:a.png", "a.png"]]);
  });

  it("open a viewer over every picture of the conversation at the one pressed, stepped by buttons and keys, and Escape returns the focus", async () => {
    const { r } = await show(chat({ operations: [] }), stored);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-image")).toHaveLength(3));
    expect(r.parts("chat-image").map((each) => each.getAttribute("src"))).toEqual([
      "/api/chat/conversations/c1/attachments/att_1",
      "/api/chat/conversations/c1/attachments/att_2",
      "/api/chat/conversations/c1/attachments/att_3",
    ]);
    const second = r.parts("chat-image")[1];
    await r.click(second);
    expect([position(r), r.part("media-viewer-image").getAttribute("alt")]).toEqual(["2 of 3", "b.png"]);
    await r.click(r.part("media-viewer-next"));
    expect([position(r), r.part("media-viewer-image").getAttribute("src")]).toEqual(["3 of 3", "/api/chat/conversations/c1/attachments/att_3"]);
    await r.click(r.part("media-viewer-next"));
    expect(position(r)).toBe("1 of 3");
    await key("ArrowLeft");
    expect(position(r)).toBe("3 of 3");
    await key("ArrowRight");
    expect(position(r)).toBe("1 of 3");
    expect(r.part("media-viewer-download").getAttribute("href")).toBe("/api/chat/conversations/c1/attachments/att_1");
    await r.escape();
    expect(r.parts("media-viewer")).toEqual([]);
    expect(document.activeElement).toBe(second);
  });

  it("open from a chip over the pictures of that message box", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const { r } = await show(chat({ attachments: ATTACHMENTS, operations: [] }));
    await drop(r, [file("a.png", "image/png", 10), file("b.png", "image/png", 10)]);
    await r.click(r.parts("chat-attachment-thumbnail")[1]);
    expect([position(r), r.part("media-viewer-image").getAttribute("src")]).toEqual(["2 of 2", "blob:b.png"]);
  });
});

describe("editing a message with files", () => {
  const media = (id: string, name: string) => ({ type: "image", url: `/api/chat/conversations/c1/attachments/${id}`, mediaType: "image/png", name });
  const served = (call: Call) => {
    if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
    if (call.path === "/conversations/c1/entries") {
      return page([entry("e1", null, "user", "Look", { parts: [{ type: "text", text: "Look" }, media("att_1", "a.png"), media("att_2", "b.png")] }), entry("e2", "e1", "assistant", "Seen")]);
    }
    if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
    if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
    return undefined;
  };
  const form = (r: Rendered) => r.container.querySelector('[data-telo-part="chat-edit-form"]') as HTMLElement;
  const within = (r: Rendered, part: string) => [...form(r).querySelectorAll<HTMLElement>(`[data-telo-part="${part}"]`)];
  const posted = (calls: Call[]) => calls.find((call) => call.method === "POST")?.body;

  it("shows the files, removes one and sends the rest", async () => {
    const { r, calls } = await show(chat({ attachments: ATTACHMENTS, operations: ["branch"] }), served);
    await go(r, "c1");
    await r.click(r.part("chat-edit"));
    expect(within(r, "chat-attachment-name").map((each) => each.textContent)).toEqual(["a.png", "b.png"]);
    await r.click(within(r, "chat-attachment-remove")[0]);
    await r.click(r.part("submit"));
    expect(posted(calls)).toEqual({ conversation: "c1", parent: null, message: "Look", attachments: ["att_2"] });
  });

  it("takes a dropped file, waits for its upload and sends it after the kept ones", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const { r, calls } = await show(chat({ attachments: ATTACHMENTS, operations: ["branch"] }), served);
    await go(r, "c1");
    await r.click(r.part("chat-edit"));
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [file("c.png", "image/png", 10), file("d.png", "image/png", 10)] } });
    await act(async () => form(r).dispatchEvent(event));
    await r.settle();
    // Two files are kept, so the limit of two refuses both.
    expect(FakeUpload.all).toHaveLength(0);
    expect(within(r, "chat-attachment-refusals")[0].textContent).toContain("Too many files");
    await r.click(within(r, "chat-attachment-remove")[1]);
    await act(async () => form(r).dispatchEvent(event));
    await r.settle();
    expect(FakeUpload.all).toHaveLength(1);
    expect((r.part("submit") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => FakeUpload.all[0].answer(200, { id: "att_3", mediaType: "image/png", size: 10 }));
    await r.settle();
    expect((r.part("submit") as HTMLButtonElement).disabled).toBe(false);
    await r.click(r.part("submit"));
    expect(posted(calls)).toEqual({ conversation: "c1", parent: null, message: "Look", attachments: ["att_1", "att_3"] });
  });

  it("offers no files where the spec offers no attachments, and resends the ones it has", async () => {
    const { r, calls } = await show(chat({ operations: ["branch"] }), served);
    await go(r, "c1");
    await r.click(r.part("chat-edit"));
    expect([within(r, "chat-attach"), within(r, "chat-attachments")]).toEqual([[], []]);
    await r.click(r.part("submit"));
    expect(posted(calls)).toEqual({ conversation: "c1", parent: null, message: "Look", attachments: ["att_1", "att_2"] });
  });
});

describe("a transcript's images", () => {
  it("are drawn only from app-relative addresses; any other origin is its alt text", async () => {
    const text = "![kept](/api/chat/attachments/a) ![remote](https://evil.example/p.png)";
    const { r } = await show(chat({ operations: [] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "assistant", text)]);
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(r.parts("markdown-image")).toHaveLength(1));
    expect(r.part("markdown-image").getAttribute("src")).toBe("/api/chat/attachments/a");
    expect(r.part("chat-message-body").textContent).toContain("remote");
  });
});

describe("an attachment reference relative to the endpoint", () => {
  const media = { type: "image", url: "conversations/c1/attachments/att_1", mediaType: "image/png", name: "dot.png" };

  it("is drawn from the source's basePath", async () => {
    const { r } = await show(chat({ operations: [] }), (call) => {
      if (call.path === "/conversations/c1") return json({ id: "c1", title: "One", archived: false, turn: "t0", running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "look", { parts: [{ type: "text", text: "look" }, media] })]);
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-image")).toHaveLength(1));
    expect(r.part("chat-image").getAttribute("src")).toBe("/api/chat/conversations/c1/attachments/att_1");
  });

  it("is exported under the basePath, a rooted address as it is", () => {
    const markdown = transcriptMarkdown(
      [entry("e1", null, "user", "look", { parts: [media, { ...media, type: "file", url: "/api/chat/conversations/c1/attachments/att_2", name: "a.pdf" }] }) as never],
      { user: "You", assistant: "Assistant", notification: () => "" },
      "/api/chat/",
    );
    expect(markdown).toContain("![dot.png](/api/chat/conversations/c1/attachments/att_1)");
    expect(markdown).toContain("[a.pdf](/api/chat/conversations/c1/attachments/att_2)");
  });
});

const conversation = (id: string, title: string, running = false, turn = "t0") => ({ id, title, archived: false, updatedAt: "2026-11-01T10:00:00Z", turn, running });

interface World {
  summaries: Record<string, ReturnType<typeof conversation>>;
  entries: Record<string, unknown[]>;
  /** Answers asked before the conversations are. */
  first?: (call: Call) => Response | Promise<Response> | undefined;
}

/** The endpoint of conversations `summaries`, whose state a test changes as it goes. */
const served = (world: World) => (call: Call) => {
  const given = world.first?.(call);
  if (given) return given;
  const match = call.path.match(/^\/conversations\/([^/]+)(\/entries)?$/);
  if (match) return match[2] ? page(world.entries[match[1]] ?? []) : json(world.summaries[match[1]]);
  return undefined;
};

const deferred = () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { promise, resolve };
};

/** A turn's event stream a test writes to as the server would. */
function tail() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  return {
    response: () =>
      new Response(new ReadableStream<Uint8Array>({ start: (started) => (controller = started) }), { status: 200, headers: { "content-type": "text/event-stream" } }),
    push: (id: string, type: string, data: Record<string, unknown>) => controller.enqueue(encoder.encode(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)),
    close: () => controller.close(),
  };
}

const quiet = (ms = 100) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));

const pixels = (value: string) => Number.parseFloat(value) || 0;
const bodyText = (message: Element) => message.querySelector('[data-telo-part="chat-message-body"]')?.textContent ?? "";

/**
 * For one test, the layout jsdom does not do: the transcript a viewport `viewport` pixels tall with no padding
 * and no gap, each message as tall as `height` says, the transcript's `loading` notice 20 pixels and every other
 * part nothing, a message's inline block margins counted; `scrollTop` is held within the content and announced
 * by a scroll event, and each size observer reports on observing and on `resize()`.
 */
function laidOut(height: (message: HTMLElement) => number = () => 100, viewport = 400) {
  const observers = new Set<FakeObserver>();
  const part = (element: Element) => element.getAttribute("data-telo-part");
  const isTranscript = (element: Element) => part(element) === "chat-transcript";
  const own = (element: HTMLElement): number =>
    part(element) === "chat-message" ? height(element) : part(element) === "loading" && element.parentElement && isTranscript(element.parentElement) ? 20 : 0;
  const outer = (element: HTMLElement) => own(element) + pixels(element.style.marginTop) + pixels(element.style.marginBottom);
  const content = (element: Element) => [...element.children].reduce((sum, child) => sum + outer(child as HTMLElement), 0);
  const maxTop = (element: Element) => Math.max(0, content(element) - viewport);
  const entryOf = (target: Element) => {
    const size = (target as HTMLElement).offsetHeight;
    return { target, borderBoxSize: [{ blockSize: size, inlineSize: 0 }], contentBoxSize: [{ blockSize: size, inlineSize: 0 }], contentRect: { height: size, width: 0 } };
  };
  class FakeObserver {
    readonly targets = new Set<Element>();
    constructor(private readonly callback: (entries: unknown[], observer: unknown) => void) {
      observers.add(this);
    }
    observe(target: Element) {
      this.targets.add(target);
      setTimeout(() => this.report([target]));
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
      observers.delete(this);
    }
    report(targets: Element[]) {
      const observed = targets.filter((target) => this.targets.has(target) && target.isConnected);
      if (observed.length > 0) this.callback(observed.map(entryOf), this);
    }
  }
  const tops = new WeakMap<Element, number>();
  const prototype = HTMLElement.prototype;
  const names = ["offsetHeight", "clientHeight", "scrollHeight", "scrollTop", "scrollTo"];
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(prototype, name));
  Object.defineProperties(prototype, {
    offsetHeight: { configurable: true, get: function (this: HTMLElement) { return isTranscript(this) ? viewport : own(this); } },
    clientHeight: { configurable: true, get: function (this: HTMLElement) { return isTranscript(this) ? viewport : 0; } },
    scrollHeight: { configurable: true, get: function (this: HTMLElement) { return isTranscript(this) ? Math.max(viewport, content(this)) : 0; } },
    scrollTop: {
      configurable: true,
      get: function (this: HTMLElement) { return Math.min(tops.get(this) ?? 0, maxTop(this)); },
      set: function (this: HTMLElement, value: number) {
        const before = this.scrollTop;
        tops.set(this, Math.max(0, Math.min(value, maxTop(this))));
        if (this.scrollTop !== before) setTimeout(() => this.dispatchEvent(new Event("scroll")));
      },
    },
    scrollTo: {
      configurable: true,
      value: function (this: HTMLElement, options: { top?: number }) {
        if (options.top !== undefined) this.scrollTop = options.top;
      },
    },
  });
  const scope = [globalThis, window] as { ResizeObserver?: unknown }[];
  const observerBefore = scope.map((each) => each.ResizeObserver);
  for (const each of scope) each.ResizeObserver = FakeObserver;
  onTestFinished(() => {
    names.forEach((name, at) => {
      const descriptor = saved[at];
      if (descriptor) Object.defineProperty(prototype, name, descriptor);
      else delete (prototype as unknown as Record<string, unknown>)[name];
    });
    scope.forEach((each, at) => (each.ResizeObserver = observerBefore[at]));
  });
  const transcript = () => document.querySelector('[data-telo-part="chat-transcript"]') as HTMLElement;
  return {
    transcript,
    atEnd: () => transcript().scrollTop === maxTop(transcript()) && maxTop(transcript()) > 0,
    /** Where a drawn message's top is, from the top of the viewport. */
    topOf(message: Element): number {
      let at = 0;
      for (const child of transcript().children) {
        if (child === message) return at + pixels((child as HTMLElement).style.marginTop) - transcript().scrollTop;
        at += outer(child as HTMLElement);
      }
      throw new Error("the message is not drawn");
    },
    /** Every observed element reports its size again. */
    resize: () => act(async () => {
      for (const observer of observers) observer.report([...observer.targets]);
    }),
    /** The viewer scrolls the transcript to `top`. */
    scrollTo: (top: number) =>
      act(async () => {
        transcript().scrollTop = top;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
  };
}

/** `count` stored entries from `from` on, users and assistants by turns, one after another. */
const conversationOf = (count: number, from = 0) =>
  Array.from({ length: count }, (_, at) => {
    const n = from + at;
    return entry(`m${n}`, n === 0 ? null : `m${n - 1}`, n % 2 === 0 ? "user" : "assistant", `Message ${n}.`);
  });

const messageWith = (r: Rendered, text: string) => r.parts("chat-message").find((each) => bodyText(each) === text) as HTMLElement;

describe("parallel conversations", () => {
  it("keeps the conversation shown when a send starts after a switch, and tails that turn when its conversation is opened again", async () => {
    const start = deferred();
    const world: World = {
      summaries: { c1: conversation("c1", "One"), c2: conversation("c2", "Two") },
      entries: { c1: [entry("a1", null, "user", "A question")], c2: [entry("b1", null, "user", "B text")] },
      first: (call) => {
        if (call.method === "POST" && call.path === "/turns") return start.promise;
        if (call.path === "/turns/t9/events") return stream(["1", "text-delta", { text: "Tail" }], ["2", "turn-end", { reason: "stop" }]);
        return undefined;
      },
    };
    const { r, calls } = await show(chat({ operations: [] }), served(world));
    await go(r, "c1");
    await eventually(() => expect(r.container.textContent).toContain("A question"));
    await say(r, "A follow-up");
    await go(r, "c2");
    await eventually(() => expect(r.container.textContent).toContain("B text"));

    world.summaries.c1 = conversation("c1", "One", true, "t9");
    await act(async () => start.resolve(json({ conversation: "c1", turn: "t9" })));
    await r.settle();
    expect(r.container.textContent).toContain("B text");
    expect(r.container.textContent).not.toContain("A follow-up");
    expect(window.location.search).toBe("?conversation=c2");
    // A body-less watch reads the turn's events while its conversation is not shown.
    await eventually(() => expect(calls.filter((call) => call.path === "/turns/t9/events")).toHaveLength(1));
    expect(calls.some((call) => call.path.endsWith("/cancel"))).toBe(false);

    await go(r, "c1");
    await eventually(() => expect(calls.filter((call) => call.path === "/turns/t9/events")).toHaveLength(2));
  });

  it.each([
    ["is read late", () => page([entry("a9", null, "user", "A late branch")])],
    ["fails late", () => json({ status: 400, code: "ERR_LATE", detail: "Too late." }, 400)],
  ])("leaves the view alone when the branch an ended turn re-reads %s after a switch", async (_name, late) => {
    const held = deferred();
    const events = tail();
    let ending = false;
    const world: World = {
      summaries: { c1: conversation("c1", "One", true, "t2"), c2: conversation("c2", "Two") },
      entries: { c1: [entry("a1", null, "user", "A question")], c2: [entry("b1", null, "user", "B text")] },
      first: (call) => {
        if (call.path === "/turns/t2/events") return events.response();
        if (ending && call.path === "/conversations/c1/entries") return held.promise;
        return undefined;
      },
    };
    const { r, calls } = await show(chat({ operations: [] }), served(world));
    await go(r, "c1");
    await eventually(() => expect(calls.some((call) => call.path === "/turns/t2/events")).toBe(true));
    ending = true;
    await act(async () => (events.push("1", "turn-end", { reason: "stop" }), events.close()));
    await eventually(() => expect(calls.filter((call) => call.path === "/conversations/c1/entries")).toHaveLength(2));
    await go(r, "c2");
    await eventually(() => expect(r.container.textContent).toContain("B text"));

    await act(async () => held.resolve(late()));
    await r.settle();
    expect(r.container.textContent).toContain("B text");
    expect(r.container.textContent).not.toContain("A late branch");
    expect(r.container.textContent).not.toContain("ERR_LATE");
    expect(r.parts("chat-retry")).toHaveLength(0);
  });

  it("does not prepend an earlier page of the conversation left to the one shown", async () => {
    const older = deferred();
    const world: World = {
      summaries: { c1: conversation("c1", "One"), c2: conversation("c2", "Two") },
      entries: { c2: [entry("b1", null, "user", "B text")] },
      first: (call) => {
        if (call.path !== "/conversations/c1/entries") return undefined;
        return call.search.includes("cursor=") ? older.promise : json({ rows: [entry("a2", "a1", "assistant", "A answer")], total: 2, next: "older" });
      },
    };
    laidOut();
    const { r, calls } = await show(chat({ operations: [] }), served(world));
    await go(r, "c1");
    // One message leaves the viewport unfilled, so the earlier page is read at once.
    await eventually(() => expect(calls.some((call) => call.search.includes("cursor="))).toBe(true));
    await go(r, "c2");
    await eventually(() => expect(r.container.textContent).toContain("B text"));

    await act(async () => older.resolve(json({ rows: [entry("a1", null, "user", "A first")], total: 2, next: null })));
    await r.settle();
    expect(r.container.textContent).toContain("B text");
    expect(r.container.textContent).not.toContain("A first");
    expect(r.parts("loading")).toHaveLength(0);
  });

  it("draws no frame of a stream that was closed by a switch, even one already on its way", async () => {
    const one = tail();
    const two = tail();
    const world: World = {
      summaries: { c1: conversation("c1", "One", true, "t1"), c2: conversation("c2", "Two", true, "t2") },
      entries: {},
      first: (call) => (call.path === "/turns/t1/events" ? one.response() : call.path === "/turns/t2/events" ? two.response() : undefined),
    };
    const { r, calls } = await show(chat({ operations: [] }), served(world));
    await go(r, "c1");
    await eventually(() => expect(calls.some((call) => call.path === "/turns/t1/events")).toBe(true));
    await act(async () => one.push("1", "text-delta", { text: "A live" }));
    await eventually(() => expect(r.container.textContent).toContain("A live"));
    await go(r, "c2");
    await eventually(() => expect(calls.some((call) => call.path === "/turns/t2/events")).toBe(true));
    await act(async () => two.push("1", "text-delta", { text: "B live" }));
    await eventually(() => expect(r.container.textContent).toContain("B live"));

    await act(async () => one.push("2", "text-delta", { text: " LEAKED" }));
    await quiet();
    expect(r.container.textContent).not.toContain("LEAKED");
    expect(r.container.textContent).not.toContain("A live");
    await act(async () => two.push("2", "text-delta", { text: " more" }));
    await eventually(() => expect(r.container.textContent).toContain("B live more"));
  });

  it("keeps the text and the attachments of a draft with its conversation across switches, an upload landing where it began", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const world: World = {
      summaries: { c1: conversation("c1", "One"), c2: conversation("c2", "Two") },
      entries: {},
      first: (call) => {
        if (call.method === "POST" && call.path === "/turns") return json({ conversation: "c1", turn: "t1" });
        if (call.path === "/turns/t1/events") return stream(["1", "turn-end", { reason: "stop" }]);
        return undefined;
      },
    };
    const { r, calls } = await show(chat({ attachments: ATTACHMENTS, operations: [] }), served(world));
    await go(r, "c1");
    await r.enter(textarea(r), "draft A");
    await drop(r, [file("a.png", "image/png", 10)]);
    expect(r.parts("chat-attachment-item")).toHaveLength(1);

    await go(r, "c2");
    expect(textarea(r).value).toBe("");
    expect(r.parts("chat-attachment-item")).toHaveLength(0);
    await r.enter(textarea(r), "draft B");
    await act(async () => FakeUpload.all[0].answer(200, { id: "att_1", mediaType: "image/png", size: 10 }));
    await r.settle();
    expect(r.parts("chat-attachment-item")).toHaveLength(0);

    await go(r, "c1");
    expect(textarea(r).value).toBe("draft A");
    expect(r.parts("chat-attachment-item").map((each) => each.getAttribute("data-status"))).toEqual(["done"]);
    await go(r, "c2");
    expect(textarea(r).value).toBe("draft B");

    await go(r, "c1");
    await r.commit(textarea(r), "enter");
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ conversation: "c1", message: "draft A", attachments: ["att_1"] });
  });
});

const empty = { type: "object", properties: {} };

describe("the chat follows the page", () => {
  it("writes a conversation it creates into the address by replacing the entry, and does not open it again", async () => {
    const { r, calls } = await show(chat({ operations: [] }), (call) => {
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
      if (call.path === "/conversations/c1") return json({ id: "c1", title: null, archived: false, updatedAt: "2026-11-01T10:00:00Z", turn: "t1", running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi")]);
      return undefined;
    });
    const entries = window.history.length;
    await say(r, "Hi");
    await eventually(() => expect(window.location.search).toBe("?conversation=c1"));
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(1));
    expect(window.history.length).toBe(entries);
    // Its record is read for the header when the turn starts and when it ends; its branch once, after the turn.
    await eventually(() => expect(calls.filter((call) => call.path === "/conversations/c1")).toHaveLength(2));
    expect(calls.filter((call) => call.path === "/conversations/c1/entries")).toHaveLength(1);
  });

  it("switches conversation when the parameter changes by a link, back and forward", async () => {
    const world: World = {
      summaries: { c1: conversation("c1", "One"), c2: conversation("c2", "Two") },
      entries: { c1: [entry("a1", null, "user", "A text")], c2: [entry("b1", null, "user", "B text")] },
    };
    const { r } = await show(chat({ operations: [] }), served(world), { path: "/?conversation=c1" });
    await eventually(() => expect(r.container.textContent).toContain("A text"));
    await go(r, "c2");
    await eventually(() => expect(r.container.textContent).toContain("B text"));
    await r.traverse(-1);
    await eventually(() => expect(r.container.textContent).toContain("A text"));
    expect(r.container.textContent).not.toContain("B text");
    await go(r, undefined);
    await eventually(() => expect(r.parts("chat-message")).toEqual([]));
    expect(window.location.search).toBe("");
  });

  it("draws a conversation that is not found in place, keeps the address and takes no message", async () => {
    const { r } = await show(chat({ operations: [] }), (call) =>
      call.path === "/conversations/cnv_missing" ? json({ status: 404, code: "ERR_CONVERSATION_NOT_FOUND", detail: "No conversation has the id cnv_missing." }, 404) : undefined,
    { path: "/?conversation=cnv_missing" });
    await eventually(() => expect(r.parts("error-code").map((each) => each.textContent)).toEqual(["ERR_CONVERSATION_NOT_FOUND"]));
    expect(r.part("error-message").textContent).toBe("No conversation has the id cnv_missing.");
    expect(window.location.search).toBe("?conversation=cnv_missing");
    await r.enter(textarea(r), "Hello");
    expect((r.part("chat-send") as HTMLButtonElement).disabled).toBe(true);
  });

  it("reads the shown conversation again when it is written, and draws it not found once it is deleted", async () => {
    let title = "One";
    let deleted = false;
    const bare = (label: string, method: string) => buttonOf(mutationCall("/api/chat/conversations/c1", label, empty, { method }));
    const { r, calls } = await show(
      [bare("Rename", "PATCH"), bare("Delete", "DELETE"), chat({ operations: [] })],
      (call) => {
        if (call.method === "PATCH") return ((title = "Two"), new Response(null, { status: 204 }));
        if (call.method === "DELETE") return ((deleted = true), new Response(null, { status: 204 }));
        if (call.path === "/conversations/c1") {
          return deleted ? json({ status: 404, code: "ERR_CONVERSATION_NOT_FOUND", detail: "Gone." }, 404) : json({ id: "c1", title, archived: false, turn: "t0", running: false });
        }
        if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi")]);
        return undefined;
      },
      { path: "/?conversation=c1" },
    );
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(1));
    const reads = () => calls.filter((call) => call.method === "GET" && call.path === "/conversations/c1").length;
    expect(reads()).toBe(1);
    await r.click(r.parts("button")[0]);
    await eventually(() => expect(reads()).toBe(2));
    await r.click(r.parts("button")[1]);
    await eventually(() => expect(r.parts("error-code").map((each) => each.textContent)).toContain("ERR_CONVERSATION_NOT_FOUND"));
    expect(window.location.search).toBe("?conversation=c1");
  });

  it("keeps the shown transcript drawn while it reads the conversation again after a write", async () => {
    const held = deferred();
    let reads = 0;
    const rename = buttonOf(mutationCall("/api/chat/conversations/c1", "Rename", empty, { method: "PATCH" }));
    const { r } = await show(
      [rename, chat({ operations: [] })],
      (call) => {
        if (call.method === "PATCH") return new Response(null, { status: 204 });
        if (call.path === "/conversations/c1") return ++reads === 1 ? json(conversation("c1", "One")) : held.promise;
        if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi")]);
        return undefined;
      },
      { path: "/?conversation=c1" },
    );
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(1));
    await r.click(r.parts("button")[0]);
    await eventually(() => expect(reads).toBe(2));
    expect(r.parts("chat-message")).toHaveLength(1);
    await act(async () => held.resolve(json(conversation("c1", "Two"))));
    await r.settle();
    expect(r.parts("chat-message")).toHaveLength(1);
  });

  it("reads nothing out of sight, and the shown conversation again as its tab is shown", async () => {
    const entries = [entry("e1", null, "user", "Hi")];
    let turn = "t0";
    const rename = buttonOf(mutationCall("/api/chat/conversations/c1", "Rename", empty, { method: "PATCH" }));
    const tabs = { type: "tabs", fill: false, tabs: [{ key: "a", text: "Chat", children: [chat({ operations: [] })] }, { key: "b", text: "Beside", children: [rename] }] };
    const { r, calls } = await show(
      tabs,
      (call) => {
        if (call.method === "PATCH") return new Response(null, { status: 204 });
        if (call.path === "/conversations/c1") return json(conversation("c1", "One", false, turn));
        if (call.path === "/conversations/c1/entries") return page(entries);
        return undefined;
      },
      { path: "/?conversation=c1" },
    );
    const choose = (tab: string) => r.click(r.parts("tab").find((each) => each.textContent === tab) as HTMLElement);
    const reads = () => calls.filter((call) => call.method === "GET").length;
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(1));
    await choose("Beside");
    const before = reads();
    // Another device sends a message; a write in this page announces the conversation.
    entries.push(entry("e2", "e1", "user", "From elsewhere", { turn: (turn = "t1") }));
    await r.click(r.part("button"));
    expect([calls.at(-1)?.method, reads()]).toEqual(["PATCH", before]);
    await choose("Chat");
    await eventually(() => expect(r.parts("chat-message").at(-1)?.textContent).toContain("From elsewhere"));
  });

  it("in a grid cell far from the viewport, reads a written conversation once as the cell comes near", async () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersections;
    onTestFinished(() => {
      delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
      FakeIntersections.all = [];
    });
    const probe = component("HostProbe", { basePath: { value: "/api/chat/conversations/c1" } });
    const { r, calls } = await show(
      [probe, { type: "grid", cells: [{ columns: 12, compactColumns: 12, content: chat({ operations: [] }) }] }],
      (call) => {
        if (call.path === "/conversations/c1") return json(conversation("c1", "One"));
        if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi")]);
        return undefined;
      },
      { path: "/?conversation=c1", loadModule: loadFixtureComponents },
    );
    const near = (near: boolean) => FakeIntersections.show(r.part("grid-cell"), near, r);
    let seen = 0;
    const made = () => {
      const since = calls.slice(seen).map((call) => call.path);
      seen = calls.length;
      return since.sort();
    };
    await near(true);
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(1));
    made();
    await near(false);
    await near(true);
    expect(made()).toEqual([]);
    await near(false);
    await r.click(r.fixture("notify"));
    expect(made()).toEqual([]);
    await near(true);
    await eventually(() => expect(made()).toEqual(["/conversations/c1", "/conversations/c1/entries"]));
  });

  /** A chat whose first read of its conversation is answered once `open` is called, with the title of when it was asked. */
  async function slowOpen(node: unknown, options: Record<string, unknown> = {}) {
    const held = deferred();
    const server = { title: "Old" };
    const titled = () => json(conversation("c1", server.title));
    const header = [{ type: "bar", start: [{ type: "value", value: boundTo("conversation", "title"), present: { type: ["string", "null"] }, labels: [], style: "heading", fill: false }], center: [], end: [], fill: false }];
    const rename = buttonOf(mutationCall("/api/chat/conversations/c1", "Rename", empty, { method: "PATCH" }));
    let reads = 0;
    let first: Response;
    const shown = await show(
      node === "grid" ? [rename, { type: "grid", cells: [{ columns: 12, compactColumns: 12, content: chat({ operations: [] }, { header }) }] }] : { type: "tabs", fill: false, tabs: [{ key: "a", text: "Chat", children: [chat({ operations: [] }, { header })] }, { key: "b", text: "Beside", children: [rename] }] },
      (call) => {
        if (call.method === "PATCH") return ((server.title = "New"), new Response(null, { status: 204 }));
        if (call.path === "/conversations/c1") return ++reads === 1 ? ((first = titled()), held.promise) : titled();
        if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi")]);
        return undefined;
      },
      { path: "/?conversation=c1", ...options },
    );
    const open = async () => {
      await act(async () => held.resolve(first));
      await shown.r.settle();
    };
    return { ...shown, server, open, rename: () => shown.r.click(shown.r.parts("button")[0]!), title: () => shown.r.part("bar-start").textContent };
  }

  const inCell = () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersections;
    onTestFinished(() => {
      delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
      FakeIntersections.all = [];
    });
  };

  it("in a grid cell, reads what was written while it was far once the read under way as it comes near ends", async () => {
    inCell();
    const { r, open, rename, title } = await slowOpen("grid");
    const near = (near: boolean) => FakeIntersections.show(r.part("grid-cell"), near, r);
    await near(true);
    await near(false);
    await rename();
    await near(true);
    await open();
    await eventually(() => expect(title()).toBe("New"));
  });

  it("reads a conversation written while it is being read once that read ends, so the older answer does not stand", async () => {
    const { open, rename, title, r } = await slowOpen("grid");
    await rename();
    await r.settle();
    await open();
    await eventually(() => expect(title()).toBe("New"));
  });

  it("reads again a conversation hidden and shown while it was being read, once that read ends", async () => {
    const { r, server, open, title } = await slowOpen("tabs");
    const choose = (tab: string) => r.click(r.parts("tab").find((each) => each.textContent === tab) as HTMLElement);
    await choose("Beside");
    // Another device renames it: nothing here announces that.
    server.title = "New";
    await choose("Chat");
    await open();
    await eventually(() => expect(title()).toBe("New"));
  });

  it("in a grid cell, reads nothing more as it comes near once a turn that ended while it was far has read the conversation", async () => {
    inCell();
    const events = tail();
    const held = deferred();
    let running = true;
    const rename = buttonOf(mutationCall("/api/chat/conversations/c1", "Rename", empty, { method: "PATCH" }));
    const { r, calls } = await show(
      [rename, { type: "grid", cells: [{ columns: 12, compactColumns: 12, content: chat({ operations: [] }) }] }],
      (call) => {
        if (call.method === "PATCH") return new Response(null, { status: 204 });
        if (call.path === "/conversations/c1") return running ? held.promise : json(conversation("c1", "One", false, "t1"));
        if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi")]);
        if (call.path === "/turns/t1/events") return events.response();
        return undefined;
      },
      { path: "/?conversation=c1" },
    );
    const near = (near: boolean) => FakeIntersections.show(r.part("grid-cell"), near, r);
    await near(true);
    await near(false);
    await r.click(r.parts("button")[0]!);
    await act(async () => held.resolve(json(conversation("c1", "One", true, "t1"))));
    await r.settle();
    running = false;
    await act(async () => (events.push("1", "turn-end", { reason: "stop" }), events.close()));
    await r.settle();
    const made = calls.length;
    await near(true);
    expect(calls.slice(made).map((call) => call.path)).toEqual([]);
  });

  it("announces the end of a turn whose conversation was switched away from", async () => {
    const events = tail();
    const world: World = {
      summaries: { c1: conversation("c1", "One"), c2: conversation("c2", "Two") },
      entries: { c1: [entry("a1", null, "user", "A text")], c2: [entry("b1", null, "user", "B text")] },
      first: (call) => {
        if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
        if (call.path === "/turns/t1/events") return events.response();
        if (call.path === "/conversations") return json({ authorized: true });
        return undefined;
      },
    };
    const { r, calls } = await show([queryNode({}, { id: "conversations", url: address("/api/chat/conversations") }), chat({ operations: [] }, { invalidates: [address("/api/chat/conversations")] })], served(world), {
      path: "/?conversation=c1",
    });
    const reads = () => calls.filter((call) => call.method === "GET" && call.path === "/conversations").length;
    await eventually(() => expect(r.container.textContent).toContain("A text"));
    await say(r, "Go");
    await eventually(() => expect(reads()).toBe(2));
    await go(r, "c2");
    await eventually(() => expect(r.container.textContent).toContain("B text"));
    await act(async () => (events.push("1", "turn-end", { reason: "stop" }), events.close()));
    await eventually(() => expect(reads()).toBe(3));
  });

  it("notifies its invalidates, over the conversation's id, when a send is admitted and when its turn ends", async () => {
    const events = tail();
    const readers = [queryNode({}, { id: "conversations", url: address("/api/chat/conversations") }), queryNode({}, { id: "conversation", url: address("/api/chat/conversations/c1") })];
    const invalidates = [address("/api/chat/conversations"), address("/api/chat/conversations/{id}", { id: boundTo("conversation", "id") })];
    const { r, calls } = await show(
      [...readers, chat({ operations: [] }, { invalidates })],
      (call) => {
        if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
        if (call.path === "/turns/t1/events") return events.response();
        if (call.path === "/conversations" || call.path === "/conversations/c1") return json({ authorized: true });
        if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Hi")]);
        return undefined;
      },
    );
    const reads = (path: string) => calls.filter((call) => call.method === "GET" && call.path === path).length;
    expect([reads("/conversations"), reads("/conversations/c1")]).toEqual([1, 1]);
    await say(r, "Hi");
    // The record is read by its reader and, for the header, by the chat itself, when the turn starts and when it ends.
    await eventually(() => expect([reads("/conversations"), reads("/conversations/c1")]).toEqual([2, 3]));
    await act(async () => (events.push("1", "turn-end", { reason: "stop" }), events.close()));
    await eventually(() => expect([reads("/conversations"), reads("/conversations/c1")]).toEqual([3, 5]));
  });
});

describe("a long transcript", () => {
  const one = (entries: unknown[], first?: World["first"]): World => ({ summaries: { c1: conversation("c1", "One") }, entries: { c1: entries }, first });

  it("draws only the messages near its viewport, each with its place in the conversation", async () => {
    laidOut();
    const { r } = await show(chat({ operations: [] }), served(one(conversationOf(200))));
    await go(r, "c1");
    await eventually(() => expect(r.container.textContent).toContain("Message 199."));
    const drawn = r.parts("chat-message");
    expect(drawn.length).toBeLessThan(20);
    expect(r.container.textContent).not.toContain("Message 0.");
    expect(drawn.map((each) => [each.getAttribute("aria-posinset"), each.getAttribute("aria-setsize")])).toEqual(
      drawn.map((_, at) => [String(200 - drawn.length + 1 + at), "200"]),
    );
  });

  it("opens at its end and stays there as a message drawn grows", async () => {
    const heights = new Map<string, number>();
    const layout = laidOut((message) => heights.get(bodyText(message)) ?? 100);
    const { r } = await show(chat({ operations: [] }), served(one(conversationOf(10))));
    await go(r, "c1");
    await eventually(() => expect(layout.transcript().scrollTop).toBe(600));
    heights.set("Message 9.", 300);
    await layout.resize();
    await eventually(() => expect(layout.transcript().scrollTop).toBe(800));
    expect(layout.atEnd()).toBe(true);
  });

  it("reads the earlier page as the viewer nears the top, the message in view staying where it was", async () => {
    const layout = laidOut();
    const older = deferred();
    const pages = (call: Call) => {
      if (call.path !== "/conversations/c1/entries") return undefined;
      return call.search.includes("cursor=") ? older.promise : json({ rows: conversationOf(30, 20).reverse(), total: 50, next: "older" });
    };
    const { r, calls } = await show(chat({ operations: [] }), served(one([], pages)));
    const earlier = () => calls.filter((call) => call.search.includes("cursor="));
    await go(r, "c1");
    await eventually(() => expect(layout.atEnd()).toBe(true));
    await quiet();
    expect(earlier()).toHaveLength(0);

    await layout.scrollTo(150);
    await eventually(() => expect(earlier()).toHaveLength(1));
    await eventually(() => expect(r.parts("loading")).toHaveLength(1));
    await quiet();
    const offset = layout.topOf(messageWith(r, "Message 21."));

    await act(async () => older.resolve(json({ rows: conversationOf(20).reverse(), total: 50, next: null })));
    await eventually(() => expect(r.parts("loading")).toHaveLength(0));
    await quiet();
    const kept = messageWith(r, "Message 21.");
    expect(layout.topOf(kept)).toBe(offset);
    expect([kept.getAttribute("aria-posinset"), kept.getAttribute("aria-setsize")]).toEqual(["22", "50"]);
    expect(earlier()).toHaveLength(1);
  });

  it("keeps a message being edited drawn, with what was typed, while it is scrolled out of view", async () => {
    const layout = laidOut();
    const { r } = await show(chat({ operations: ["branch"] }), served(one(conversationOf(40))));
    await go(r, "c1");
    await eventually(() => expect(r.container.textContent).toContain("Message 39."));
    const edits = r.parts("chat-edit");
    await r.click(edits[edits.length - 1]);
    const box = () => r.part("chat-edit-form").querySelector("textarea") as HTMLTextAreaElement;
    await r.enter(box(), "Rewritten");

    await layout.scrollTo(0);
    await eventually(() => expect(r.container.textContent).toContain("Message 0."));
    expect(r.container.textContent).not.toContain("Message 30.");
    expect(r.parts("chat-edit-form")).toHaveLength(1);
    expect(box().value).toBe("Rewritten");
  });

  it("opens a tool call's panel again when its message is drawn again", async () => {
    const layout = laidOut();
    const entries = conversationOf(40);
    entries[39] = entry("m39", "m38", "assistant", "Message 39.", { toolCalls: [{ id: "call_1", name: "search", arguments: { q: "plan" } }], toolResults: [{ id: "call_1", result: { hits: 2 } }] });
    const { r } = await show(chat({ operations: [] }), served(one(entries)));
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-tool-toggle")).toHaveLength(1));
    await r.click(r.part("chat-tool-toggle"));
    expect(r.parts("chat-tool-detail")).toHaveLength(1);

    await layout.scrollTo(0);
    await eventually(() => expect(r.parts("chat-tool")).toHaveLength(0));
    // Messages measured on the way down are shorter than estimated, so the end is reached in more than one move.
    for (let moves = 0; moves < 10 && !messageWith(r, "Message 39."); moves++) {
      await layout.scrollTo(layout.transcript().scrollHeight);
      await quiet(50);
    }
    expect(r.parts("chat-tool-detail")).toHaveLength(1);
  });
});

describe("background tasks", () => {
  const READ_EVERY = 2000;
  let visibility = "visible";
  afterEach(() => {
    vi.useRealTimers();
    visibility = "visible";
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  /** The page's read timer under the test's control, and a tab it can hide. */
  function controlled() {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  }
  const passes = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  const show_ = (state: "visible" | "hidden") =>
    act(async () => {
      visibility = state;
      document.dispatchEvent(new Event("visibilitychange"));
    });

  const task = (state: string, extra: Record<string, unknown> = {}) => ({
    id: "tsk_1",
    toolCallId: "call_1",
    name: "research_topic",
    state,
    startedAt: "2026-12-26T10:03:58Z",
    endedAt: state === "running" ? null : "2026-12-26T10:08:40Z",
    ...extra,
  });
  const started = (of: Record<string, unknown>) =>
    entry("e2", "e1", "assistant", "", {
      parts: [],
      toolCalls: [{ id: "call_1", name: "research_topic", arguments: { run_in_background: true }, task: of }],
      toolResults: [{ id: "call_1", result: { task_id: "tsk_1", state: "running" } }],
    });
  const notification = (id: string, parent: string, state: string, turn = "t1") =>
    entry(id, parent, "assistant", "", { turn, parts: [{ type: "task-notification", taskId: `tsk_${state}`, toolCallId: "call_1", name: "research_topic", state }] });
  const asked = entry("e1", null, "user", "Research it");
  const summary = (extra: Record<string, unknown> = {}) => ({ ...conversation("c1", "One"), ...extra });

  /** An endpoint whose conversation a test changes as it goes. */
  function endpoint(first: { summary: Record<string, unknown>; entries: unknown[] }, more: (call: Call) => Response | Promise<Response> | undefined = () => undefined) {
    const world = { ...first };
    const answer = (call: Call) => {
      const given = more(call);
      if (given) return given;
      if (call.method === "GET" && call.path === "/conversations/c1") return json(world.summary);
      if (call.path === "/conversations/c1/entries") return page(world.entries);
      return undefined;
    };
    return { world, answer };
  }

  const summaries = (calls: Call[]) => calls.filter((call) => call.method === "GET" && call.path === "/conversations/c1").length;
  const statuses = (r: Rendered, part: string) => r.parts(part).map((each) => each.getAttribute("data-status"));
  const lines = (r: Rendered) => r.parts("chat-task-notification").map((each) => each.textContent);
  const cardText = (r: Rendered) => r.part("chat-tool-status").textContent;

  it("draws a call's task on its card with its result once ended, and lists only the tasks still at work", async () => {
    const done = { ...task("completed", { id: "tsk_2", toolCallId: "call_2", result: "Three sources." }), name: "run_suite" };
    const both = started(task("running")) as unknown as { toolCalls: unknown[] };
    both.toolCalls.push({ id: "call_2", name: "run_suite", arguments: {}, task: done });
    const listed = { ...done, result: undefined };
    let asks = 0;
    const { answer, world } = endpoint(
      { summary: summary({ tasks: [task("running"), listed, task("running", { id: "tsk_3", toolCallId: "call_9", name: "elsewhere" })] }), entries: [asked, both] },
      (call) => (call.method === "POST" && call.path === "/conversations/c1/tasks/tsk_1/cancel" ? ((asks += 1), json({ outcome: "requested" })) : undefined),
    );
    controlled();
    const { r } = await show(chat({ operations: [] }), answer);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-task")).toHaveLength(2));
    expect(statuses(r, "chat-tool")).toEqual(["running", "done"]);
    expect(r.parts("chat-tool-status").map((each) => each.textContent)).toEqual(["Running in the background", "Completed"]);
    expect(r.parts("chat-task").map((each) => each.firstElementChild?.textContent)).toEqual(["research_topic", "elsewhere"]);
    expect(statuses(r, "chat-task-status")).toEqual(["running", "running"]);
    const [first, second] = r.parts("chat-tool-toggle");
    await r.click(first);
    await r.click(second);
    const labels = () => r.parts("chat-tool").map((card) => [...card.querySelectorAll('[data-telo-part="chat-tool-label"]')].map((label) => label.textContent));
    // The answer of the start is not the task's result.
    expect(labels()).toEqual([["Arguments", "run_in_background"], ["Arguments", "Result"]]);
    expect(r.parts("chat-tool")[1].textContent).toContain("Three sources.");

    world.summary = summary({ tasks: [] });
    world.entries = [asked, started(task("cancelled", { result: "Stopped." }))];
    await r.click(r.parts("chat-task-stop")[0]);
    await eventually(() => expect(r.parts("chat-tasks")).toEqual([]));
    expect(asks).toBe(1);
    expect(statuses(r, "chat-tool")).toEqual(["done"]);
    expect(cardText(r)).toBe("Cancelled");
  });

  const STATES = ["completed", "failed", "cancelled"];
  const told = [asked, notification("n1", "e1", "completed"), notification("n2", "n1", "failed"), notification("n3", "n2", "cancelled")];

  it("draws each notification as a line of its own, never a message, and exports it between the replies", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void (copied = text) }, configurable: true });
    const header = [{ type: "bar", start: [], center: [], end: [command("copyTranscript", "Copy")], fill: false }];
    const reply = entry("e2", "n3", "assistant", "Here it is.", { turn: "t1" });
    const { answer } = endpoint({ summary: summary(), entries: [...told, reply] });
    const { r } = await show(chat({ operations: ["branch"] }, { header }), answer);
    await go(r, "c1");
    await eventually(() => expect(lines(r)).toEqual(["research_topic finished", "research_topic failed", "research_topic was cancelled"]));
    expect(r.parts("chat-message").map((each) => each.getAttribute("data-role"))).toEqual(["user", "assistant"]);
    expect(r.parts("chat-message").map((each) => each.getAttribute("aria-posinset"))).toEqual(["1", "2"]);
    expect(r.parts("chat-regenerate")).toHaveLength(0);
    await r.click(r.part("command"));
    expect(copied).toBe(
      "## You\n\nResearch it\n\n_research_topic finished_\n\n_research_topic failed_\n\n_research_topic was cancelled_\n\n## Assistant\n\nHere it is.\n",
    );
  });

  it("words each state's line in the page's language", async () => {
    const german = parse(readFileSync(join(process.cwd(), "../../ui/translations/de.yaml"), "utf8")).messages as Record<string, string>;
    const messages = Object.fromEntries(STATES.map((state) => `chatTaskNotification${state[0].toUpperCase()}${state.slice(1)}`).map((key) => [key, wireText(german[key], "de")]));
    const { answer } = endpoint({ summary: summary(), entries: told });
    const { r } = await show(chat({ operations: [] }), answer, { lang: "de", messages });
    await go(r, "c1");
    await eventually(() =>
      expect(lines(r)).toEqual(["research_topic ist fertig", "research_topic ist fehlgeschlagen", "research_topic wurde abgebrochen"]),
    );
  });

  it("shows a task from the turn's events, and its line where the model is told", async () => {
    const events = tail();
    const { answer } = endpoint({ summary: summary(), entries: [] }, (call) => {
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      return call.path === "/turns/t1/events" ? events.response() : undefined;
    });
    const { r } = await show(chat({ operations: [] }), answer);
    await say(r, "Research it");
    await eventually(() => expect(r.parts("chat-pending")).toHaveLength(1));
    await act(async () => {
      events.push("1", "tool-call", { id: "call_1", name: "research_topic", arguments: {} });
      events.push("2", "task", { task: task("running") });
      events.push("3", "tool-result", { id: "call_1", result: { task_id: "tsk_1", state: "running" } });
      // A type of event and of part this renderer does not know change nothing.
      events.push("4", "telemetry", { anything: true });
      events.push("5", "content", { part: { type: "hologram" } });
      events.push("6", "text-delta", { text: "Started." });
    });
    await eventually(() => expect(r.parts("chat-task")).toHaveLength(1));
    expect(cardText(r)).toBe("Running in the background");
    expect(r.parts("chat-message").at(-1)?.textContent).toContain("Started.");
    await act(async () => {
      events.push("7", "task", { task: task("failed") });
      events.push("8", "text-delta", { text: "It failed." });
    });
    await eventually(() => expect(lines(r)).toEqual(["research_topic failed"]));
    expect(r.parts("chat-tasks")).toEqual([]);
    expect(cardText(r)).toBe("Failed");
    const replies = r.parts("chat-message").filter((each) => each.getAttribute("data-role") === "assistant");
    expect(replies.map((each) => bodyText(each).includes("It failed."))).toEqual([false, true]);
  });

  it("reads a conversation listing tasks every 2 s, not while hidden, and follows a turn it finds running, keeping the draft", async () => {
    const events = tail();
    const { world, answer } = endpoint({ summary: summary({ tasks: [task("running")] }), entries: [asked, started(task("running"))] }, (call) =>
      call.path === "/turns/t1/events" ? events.response() : undefined,
    );
    controlled();
    const { r, calls } = await show(chat({ operations: [] }), answer);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-task")).toHaveLength(1));
    await r.enter(textarea(r), "half written");
    const read = summaries(calls);
    const branches = () => calls.filter((call) => call.path.endsWith("/entries")).length;
    const pages = branches();
    await passes(READ_EVERY);
    await eventually(() => expect(summaries(calls)).toBe(read + 1));
    // Nothing changed, so the branch is not read again.
    expect(branches()).toBe(pages);

    await show_("hidden");
    await passes(10 * READ_EVERY);
    expect(summaries(calls)).toBe(read + 1);
    await show_("visible");
    await eventually(() => expect(summaries(calls)).toBe(read + 2));

    const ended = task("completed", { result: "Found it." });
    world.summary = summary({ turn: "t1", running: true, tasks: [] });
    world.entries = [asked, started(ended), notification("n1", "e2", "completed")];
    await passes(READ_EVERY);
    await eventually(() => expect(calls.some((call) => call.path === "/turns/t1/events")).toBe(true));
    await act(async () => {
      events.push("1", "task", { task: task("completed") });
      events.push("2", "text-delta", { text: "Here is what I found." });
    });
    await eventually(() => expect(r.parts("chat-message").at(-1)?.textContent).toContain("Here is what I found."));
    expect(lines(r)).toEqual(["research_topic finished"]);
    expect(cardText(r)).toBe("Completed");
    expect(textarea(r).value).toBe("half written");

    world.summary = summary({ turn: "t1", tasks: [] });
    world.entries = [...world.entries, entry("e3", "n1", "assistant", "Here is what I found.", { turn: "t1" })];
    await act(async () => {
      events.push("3", "turn-end", { reason: "stop" });
      events.close();
    });
    await eventually(() => expect(r.parts("chat-stop")).toEqual([]));
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(3));
    const settled = summaries(calls);
    await passes(10 * READ_EVERY);
    expect(summaries(calls)).toBe(settled);
  });

  it("reads the branch again when a turn it never saw running has ended, and never reads a conversation without tasks", async () => {
    const { world, answer } = endpoint({ summary: summary({ tasks: [task("running")] }), entries: [asked, started(task("running"))] });
    controlled();
    const { r, calls } = await show(chat({ operations: [] }), answer);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-task")).toHaveLength(1));
    world.summary = summary({ turn: "t1", tasks: [] });
    world.entries = [asked, started(task("completed", { result: "Found it." })), notification("n1", "e2", "completed")];
    await passes(READ_EVERY);
    await eventually(() => expect(lines(r)).toEqual(["research_topic finished"]));
    expect(cardText(r)).toBe("Completed");
    const read = summaries(calls);
    await passes(10 * READ_EVERY);
    expect(summaries(calls)).toBe(read);
  });

  const REFUSED = { status: 409, code: "ERR_CONVERSATION_TURN_RUNNING", detail: "A turn is running." };

  it("holds a message refused because the server had started a turn, and sends it when that turn ends", async () => {
    const events = tail();
    let refuse = true;
    const { world, answer } = endpoint({ summary: summary(), entries: [asked, entry("e2", "e1", "assistant", "Started.")] }, (call) => {
      if (call.method === "POST") return refuse ? ((refuse = false), json(REFUSED, 409)) : json({ conversation: "c1", turn: "t2" });
      if (call.path === "/turns/t1/events") return events.response();
      return call.path === "/turns/t2/events" ? stream(["1", "turn-end", { reason: "stop" }]) : undefined;
    });
    const { r, calls } = await show(chat({ operations: [] }), answer);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(2));
    // The page saw no task: the turn that runs tells of one.
    world.summary = summary({ turn: "t1", running: true, tasks: [] });
    world.entries = [...world.entries, notification("n1", "e2", "completed")];
    await say(r, "And a penny-farthing?");
    await eventually(() => expect(calls.some((call) => call.path === "/turns/t1/events")).toBe(true));
    expect(r.parts("chat-message").at(-1)?.textContent).toContain("And a penny-farthing?");
    expect(r.parts("error")).toEqual([]);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);

    world.summary = summary({ turn: "t1" });
    world.entries = [...world.entries, entry("e3", "n1", "assistant", "Found it.", { turn: "t1" })];
    await act(async () => {
      events.push("1", "turn-end", { reason: "stop" });
      events.close();
    });
    await eventually(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(2));
    expect(calls.filter((call) => call.method === "POST")[1].body).toEqual({ conversation: "c1", parent: "e3", message: "And a penny-farthing?", attachments: [] });
  });

  it("shows the refusal where nothing says the server starts turns", async () => {
    const { world, answer } = endpoint({ summary: summary(), entries: [asked] }, (call) => (call.method === "POST" ? json(REFUSED, 409) : undefined));
    const { r, calls } = await show(chat({ operations: [] }), answer);
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(1));
    world.summary = summary({ turn: "t1", running: true, tasks: [] });
    await say(r, "Me too");
    await eventually(() => expect(r.part("error").textContent).toContain("ERR_CONVERSATION_TURN_RUNNING"));
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });
});

describe("a message the server has not taken", () => {
  const RUNNING = { status: 409, code: "ERR_CONVERSATION_TURN_RUNNING", detail: "A turn is running." };
  const TEXT = "And a penny-farthing?";
  /** How the endpoint refuses a key it has spent. */
  const SPENT = { status: 422, code: "ERR_IDEMPOTENCY_KEY_CONFLICT", detail: "Another request." };
  const told = entry("n1", "a2", "assistant", "", {
    turn: "t1",
    parts: [{ type: "task-notification", taskId: "tsk_1", toolCallId: "call_1", name: "research_topic", state: "completed" }],
  });
  const before = () => [entry("a1", null, "user", "Research it"), entry("a2", "a1", "assistant", "Started.")];

  /**
   * The endpoint of c1 and c2, a send to it answered by `post`. It admits one turn per idempotency key, as the
   * server does: the same key with the same request answers the turn it started, with another it is refused.
   */
  function world(post: (request: { number: number; admit: () => Response }) => Response | Promise<Response>) {
    const events = tail();
    const posts: { key: string; body: any }[] = [];
    const admitted = new Map<string, { body: string; turn: string }>();
    const state: World = {
      summaries: { c1: conversation("c1", "One"), c2: conversation("c2", "Two") },
      entries: { c1: before(), c2: [entry("b1", null, "user", "B text")] },
      first: (call) => {
        if (call.path === "/turns/t1/events") return events.response();
        if (call.path.startsWith("/turns/") && call.method === "GET") return stream(["1", "turn-end", { reason: "stop" }]);
        if (call.method !== "POST") return undefined;
        const key = call.headers.get("idempotency-key") as string;
        posts.push({ key, body: call.body });
        const admit = () => {
          const body = JSON.stringify(call.body);
          const known = admitted.get(key);
          if (known && known.body !== body) return json(SPENT, 422);
          if (known) return json({ conversation: "c1", turn: known.turn });
          const turn = `s${admitted.size + 1}`;
          admitted.set(key, { body, turn });
          state.entries.c1 = [...state.entries.c1, entry(`u_${turn}`, "n1", "user", call.body.message, { turn })];
          return json({ conversation: "c1", turn });
        };
        return post({ number: posts.length, admit });
      },
    };
    /** The server has started t1, which tells of a task. */
    const serverTurn = () => {
      state.summaries.c1 = conversation("c1", "One", true, "t1");
      state.entries.c1 = [...before(), told];
    };
    /** t1 is over, the conversation idle. */
    const turnOver = async () => {
      state.summaries.c1 = conversation("c1", "One", false, "t1");
      await act(async () => {
        events.push("1", "turn-end", { reason: "stop" });
        events.close();
      });
    };
    return { state, posts, admitted, events, serverTurn, turnOver };
  }

  /** A task the summary lists as still running, which the open conversation polls for. */
  const TASK = { id: "tsk_9", toolCallId: "call_9", name: "slow", state: "running", startedAt: "2026-12-26T10:03:58Z", endedAt: null };
  const listing = (summary: ReturnType<typeof conversation>) => Object.assign({}, summary, { tasks: [TASK] });

  const opened = async (w: ReturnType<typeof world>, operations: string[] = []) => {
    const { r, calls } = await show(chat({ operations }), served(w.state));
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-message")).toHaveLength(2));
    return { r, calls };
  };
  const away = async (r: Rendered) => {
    await go(r, "c2");
    await eventually(() => expect(r.container.textContent).toContain("B text"));
  };
  const written = (r: Rendered) => r.parts("chat-message").filter((each) => bodyText(each).includes(TEXT)).length;

  it("is held, and sent when the turn ends, though another conversation was opened before the refusal arrived", async () => {
    const refusal = deferred();
    const w = world(({ number, admit }) => (number === 1 ? refusal.promise : admit()));
    const { r, calls } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await away(r);
    await act(async () => refusal.resolve(json(RUNNING, 409)));
    await eventually(() => expect(calls.some((call) => call.path === "/turns/t1/events")).toBe(true));
    expect(w.posts).toHaveLength(1);
    await w.turnOver();
    await eventually(() => expect(w.posts).toHaveLength(2));
    expect(w.posts[1].body).toEqual({ conversation: "c1", message: TEXT, attachments: [] });
    expect(w.posts[1].key).not.toBe(w.posts[0].key);
    expect(r.container.textContent).toContain("B text");
    expect(r.parts("error")).toEqual([]);
  });

  it("stays held when another conversation is opened while it is being released, and is sent on return", async () => {
    const released = deferred();
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : number === 2 ? released.promise : admit()));
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    await w.turnOver();
    await eventually(() => expect(w.posts).toHaveLength(2));
    // Drawn once while it is on its way: by the live turn, not as a waiting message too.
    expect(written(r)).toBe(1);
    await away(r);
    await act(async () => released.resolve(json(RUNNING, 409)));
    await r.settle();
    await go(r, "c1");
    await eventually(() => expect(w.admitted.size).toBe(1));
    expect(w.posts).toHaveLength(3);
  });

  it("is sent once when the answer to its release is lost after it was admitted", async () => {
    const w = world(({ number, admit }) => {
      if (number === 1) return json(RUNNING, 409);
      const answer = admit();
      return number === 2 ? new Response(null, { status: 502 }) : answer;
    });
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await w.turnOver();
    await eventually(() => expect(r.part("error").textContent).toContain("ERR_UI_REQUEST_FAILED"));
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(r.parts("chat-stop")).toEqual([]));
    await eventually(() => expect(written(r)).toBe(1));
    expect(w.posts.map((post) => post.key)).toEqual([w.posts[0].key, w.posts[1].key, w.posts[1].key]);
    expect(w.admitted.size).toBe(1);
  });

  it("is sent once when the answer is lost to a release made while its conversation is not shown", async () => {
    const w = world(({ number, admit }) => {
      if (number === 1) return json(RUNNING, 409);
      const answer = admit();
      return number === 2 ? new Response(null, { status: 502 }) : answer;
    });
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    await away(r);
    await w.turnOver();
    await eventually(() => expect(w.posts).toHaveLength(2));
    await go(r, "c1");
    await eventually(() => expect(w.posts).toHaveLength(3));
    await r.settle();
    expect(w.posts[2]).toEqual(w.posts[1]);
    expect(w.admitted.size).toBe(1);
    await eventually(() => expect(written(r)).toBe(1));
  });

  it("stays held when an edit is refused while it waits, which goes back to the message box", async () => {
    const w = world(({ number, admit }) => (number === 1 || number === 3 ? json(RUNNING, 409) : number === 2 ? new Response(null, { status: 502 }) : admit()));
    const { r } = await opened(w, ["branch"]);
    // Opened while the message could still be edited.
    await r.click(r.parts("chat-edit")[0]);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    await w.turnOver();
    await eventually(() => expect(r.part("error").textContent).toContain("ERR_UI_REQUEST_FAILED"));
    const form = r.part("chat-edit-form");
    await r.enter(form.querySelector("textarea") as HTMLTextAreaElement, "Research it again");
    await r.click(form.querySelector('[data-telo-part="submit"]') as Element);
    await eventually(() => expect(w.admitted.size).toBe(1));
    await r.settle();
    expect(w.posts).toHaveLength(4);
    expect(w.posts[3]).toEqual(w.posts[1]);
    expect(textarea(r).value).toBe("Research it again");
  });

  it("leaves nothing to edit, regenerate or continue while it is drawn waiting", async () => {
    const released = deferred();
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : (admit(), released.promise)));
    const answered = w.state.first as NonNullable<World["first"]>;
    w.state.first = (call) => (call.path === "/turns/s1/events" ? stream(["1", "turn-end", { reason: "limit" }]) : answered(call));
    const { r } = await opened(w, ["branch"]);
    w.serverTurn();
    await say(r, TEXT);
    await away(r);
    await w.turnOver();
    await eventually(() => expect(w.posts).toHaveLength(2));
    // Admitted, its answer still on the way: the turn it started is followed, and the message still waits.
    w.state.summaries.c1 = conversation("c1", "One", true, "s1");
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-continue")).toHaveLength(1));
    expect((r.part("chat-continue") as HTMLButtonElement).disabled).toBe(true);
    expect(r.parts("chat-edit")).toEqual([]);
    expect(r.parts("chat-regenerate")).toEqual([]);
  });

  it("continues from the branch read on return when its turn ends before that read answers", async () => {
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : admit()));
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    await away(r);
    const summary = deferred();
    const answered = w.state.first as NonNullable<World["first"]>;
    let pending = true;
    w.state.first = (call) => (pending && call.path === "/conversations/c1" ? summary.promise : answered(call));
    await go(r, "c1");
    await w.turnOver();
    await r.settle();
    pending = false;
    await act(async () => summary.resolve(json(w.state.summaries.c1)));
    await eventually(() => expect(w.posts).toHaveLength(2));
    await r.settle();
    expect(w.posts).toHaveLength(2);
    expect(w.posts[1].body).toEqual({ conversation: "c1", parent: "n1", message: TEXT, attachments: [] });
  });

  it("is not sent once the page is left", async () => {
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : admit()));
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    const summary = deferred();
    const answered = w.state.first as NonNullable<World["first"]>;
    let asked = false;
    w.state.first = (call) => (call.path === "/conversations/c1" ? ((asked = true), summary.promise) : answered(call));
    await w.turnOver();
    await eventually(() => expect(asked).toBe(true));
    r.unmount();
    rendered = undefined;
    await act(async () => summary.resolve(json(w.state.summaries.c1)));
    await quiet();
    expect(w.posts).toHaveLength(1);
  });

  it("is sent under a new key, not lost, when the key of an unanswered send was spent", async () => {
    const w = world(({ number, admit }) =>
      number === 1 ? json(RUNNING, 409) : number === 2 ? new Response(null, { status: 502 }) : number === 3 ? json(SPENT, 422) : admit(),
    );
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await w.turnOver();
    await eventually(() => expect(r.part("error").textContent).toContain("ERR_UI_REQUEST_FAILED"));
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(r.part("error").textContent).toContain("ERR_IDEMPOTENCY_KEY_CONFLICT"));
    expect(textarea(r).value).toBe(TEXT);
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(w.admitted.size).toBe(1));
    expect(w.posts.map((post) => post.key)).toEqual([w.posts[0].key, w.posts[1].key, w.posts[1].key, w.posts[3].key]);
    expect(w.posts[3].key).not.toBe(w.posts[2].key);
    await eventually(() => expect(written(r)).toBe(1));
  });

  it("is back in its conversation's message box, the failure with it, when it is refused after a switch", async () => {
    const refusal = deferred();
    const w = world(({ number, admit }) => (number === 1 ? refusal.promise : admit()));
    const { r } = await opened(w);
    await say(r, TEXT);
    await away(r);
    await act(async () => refusal.resolve(new Response(null, { status: 502 })));
    await r.settle();
    expect(textarea(r).value).toBe("");
    expect(r.parts("error")).toEqual([]);
    await go(r, "c1");
    await eventually(() => expect(r.part("error").textContent).toContain("ERR_UI_REQUEST_FAILED"));
    expect(textarea(r).value).toBe(TEXT);
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(w.posts).toHaveLength(2));
    expect(w.posts[1]).toEqual(w.posts[0]);
    expect(textarea(r).value).toBe("");
  });

  it("is not sent when an approval ends the turn drawn live, while another task is listed", async () => {
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : admit()));
    const { r, calls } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    const approval = { id: "call_2", name: "save_note", arguments: {} };
    w.state.summaries.c1 = listing(conversation("c1", "One", false, "t1"));
    w.state.entries.c1 = [...before(), told, entry("e3", "n1", "assistant", "", { turn: "t1", parts: [], toolCalls: [{ ...approval, approval: { id: "apr_1", decision: null } }] })];
    await act(async () => {
      w.events.push("1", "tool-call", approval);
      w.events.push("2", "approval-request", { id: "apr_1", toolCallId: "call_2", name: "save_note", arguments: {} });
      w.events.push("3", "turn-end", { reason: "approval" });
      w.events.close();
    });
    await eventually(() => expect(r.parts("chat-approve")).toHaveLength(1));
    // The open conversation is read again on its poll; the held message is still not sent after that read.
    const reads = calls.filter((each) => each.path === "/conversations/c1").length;
    await eventually(() => expect(calls.filter((each) => each.path === "/conversations/c1").length).toBeGreaterThan(reads));
    await r.settle();
    expect(w.posts).toHaveLength(1);
  });

  it("holds the message while the branch cannot be read as the turn ends, and sends it after Try again reads the branch", async () => {
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : admit()));
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    w.state.summaries.c1 = conversation("c1", "One", false, "t1");
    w.state.entries.c1 = [...before(), told, entry("e3", "n1", "assistant", "Found.", { turn: "t1" })];
    const answered = w.state.first as NonNullable<World["first"]>;
    let failing = true;
    w.state.first = (call) => (failing && call.path.endsWith("/entries") ? new Response(null, { status: 502 }) : answered(call));
    await act(async () => {
      w.events.push("1", "turn-end", { reason: "stop" });
      w.events.close();
    });
    await eventually(() => expect(r.parts("chat-retry")).toHaveLength(1));
    await r.settle();
    expect(w.posts).toHaveLength(1);
    failing = false;
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(w.posts).toHaveLength(2));
    expect(w.posts[1].body.parent).toBe("e3");
    expect(w.posts[1].body.message).toBe(TEXT);
  });

  it("reads the branch again with Try again when the turn's events are gone and the branch cannot be read", async () => {
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : admit()));
    const { r, calls } = await opened(w);
    w.serverTurn();
    const answered = w.state.first as NonNullable<World["first"]>;
    let gone = true;
    let failing = false;
    w.state.first = (call) => {
      // The turn's events are gone; the branch cannot be read while they are.
      if (gone && call.path === "/turns/t1/events") return ((gone = false), (failing = true), json({ status: 404, code: "ERR_CONVERSATION_TURN_NOT_FOUND", detail: "Gone." }, 404));
      if (failing && call.path.endsWith("/entries")) return new Response(null, { status: 502 });
      return answered(call);
    };
    await say(r, TEXT);
    await eventually(() => expect(calls.filter((each) => each.path === "/turns/t1/events").length).toBe(1));
    await r.settle();
    expect(w.posts).toHaveLength(1);
    w.state.summaries.c1 = conversation("c1", "One", false, "t1");
    w.state.entries.c1 = [...before(), told, entry("e3", "n1", "assistant", "Found.", { turn: "t1" })];
    failing = false;
    const reads = calls.filter((each) => each.path === "/turns/t1/events").length;
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(calls.filter((each) => each.path === "/turns/t1/events").length).toBeGreaterThan(reads));
    await act(async () => {
      w.events.push("1", "turn-end", { reason: "stop" });
      w.events.close();
    });
    await eventually(() => expect(w.posts).toHaveLength(2));
    expect(w.posts[1].body.parent).toBe("e3");
  });

  it("polls the open conversation again once a refused read of it has been read again", async () => {
    const w = world(({ admit }) => admit());
    w.state.summaries.c1 = listing(conversation("c1", "One"));
    const { r, calls } = await opened(w);
    const answered = w.state.first as NonNullable<World["first"]>;
    let refuse = true;
    w.state.first = (call) => (refuse && call.path === "/conversations/c1" ? json({ status: 401, code: "ERR_HTTP_UNAUTHENTICATED", detail: "No." }, 401) : answered(call));
    await eventually(() => expect(r.parts("chat-retry")).toHaveLength(1));
    refuse = false;
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(r.parts("chat-retry")).toHaveLength(0));
    const reads = calls.filter((each) => each.path === "/conversations/c1").length;
    await eventually(() => expect(calls.filter((each) => each.path === "/conversations/c1").length).toBeGreaterThan(reads));
  });

  it("retries a refused turn stream with Try again, and sends the held message once the turn it followed has ended", async () => {
    const w = world(({ number, admit }) => (number === 1 ? json(RUNNING, 409) : admit()));
    const { r, calls } = await opened(w);
    w.serverTurn();
    const answered = w.state.first as NonNullable<World["first"]>;
    let refusing = true;
    w.state.first = (call) => (refusing && call.path === "/turns/t1/events" ? json({ status: 403, code: "ERR_FORBIDDEN", detail: "No." }, 403) : answered(call));
    await say(r, TEXT);
    await eventually(() => expect(r.parts("chat-retry")).toHaveLength(1));
    expect(w.posts).toHaveLength(1);
    refusing = false;
    const reads = calls.filter((each) => each.path === "/turns/t1/events").length;
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(calls.filter((each) => each.path === "/turns/t1/events").length).toBeGreaterThan(reads));
    await act(async () => {
      w.events.push("1", "turn-end", { reason: "stop" });
      w.events.close();
    });
    await eventually(() => expect(w.posts).toHaveLength(2));
    expect(w.posts[1].body.message).toBe(TEXT);
  });

  it("is sent again when its release is refused behind another conversation and the refusing turn has ended", async () => {
    const w = world(({ number, admit }) => (number <= 2 ? json(RUNNING, 409) : admit()));
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    await away(r);
    await w.turnOver();
    await eventually(() => expect(w.posts).toHaveLength(3));
    expect(w.posts[2].body.message).toBe(TEXT);
    expect(w.admitted.size).toBe(1);
  });

  it("draws a held message once while its release is on its way, when its conversation is opened again", async () => {
    const answer = deferred();
    const w = world(({ number }) => (number === 1 ? json(RUNNING, 409) : answer.promise));
    const { r } = await opened(w);
    w.serverTurn();
    await say(r, TEXT);
    await eventually(() => expect(written(r)).toBe(1));
    await away(r);
    w.state.summaries.c1 = conversation("c1", "One", false, "s1");
    w.state.entries.c1 = [...before(), told, entry("u", "n1", "user", TEXT, { turn: "s1" }), entry("a", "u", "assistant", "Big wheel.", { turn: "s1" })];
    await act(async () => {
      w.events.push("1", "turn-end", { reason: "stop" });
      w.events.close();
    });
    await eventually(() => expect(w.posts).toHaveLength(2));
    await go(r, "c1");
    await eventually(() => expect(r.container.textContent).toContain("Big wheel."));
    expect(written(r)).toBe(1);
  });
});

/** An embedding page answering each ask for its token with the next of `answers`, the last one from then on. */
function signedIn(...answers: unknown[]) {
  return {
    tokens: {
      postMessage(_message: unknown, _origin: string, transfer: Transferable[]) {
        (transfer[0] as MessagePort).postMessage(answers.length > 1 ? answers.shift() : answers[0]);
      },
    },
  };
}

/** The application document of an application declaring visitors. */
const visitorApplication = () =>
  json({
    specVersion: 2,
    bundle: BUNDLE,
    digest: "app",
    title: wireText("Test App"),
    lang: "en",
    pages: [{ path: "/", title: wireText("Chat"), layouts: [] }],
    pageAddresses: {},
    texts: uiTexts(),
    stylesheets: [],
    controls: { stylesheets: {}, sets: [] },
    compactBelow: "40rem",
    fallbackSurface: { type: "dialog", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } },
    buttonSize: "md",
    visitor: { issue: "/api/visitor", claim: "/api/claim" },
  });

describe("the latest conversation", () => {
  const header = [{ type: "bar", start: [], center: [], end: [command("newConversation", "New conversation")], fill: false }];
  const latestChat = (extra: Record<string, unknown> = {}) => chat({ operations: [] }, { conversation: "latest", header, ...extra });
  const listed = (...ids: string[]) => json({ rows: ids.map((id) => ({ id })), total: ids.length, next: null });
  const newButton = (r: Rendered) => r.container.querySelector<HTMLButtonElement>('[data-command="chat.newConversation"]') as HTMLButtonElement;

  /** The endpoint, whose listing `list` answers. */
  const endpoint = (list: () => Response | Promise<Response>) => {
    const posts: any[] = [];
    const handler = (call: Call) => {
      if (call.method === "POST") return (posts.push(call.body), json({ conversation: (call.body.conversation as string | undefined) ?? "c2", turn: `t${posts.length}` }));
      if (call.path === "/conversations") return list();
      if (call.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
      if (/^\/conversations\/c\d$/.test(call.path)) return json({ id: call.path.slice(-2), title: null, archived: false, turn: null, running: false });
      if (call.path.endsWith("/entries")) return page([entry("e1", null, "user", "Earlier")]);
      return undefined;
    };
    return { handler, posts };
  };
  const idle = (r: Rendered) => eventually(() => expect(r.part("chat").getAttribute("data-state")).toBe("idle"));

  it("opens the most recent unarchived one, sends nothing before it is known and keeps what was typed; New conversation then stays new", async () => {
    let answer = (): void => {};
    const held = new Promise<Response>((resolve) => (answer = () => resolve(listed("c1"))));
    const { handler, posts } = endpoint(() => held);
    const { r, calls } = await show(latestChat(), handler);
    await say(r, "Typed early");
    expect(posts).toEqual([]);
    await act(async () => answer());
    await eventually(() => expect(r.container.textContent).toContain("Earlier"));
    expect(calls.filter((call) => call.path === "/conversations").map((call) => call.search)).toEqual(["?archived=false&sort=-updatedAt&limit=1"]);
    expect(textarea(r).value).toBe("Typed early");
    await r.commit(textarea(r), "enter");
    await idle(r);
    expect(posts[0]).toMatchObject({ conversation: "c1", message: "Typed early" });
    await r.click(newButton(r));
    expect(r.parts("chat-message")).toEqual([]);
    await say(r, "Fresh");
    await eventually(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({ message: "Fresh", attachments: [] });
    expect(calls.filter((call) => call.path === "/conversations")).toHaveLength(1);
  });

  it("shows a failed read with Try again, sending nothing meanwhile, and starts a new one when there is none", async () => {
    let reads = 0;
    const { handler, posts } = endpoint(() => (++reads === 1 ? new Response(null, { status: 502 }) : listed()));
    const { r } = await show(latestChat(), handler);
    await eventually(() => expect(r.part("error-code").textContent).toBe("ERR_UI_REQUEST_FAILED"));
    await say(r, "Hi");
    expect(posts).toEqual([]);
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(r.parts("error")).toEqual([]));
    await r.commit(textarea(r), "enter");
    await eventually(() => expect(posts).toEqual([{ message: "Hi", attachments: [] }]));
  });

  describe("where the application declares visitors", () => {
    afterEach(() => window.localStorage.clear());

    it("asks nothing for a visitor nobody has been issued yet", async () => {
      const { r, calls } = await show(latestChat(), undefined, { answers: { "/_telo/ui/app": visitorApplication } });
      await eventually(() => expect(r.part("chat").getAttribute("data-state")).toBe("empty"));
      expect(calls).toEqual([]);
      expect(r.requests.filter((request) => request.startsWith("POST"))).toEqual([]);
    });

    it("reads it only once the visitor's conversations are claimed for the signed-in user", async () => {
      window.localStorage.setItem(visitorStorageKey(""), JSON.stringify({ token: "v1", expiresAt: Date.now() + 3_600_000, issuedAt: Date.now() }));
      let claimed = (): void => {};
      const claim = new Promise<Response>((resolve) => (claimed = () => resolve(json({ claimed: true }))));
      const { handler } = endpoint(() => listed("c1"));
      const { r, calls } = await show(latestChat(), handler, { embedding: signedIn({ token: "h1" }), answers: { "/_telo/ui/app": visitorApplication, "/api/claim": () => claim } });
      await eventually(() => expect(r.requests).toContain("POST /api/claim"));
      await r.settle();
      expect(calls).toEqual([]);
      await act(async () => claimed());
      await eventually(() => expect(r.container.textContent).toContain("Earlier"));
      expect(calls[0].headers.get("authorization")).toBe("Bearer h1");
    });
  });
});

/** Object URLs as a browser keeps them, which jsdom lacks: the answer holds those not yet released. */
function objectUrls(): Map<string, Blob> {
  const live = new Map<string, Blob>();
  let made = 0;
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      const url = `blob:${++made}`;
      live.set(url, blob);
      return url;
    },
    revokeObjectURL: (url: string) => void live.delete(url),
  });
  onTestFinished(() => void nameObjectUrls());
  return live;
}

/** The text of a blob, or of the `data:` URL holding it. */
const textOf = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });
const dataText = (url: string) => window.atob(url.slice(url.indexOf(",") + 1));

/** An attachment as `Chat.Api` serves one: bytes, whatever it holds. */
const bytes = (content: string) => new Response(content, { headers: { "content-type": "application/octet-stream" } });

/** An observer of nearness the test drives, for one test. */
function watchNearness() {
  FakeIntersections.all = [];
  (globalThis as any).IntersectionObserver = FakeIntersections;
  onTestFinished(() => void delete (globalThis as any).IntersectionObserver);
}

describe("attachments where the page holds a token", () => {
  const media = (type: string, id: string, mediaType: string, name: string) => ({ type, url: `conversations/c1/attachments/${id}`, mediaType, name });
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  const HTML = "<script>parent.run()</script>";
  const served: Record<string, string> = { att_1: "PNG bytes", att_2: SVG, att_3: HTML, att_4: HTML, att_5: "sound", att_6: HTML, att_7: HTML };
  const pictures = [
    media("image", "att_1", "image/png", "a.png"),
    media("image", "att_2", "image/svg+xml", "b.svg"),
    // Claims to be a picture and is not; the next two claim to be what would run.
    media("image", "att_3", "image/png", "c.png"),
    media("image", "att_6", "text/html", "d.png"),
    media("image", "att_7", "image/\u00e9", "e.png"),
  ];
  const others = [media("file", "att_4", "text/html", "page.html"), media("audio", "att_5", "audio/mpeg", "d.mp3")];

  /** A conversation holding `parts`, each attachment answered by `answer` or with its bytes. */
  async function opened(answer: (id: string) => Response | Promise<Response> | undefined = () => undefined, held: unknown[] = pictures) {
    const shown = await show(
      chat({ operations: [] }),
      (call) => {
        const id = call.path.split("/attachments/")[1];
        if (id !== undefined) return answer(id) ?? bytes(served[id]);
        if (call.path === "/conversations/c1") return json({ id: "c1", title: null, archived: false, turn: "t0", running: false });
        if (call.path.endsWith("/entries")) return page([entry("e1", null, "user", "Look", { parts: held })]);
        return undefined;
      },
      { embedding: signedIn({ token: "h1" }) },
    );
    await go(shown.r, "c1");
    return shown;
  }
  const reads = (calls: Call[]) => calls.filter((call) => call.path.includes("/attachments/"));
  const sources = (r: Rendered) => r.parts("chat-image").map((each) => each.getAttribute("src"));

  it("are fetched with it near the viewport, drawn by the type each part declares, shared with the viewer and released as they leave the page", async () => {
    const live = objectUrls();
    watchNearness();
    const { r, calls } = await opened();
    await eventually(() => expect(r.parts("chat-image")).toHaveLength(5));
    expect([reads(calls), sources(r)]).toEqual([[], [null, null, null, null, null]]);
    for (const picture of r.parts("chat-image")) await FakeIntersections.show(picture, true, r);
    await eventually(() => expect(sources(r).every((src) => src !== null)).toBe(true));
    const [png, svg, claimed, html, unreadable] = sources(r) as string[];
    expect(reads(calls).map((call) => call.headers.get("authorization"))).toEqual(Array(5).fill("Bearer h1"));
    // Nothing that could run as the application is an object URL of a type a browser opens as a page.
    expect(svg.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(dataText(svg)).toBe(SVG);
    expect([png, claimed, html, unreadable].map((src) => live.get(src)?.type)).toEqual(["image/png", "image/png", "application/octet-stream", "application/octet-stream"]);
    expect(await textOf(live.get(claimed) as Blob)).toBe(HTML);
    await r.click(r.parts("chat-image")[0]);
    expect(r.part("media-viewer-image").getAttribute("src")).toBe(png);
    expect(r.part("media-viewer-download").getAttribute("href")).toBe(png);
    expect(reads(calls)).toHaveLength(5);
    await r.escape();
    r.unmount();
    expect([...live.keys()]).toEqual([]);
  });

  it("keep nothing of an answer arriving after the page let go", async () => {
    const live = objectUrls();
    let answer = (): void => {};
    const late = new Promise<Response>((resolve) => (answer = () => resolve(bytes("PNG bytes"))));
    const { r, calls } = await opened(() => late, pictures.slice(0, 1));
    await eventually(() => expect(reads(calls)).toHaveLength(1));
    r.unmount();
    await act(async () => answer());
    await r.settle();
    expect([...live.keys()]).toEqual([]);
  });

  it("save a file under its name as bytes, never as a page, and draw a fetch that fails", async () => {
    const live = objectUrls();
    const saved: [string, string | undefined][] = [];
    const record = (event: Event) => {
      const link = event.target as HTMLAnchorElement;
      if (!link.href.startsWith("blob:")) return;
      event.preventDefault();
      saved.push([link.download, live.get(link.href)?.type]);
    };
    document.addEventListener("click", record, true);
    onTestFinished(() => document.removeEventListener("click", record, true));
    const { r } = await opened((id) => (id === "att_5" ? json({ status: 404, code: "ERR_ATTACHMENT_NOT_FOUND", detail: "Gone." }, 404) : undefined), others);
    await eventually(() => expect(r.part("error-code").textContent).toBe("ERR_ATTACHMENT_NOT_FOUND"));
    await r.click(r.part("chat-attachment"));
    await eventually(() => expect(saved).toEqual([["page.html", "application/octet-stream"]]));
  });

  it("are uploaded with it, and an upload removed while under way is aborted", async () => {
    FakeUpload.all = [];
    (globalThis as any).XMLHttpRequest = FakeUpload;
    const { r } = await show(chat({ attachments: ATTACHMENTS, operations: [] }), undefined, { embedding: signedIn({ token: "h1" }, { token: "h2" }) });
    await drop(r, [file("a.png", "image/png", 10)]);
    await act(async () => FakeUpload.all[0].answer(401, { status: 401 }));
    await eventually(() => expect(FakeUpload.all).toHaveLength(2));
    expect(FakeUpload.all.map((upload) => upload.headers.authorization)).toEqual(["Bearer h1", "Bearer h2"]);
    expect(r.parts("chat-attachment-progress").map((each) => each.getAttribute("aria-valuenow"))).toEqual(["25"]);
    await r.click(r.part("chat-attachment-remove"));
    expect(FakeUpload.all[1].aborted).toBe(true);
    expect(r.parts("chat-attachment-item")).toEqual([]);
  });
});

describe("a reply's image where the page holds a token", () => {
  const AT = "/api/chat/conversations/c1/attachments";
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  /** Addresses a reply could name to spend the credential on something else. */
  const ELSEWHERE = [
    "/api/account/x",
    "/api/chat/conversations",
    `${AT}/../../../../account/x`,
    `${AT}/%2e%2e/%2E%2E/%2e%2e/%2e%2e/account/x`,
    "/api/other/conversations/c1/attachments/att_1",
    "/api/chat/conversations/c1%2F..%2F..%2Faccount/attachments/att_1",
    `${AT}/att_1/more`,
  ];

  /** A stored reply saying `text`, over a message holding `parts`. */
  const stored = (text: string, parts: unknown[] = [], answer: () => Response = () => bytes("PNG bytes")) => (call: Call) => {
    if (call.path.includes("/attachments/")) return call.path.endsWith("att_2") ? bytes(SVG) : answer();
    if (call.path === "/conversations/c1") return json({ id: "c1", title: null, archived: false, turn: "t0", running: false });
    if (call.path.endsWith("/entries")) return page([entry("e1", null, "user", "Look", { parts }), entry("e2", "e1", "assistant", text)]);
    return undefined;
  };
  const images = (r: Rendered) => r.parts("markdown-image").map((each) => each.getAttribute("src"));
  const attachmentReads = (calls: Call[]) => calls.filter((call) => call.path.includes("/attachments/")).map((call) => [call.path, call.headers.get("authorization")]);

  it.each(["", "/admin"])("is read with it only where it names an attachment of this endpoint, once however often it is drawn (mounted at '%s')", async (prefix) => {
    const live = objectUrls();
    watchNearness();
    const part = (id: string, mediaType: string) => ({ type: "image", url: `conversations/c1/attachments/${id}`, mediaType, name: id });
    const text = [`![a](${AT}/att_1)`, `![b](${AT}/att_2)`, ...ELSEWHERE.map((address) => `![x](${address})`)].join("\n\n");
    const { r, calls } = await show(chat({ operations: [] }), stored(text, [part("att_1", "image/png"), part("att_2", "image/svg+xml")]), {
      prefix,
      path: "/?conversation=c1",
      embedding: signedIn({ token: "h1" }),
    });
    await eventually(() => expect(r.parts("markdown-image")).toHaveLength(2 + ELSEWHERE.length));
    expect([attachmentReads(calls), images(r).slice(0, 2)]).toEqual([[], [null, null]]);
    for (const each of [...r.parts("chat-image"), ...r.parts("markdown-image")]) await FakeIntersections.show(each, true, r);
    await eventually(() => expect([...r.parts("chat-image"), ...r.parts("markdown-image")].every((each) => each.hasAttribute("src"))).toBe(true));
    const [png, svg, ...plain] = images(r) as string[];
    expect([live.get(png)?.type, dataText(svg)]).toEqual(["application/octet-stream", SVG]);
    // Loaded by address, as written once resolved, and by nothing that sends a credential.
    expect(plain).toEqual(ELSEWHERE.map((address) => new URL(prefix + address, window.location.href).pathname));
    expect(attachmentReads(calls)).toEqual([
      ["/conversations/c1/attachments/att_1", "Bearer h1"],
      ["/conversations/c1/attachments/att_2", "Bearer h1"],
    ]);
    expect(r.requests.filter((request) => /account|\/api\/other|\/api\/chat\/conversations($|\?)/.test(request))).toEqual([]);
    r.unmount();
    expect([...live.keys()]).toEqual([]);
  });

  it("draws its alt text and reports the address and the code where the read fails", async () => {
    const reports: string[] = [];
    const { r } = await show(chat({ operations: [] }), stored(`See ![the chart](${AT}/att_9) here`, [], () => json({ status: 404, code: "ERR_ATTACHMENT_NOT_FOUND", detail: "Gone." }, 404)), {
      path: "/?conversation=c1",
      embedding: signedIn({ token: "h1" }),
      report: (message: string) => void reports.push(message),
    });
    await eventually(() => expect(r.container.textContent).toContain("See the chart here"));
    expect([r.parts("markdown-image"), r.parts("error"), reports]).toEqual([[], [], [`The image at '${AT}/att_9' could not be read: ERR_ATTACHMENT_NOT_FOUND.`]]);
  });

  it("is never fetched by a markdown node outside a chat", async () => {
    const { r, calls } = await show({ type: "markdown", value: { value: `![a](${AT}/att_1)` } }, stored(""), { embedding: signedIn({ token: "h1" }) });
    await eventually(() => expect(r.parts("markdown-image")).toHaveLength(1));
    expect([images(r), calls]).toEqual([[`${AT}/att_1`], []]);
  });

  describe("of a visitor", () => {
    afterEach(() => window.localStorage.clear());
    const issued = () => json({ token: "v1", subject: "visitor-1", expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    const answers = (issue: () => Response | Promise<Response>) => ({ "/_telo/ui/app": visitorApplication, "/api/visitor": issue });

    it("is read with the visitor's token", async () => {
      objectUrls();
      window.localStorage.setItem(visitorStorageKey(""), JSON.stringify({ token: "v1", expiresAt: Date.now() + 3_600_000, issuedAt: Date.now() }));
      const { r, calls } = await show(chat({ operations: [] }), stored(`![a](${AT}/att_1)`), { path: "/?conversation=c1", answers: answers(issued) });
      await eventually(() => expect(images(r)[0]).toMatch(/^blob:/));
      expect(attachmentReads(calls)).toEqual([["/conversations/c1/attachments/att_1", "Visitor v1"]]);
    });

    it("is loaded by address while nobody has been issued a token, which drawing it does not ask for", async () => {
      const { r, calls } = await show(chat({ operations: [] }), undefined, { answers: answers(() => new Promise<Response>(() => {})) });
      await say(r, `![a](${AT}/att_1)`);
      await eventually(() => expect(r.parts("markdown-image")).toHaveLength(1));
      await r.settle();
      expect([images(r), calls, r.requests.filter((request) => request.startsWith("POST"))]).toEqual([[`${AT}/att_1`], [], ["POST /api/visitor"]]);
    });
  });
});

describe("a regenerated reply that fails after another conversation is opened", () => {
  it("puts nothing into the message box, and keeps Try again", async () => {
    let fail = (): void => {};
    const held = new Promise<Response>((resolve) => (fail = () => resolve(new Response(null, { status: 502 }))));
    const { r } = await show(chat({ operations: ["branch"] }), (call) => {
      if (call.method === "POST") return held;
      if (/^\/conversations\/c[12]$/.test(call.path)) return json({ id: call.path.slice(-2), title: null, archived: false, turn: null, running: false });
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Sent already"), entry("e2", "e1", "assistant", "Hello")]);
      if (call.path === "/conversations/c2/entries") return page([]);
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-regenerate")).toHaveLength(1));
    await r.click(r.part("chat-regenerate"));
    await go(r, "c2");
    await act(async () => fail());
    await go(r, "c1");
    await eventually(() => expect(r.parts("chat-retry")).toHaveLength(1));
    expect(textarea(r).value).toBe("");
  });
});

describe("an application serving Polish whose embedding page stops answering", () => {
  it("says so in English at load, and in Polish after a 401, the draft staying", async () => {
    const { r } = await show(chat({ operations: [] }), (call) => (call.method === "POST" ? json({ status: 401, code: "ERR_HTTP_UNAUTHENTICATED", detail: "Sign in." }, 401) : undefined), {
      embedding: signedIn({}, { token: "h1" }, {}),
      lang: "pl",
      messages: { requestUnauthorized: wireText("Zaloguj si\u0119 ponownie.", "pl") },
    });
    await eventually(() => expect(r.parts("error-message")).toHaveLength(1));
    expect([r.part("error-code").textContent, r.part("error-message").textContent]).toEqual(["ERR_UI_HOST_TOKEN_UNAVAILABLE", "The site showing this page did not say who is signed in."]);
    await r.click(r.part("retry"));
    await eventually(() => expect(r.parts("chat")).toHaveLength(1));
    await say(r, "Cze\u015b\u0107");
    await eventually(() => expect(r.part("error-code").textContent).toBe("ERR_UI_HOST_TOKEN_UNAVAILABLE"));
    expect([r.part("error-message").textContent, textarea(r).value]).toEqual(["Zaloguj si\u0119 ponownie.", "Cze\u015b\u0107"]);
  });
});

describe("a send nobody can be named for", () => {
  it.each([
    ["is still refused with 401", [{ token: "h1" }], "ERR_HTTP_UNAUTHENTICATED"],
    ["cannot get a new token after a 401", [{ token: "h1" }, {}, { token: "h1" }], "ERR_UI_HOST_TOKEN_UNAVAILABLE"],
  ])("keeps the draft when it %s", async (_, answers, code) => {
    let posts = 0;
    const { r } = await show(chat({ operations: [] }), (call) => (call.method === "POST" ? (posts++, json({ status: 401, code: "ERR_HTTP_UNAUTHENTICATED", detail: "Sign in." }, 401)) : undefined), {
      embedding: signedIn(...answers),
    });
    await say(r, "Hi");
    await eventually(() => expect(r.part("error-code").textContent).toBe(code));
    expect(textarea(r).value).toBe("Hi");
    expect(r.parts("chat-message")).toEqual([]);
    const sent = posts;
    await r.click(r.part("chat-retry"));
    await eventually(() => expect(posts).toBeGreaterThan(sent));
    await eventually(() => expect(textarea(r).value).toBe("Hi"));
  });
});

describe("subagents", () => {
  const run = { id: "run_1", name: "build_page", toolCallId: "call_1" };
  const statuses = (scope: Element | Rendered) =>
    [...("container" in scope ? scope.container : scope).querySelectorAll('[data-telo-part="chat-tool"]')].map((each) => each.getAttribute("data-status"));
  const nameOf = (card: Element) => card.querySelector('[data-telo-part="chat-tool-name"]')?.textContent;
  const card = (r: Rendered, name: string) => r.parts("chat-tool").find((each) => nameOf(each) === `Tool: ${name}`) as HTMLElement;
  const stepsOf = (of: Element) => of.querySelector(':scope > [data-telo-part="chat-tool-detail"] > [data-telo-part="chat-tool-steps"]') as HTMLElement;
  const toggle = (r: Rendered, of: Element) => r.click(of.querySelector(':scope > [data-telo-part="chat-tool-header"] > [data-telo-part="chat-tool-toggle"]') as Element);
  const step = (id: string, parent: string | null, extra: Record<string, unknown>) => entry(id, parent, "assistant", "", { parts: [], ...extra });
  /** The run's steps as the endpoint pages them, newest first: a call, its failed answer, and a call left unanswered. */
  const written = [
    step("s1", null, { toolCalls: [{ id: "call_1", name: "write_file", arguments: { path: "index.html" } }] }),
    step("s2", "s1", { toolResults: [{ id: "call_1", result: "Error: the disk is full.", isError: true }] }),
    step("s3", "s2", { toolCalls: [{ id: "call_2", name: "list_files", arguments: {} }] }),
  ];
  const stepPage = (call: Call) =>
    call.search.includes("cursor=p2") ? json({ rows: [written[0]], total: 3, next: null }) : json({ rows: [written[2], written[1]], total: 3, next: "p2" });
  const stepsPath = "/conversations/c1/subagent-runs/run_1/entries";

  it("opens a running subagent's card on the steps as they arrive, runs apart and nested, then folds it and reads the stored steps when opened; stopped, it reads interrupted", async () => {
    const turn = tail();
    let ended = false;
    let failing = true;
    const asked = entry("e1", null, "user", "Build it");
    const stored = step("e2", "e1", { toolCalls: [{ id: "call_1", name: "build_page", arguments: { page: "index.html" }, subagentRun: run }] });
    const { r, calls } = await show(chat({ operations: ["cancel"] }), (call) => {
      if (call.method === "POST" && call.path === "/turns") return json({ conversation: "c1", turn: "t0" });
      if (call.path.endsWith("/cancel")) return new Response(null, { status: 204 });
      if (call.path.endsWith("/events")) return turn.response();
      if (call.path === "/conversations/c1") return json(conversation("c1", "One", !ended));
      if (call.path === "/conversations/c1/entries") return page(ended ? [asked, stored] : [asked]);
      if (call.path === stepsPath) return failing ? json({ status: 500, code: "ERR_STORE", detail: "The store is down." }, 500) : stepPage(call);
      return undefined;
    });
    await say(r, "Build it");
    let frame = 0;
    const push = (type: string, data: Record<string, unknown>) => act(async () => turn.push(String(++frame), type, data));
    const inRun = (subagentRunId: string, event: Record<string, unknown>) => push("subagent-event", { subagentRunId, event });
    await push("tool-call", { id: "call_1", name: "build_page", arguments: { page: "index.html" } });
    await push("tool-call", { id: "call_2", name: "review_site", arguments: {} });
    await push("subagent-start", { subagentRun: run });
    await push("subagent-start", { subagentRun: { id: "run_2", name: "review_site", toolCallId: "call_2" } });
    // Both runs call an id the reply also uses, and the first starts a run of its own with it.
    await inRun("run_1", { type: "text-delta", text: "Writing the page." });
    await inRun("run_1", { type: "tool-call", id: "call_1", name: "date_checker", arguments: {} });
    await inRun("run_2", { type: "tool-call", id: "call_1", name: "read_file", arguments: {} });
    await push("subagent-start", { subagentRun: { id: "run_3", name: "date_checker", toolCallId: "call_1", parentId: "run_1" } });
    await inRun("run_3", { type: "tool-call", id: "call_1", name: "today", arguments: {} });
    await inRun("run_2", { type: "tool-result", id: "call_1", result: "<title>", isError: false });

    await eventually(() => expect(card(r, "today")).toBeTruthy());
    const build = () => card(r, "build_page");
    expect(build().getAttribute("data-status")).toBe("running");
    expect(stepsOf(build()).textContent).toContain("Writing the page.");
    expect([...stepsOf(build()).querySelectorAll('[data-telo-part="chat-tool-name"]')].map((each) => each.textContent)).toEqual(["Tool: date_checker", "Tool: today"]);
    expect(stepsOf(card(r, "date_checker")).contains(card(r, "today"))).toBe(true);
    expect([...stepsOf(card(r, "review_site")).querySelectorAll('[data-telo-part="chat-tool-name"]')].map((each) => each.textContent)).toEqual(["Tool: read_file"]);
    expect(statuses(stepsOf(card(r, "review_site")))).toEqual(["done"]);

    // A later result of the same call replaces the earlier one, as a background tool's end does.
    await inRun("run_2", { type: "tool-result", id: "call_1", result: "Error: gone.", isError: true });
    await eventually(() => expect(statuses(stepsOf(card(r, "review_site")))).toEqual(["failed"]));
    // Answered, a card folds unless the person chose otherwise; one they closed stays closed.
    await push("tool-result", { id: "call_2", result: "green" });
    await eventually(() => expect(stepsOf(card(r, "review_site"))).toBeNull());
    await toggle(r, build());
    expect(stepsOf(build())).toBeNull();
    await inRun("run_1", { type: "text-delta", text: " More." });
    expect(stepsOf(build())).toBeNull();

    await r.click(r.container.querySelector('[data-telo-part="command"][data-command="chat.stop"]') ?? r.part("chat-stop"));
    ended = true;
    await push("turn-end", { reason: "cancelled" });
    await act(async () => turn.close());
    await eventually(() => expect(statuses(r)).toEqual(["interrupted"]));
    expect(r.part("chat-tool-status").textContent).toBe("Interrupted");
    expect(calls.some((call) => call.path === stepsPath)).toBe(false);

    // The choice made on the live card holds on the stored one: closed until opened again.
    expect(r.parts("chat-tool-detail")).toEqual([]);
    await toggle(r, build());
    await eventually(() => expect(stepsOf(build()).textContent).toContain("The store is down."));
    expect(build().textContent).toContain("index.html");
    failing = false;
    await r.click(stepsOf(build()).querySelector('[data-telo-part="chat-retry"]') as Element);
    await eventually(() => expect(stepsOf(build()).querySelectorAll('[data-telo-part="chat-tool"]')).toHaveLength(2));
    expect([...stepsOf(build()).querySelectorAll('[data-telo-part="chat-tool-name"]')].map((each) => each.textContent)).toEqual(["Tool: write_file", "Tool: list_files"]);
    expect(statuses(stepsOf(build()))).toEqual(["failed", "interrupted"]);

    // A stopped run's last step may reach the store late, so opening the card again reads the steps again.
    const reads = calls.filter((call) => call.path === stepsPath).length;
    await toggle(r, build());
    await toggle(r, build());
    await eventually(() => expect(calls.filter((call) => call.path === stepsPath).length).toBeGreaterThan(reads));
  });

  it("leaves an interrupted card folded, its steps unread, while a new turn has sent nothing", async () => {
    const turn = tail();
    const stored = step("e2", "e1", { toolCalls: [{ id: "call_1", name: "build_page", arguments: {}, subagentRun: run }] });
    const { r, calls } = await show(chat({ operations: [] }), (call) => {
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return turn.response();
      if (call.path === "/conversations/c1") return json(conversation("c1", "One"));
      if (call.path === "/conversations/c1/entries") return page([entry("e1", null, "user", "Build it"), stored]);
      if (call.path === stepsPath) return stepPage(call);
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(statuses(r)).toEqual(["interrupted"]));
    await say(r, "Again");
    await eventually(() => expect(statuses(r)).toEqual(["running"]));
    expect(r.parts("chat-tool-detail")).toEqual([]);
    expect(calls.some((call) => call.path === stepsPath)).toBe(false);
  });

  it("does not open a stored step because one stood open at its place among the live ones", async () => {
    const turn = tail();
    let ended = false;
    const asked = entry("e1", null, "user", "Build it");
    const answered = [
      step("e2", "e1", { toolCalls: [{ id: "call_1", name: "build_page", arguments: {}, subagentRun: run }] }),
      step("e3", "e2", { toolResults: [{ id: "call_1", result: "built" }] }),
    ];
    const { r } = await show(chat({ operations: [] }), (call) => {
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return turn.response();
      if (call.path === "/conversations/c1") return json(conversation("c1", "One", !ended, "t1"));
      if (call.path === "/conversations/c1/entries") return page(ended ? [asked, ...answered] : [asked]);
      if (call.path === stepsPath) return stepPage(call);
      return undefined;
    });
    await say(r, "Build it");
    let frame = 0;
    const push = (type: string, data: Record<string, unknown>) => act(async () => turn.push(String(++frame), type, data));
    const inRun = (event: Record<string, unknown>) => push("subagent-event", { subagentRunId: run.id, event });
    await push("tool-call", { id: "call_1", name: "build_page", arguments: {} });
    await push("subagent-start", { subagentRun: run });
    // Reasoning is only live, so this call stands second here and first among the stored steps.
    await inRun({ type: "reasoning-delta", text: "Planning." });
    await inRun({ type: "tool-call", id: "call_1", name: "write_file", arguments: {} });
    await eventually(() => expect(card(r, "write_file")).toBeTruthy());
    await toggle(r, card(r, "write_file"));
    ended = true;
    await push("tool-result", { id: "call_1", result: "built" });
    await push("turn-end", { reason: "stop" });
    await act(async () => turn.close());
    await eventually(() => expect(statuses(r)).toEqual(["done"]));
    await toggle(r, card(r, "build_page"));
    await eventually(() => expect(card(r, "list_files")).toBeTruthy());
    expect(r.parts("chat-tool-detail")).toHaveLength(1);
  });

  it("joins each result to the nearest call before it, reads a queued call as waiting, and regenerates the person's own message after text calls", async () => {
    const call = (extra: Record<string, unknown> = {}) => ({ id: "block_1", name: "write_notes", arguments: { path: "a.md" }, ...extra });
    const entries = [
      entry("e1", null, "user", "Note it"),
      step("e2", "e1", { toolCalls: [call()] }),
      step("e3", "e2", { toolResults: [{ id: "block_1", result: "Error: the disk is full.", isError: true }] }),
      step("e4", "e3", { toolCalls: [call({ approval: { id: "apr_1", decision: null } }), { id: "block_2", name: "delete_note", arguments: {} }] }),
    ];
    const resumed = tail();
    let posts = 0;
    const { r, calls } = await show(chat({ operations: ["branch"] }), (asked) => {
      if (asked.method === "POST") return json({ conversation: "c1", turn: `t${++posts}` });
      if (asked.path === "/conversations/c1") return json(conversation("c1", "One"));
      if (asked.path === "/conversations/c1/entries") return page(entries);
      if (asked.path === "/turns/t1/events") return resumed.response();
      if (asked.path.endsWith("/events")) return stream(["1", "turn-end", { reason: "stop" }]);
      return undefined;
    });
    await go(r, "c1");
    await eventually(() => expect(statuses(r)).toEqual(["failed", "running", "running"]));
    expect(r.parts("chat-approval-title").map((each) => each.textContent)).toEqual(["Approval needed to run write_notes"]);
    expect(r.part("chat-approval").textContent).toContain("a.md");
    expect(r.parts("chat-message").map((each) => each.getAttribute("data-role"))).toEqual(["user", "assistant"]);
    // Approved, the queued calls are answered on the latest entry holding their id, not on the first.
    await r.click(r.part("chat-approve"));
    await act(async () => resumed.push("1", "tool-result", { id: "block_1", result: "Written." }));
    await eventually(() => expect(statuses(r)).toEqual(["failed", "done", "running"]));
    await act(async () => {
      resumed.push("2", "turn-end", { reason: "stop" });
      resumed.close();
    });
    await eventually(() => expect(r.parts("chat-regenerate")).toHaveLength(1));
    await r.click(r.part("chat-regenerate"));
    expect(calls.filter((each) => each.method === "POST").at(-1)?.body).toEqual({ conversation: "c1", parent: null, message: "Note it", attachments: [] });
  });

  it("starts a new live card for a call whose id already has a result", async () => {
    const turn = tail();
    const { r } = await show(chat({ operations: [] }), (call) => {
      if (call.method === "POST") return json({ conversation: "c1", turn: "t1" });
      if (call.path.endsWith("/events")) return turn.response();
      if (call.path === "/conversations/c1") return json(conversation("c1", "One", true, "t1"));
      return undefined;
    });
    await say(r, "Note it twice");
    await act(async () => {
      turn.push("1", "tool-call", { id: "block_1", name: "write_notes", arguments: {} });
      turn.push("2", "tool-result", { id: "block_1", result: "Denied: no." });
      turn.push("3", "tool-call", { id: "block_1", name: "write_notes", arguments: {} });
    });
    await eventually(() => expect(statuses(r)).toEqual(["done", "running"]));
  });
});
