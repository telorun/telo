import { expect, it } from "vitest";
import { addressedNode } from "../src/browser/page-addresses.js";
import type { SpecNode } from "../src/browser/nodes.js";

const entry = (key: string, page: string) => ({ type: "page", key, path: { page }, text: { text: key } });

it("gives each entry of a navigation its page's address, and leaves out one naming no page with the group it empties", () => {
  const navigation = {
    type: "menubar",
    fill: false,
    items: [entry("orders", "Shop.orders"), entry("gone", "Shop.gone"), { type: "group", key: "more", text: { text: "More" }, items: [entry("lost", "Shop.lost")] }],
  } as unknown as SpecNode;
  expect(addressedNode(navigation, { "Shop.orders": "/orders" })).toEqual({ type: "menubar", fill: false, items: [{ ...entry("orders", ""), path: "/orders" }] });
});

it("reads no name in a literal or in a request's own body members", () => {
  const written = { type: "query", fill: false, query: { input: { body: { map: { path: { page: "Shop.gone" } } } } }, seed: { value: { path: { page: "Shop.gone" } } } } as unknown as SpecNode;
  expect(addressedNode(written, {})).toEqual(written);
});
