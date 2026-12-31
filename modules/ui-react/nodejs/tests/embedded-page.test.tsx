// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { HostStore } from "../src/browser/host.js";
import type { TokenParent } from "../src/browser/identity.js";
import { render, type Rendered } from "./harness.js";
import { address, navigateTo } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

/** An embedding page answering each ask with the next of `answers`. */
function embeddingPage(...answers: unknown[]): TokenParent {
  return {
    postMessage(_message, _origin, transfer) {
      (transfer[0] as MessagePort).postMessage(answers.length > 1 ? answers.shift() : answers[0]);
    },
  };
}

/** Lets the answer cross the port and the page draw what it brought. */
const answered = async () => {
  for (let turn = 0; turn < 3; turn++) {
    await act(async () => await new Promise((resolve) => setImmediate(resolve)));
    await rendered!.settle();
  }
};

describe("a framed page", () => {
  it("shows that the embedding page did not say who is signed in, in English, and asks again on Try again", async () => {
    rendered = await render({
      path: "/",
      pages: { "/": { title: "Home", children: [{ type: "text", text: "First" }] } },
      embedding: { tokens: embeddingPage({}, { token: "h1" }), openTab: () => {} },
    });
    await answered();
    expect([rendered.part("error-code").textContent, rendered.part("error-message").textContent, rendered.part("retry").textContent]).toEqual([
      "ERR_UI_HOST_TOKEN_UNAVAILABLE",
      "The site showing this page did not say who is signed in.",
      "Try again",
    ]);
    expect(rendered.requests).toEqual([]);
    await rendered.click(rendered.part("retry"));
    await answered();
    expect(rendered.part("page").textContent).toBe("First");
  });

  it("opens a link the application does not serve in a new tab, and moves to a page of its own inside the frame", async () => {
    const opened: string[] = [];
    rendered = await render({
      path: "/",
      pages: {
        "/": {
          title: "Home",
          children: [
            { type: "link", text: "Docs", to: navigateTo(address("https://docs.example.com/")) },
            { type: "link", text: "Download", to: navigateTo(address("/files/report")) },
            { type: "link", text: "About", to: navigateTo(address("/about")) },
          ],
        },
        "/about": { title: "About", children: [{ type: "text", text: "Ours" }] },
      },
      embedding: { openTab: (href) => opened.push(href) },
    });
    const links = () => rendered!.parts("link");
    await rendered.click(links()[0]!);
    await rendered.click(links()[1]!);
    expect(opened).toEqual(["https://docs.example.com/", `${window.location.origin}/files/report`]);
    await rendered.click(links()[2]!);
    expect([rendered.part("page").textContent, opened.length]).toEqual(["Ours", 2]);
  });
});

describe("a request refused with 401", () => {
  it("is sent again with the new token, a body readable once included", async () => {
    const sent: [string | null, string][] = [];
    const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push([new Headers(init?.headers).get("authorization"), new TextDecoder().decode(init?.body as ArrayBuffer)]);
      return new Response("{}", { status: sent.length === 1 ? 401 : 200 });
    };
    const store = new HostStore("", undefined, { tokens: embeddingPage({ token: "h1" }, { token: "h2" }) }, { fetch });
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("the draft"));
        controller.close();
      },
    });
    const response = await store.snapshot().fetch("/api/notes", { method: "POST", body });
    expect(response.status).toBe(200);
    expect(sent).toEqual([
      ["Bearer h1", "the draft"],
      ["Bearer h2", "the draft"],
    ]);
  });
});
