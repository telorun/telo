import { describe, expect, it } from "vitest";
import { addressedLinks, linkedByName, type LinkTarget } from "../src/link-handles.js";

const record = (text: string) => ({ text, context: null, lang: "und", computed: false });
const resolve = (declaration: string): LinkTarget => (declaration === "home" ? { address: "/home" } : { dead: `names ${declaration}, which nothing holds.` });

describe("links by reference in a delivered document", () => {
  it("replaces a link's declaration with its address, in a node and in a navigation entry", () => {
    const document = [
      { type: "link", fill: false, to: { href: { path: { declaration: "home", name: "Ui.Page/home", of: "page" }, pathParams: {} } } },
      { type: "page", key: "home", declaration: "home", name: "Ui.Page/home", text: record("Home") },
    ];
    expect(addressedLinks(document, resolve, () => {})).toEqual([
      { type: "link", fill: false, to: { href: { path: { value: "/home" }, pathParams: {} } } },
      { type: "page", key: "home", path: "/home", text: record("Home") },
    ]);
  });

  it("leaves the author's data untouched: a literal's contents and a value that is no plain object", () => {
    const date = new Date(0);
    const literal = { value: { nodes: [{ key: "k", type: "group", items: [] }], path: { declaration: "customs form" } } };
    const document = { type: "text", fill: false, text: literal, props: { value: date }, map: { map: { value: { value: { key: "k", type: "group", items: [] } } } } };
    const told: string[] = [];
    const done = addressedLinks(document, resolve, (message) => told.push(message));
    expect(done).toEqual(document);
    expect(done.props.value).toBe(date);
    expect(done.text).toBe(literal);
    expect(told).toEqual([]);
  });

  it("names the link by its source text where it has no address: an error node in a node, left out of a navigation", () => {
    const told: string[] = [];
    const dead = { path: { declaration: "gone", name: "Ui.Page/gone", of: "page" } };
    const done = addressedLinks(
      [
        { type: "link", fill: false, text: record("Crawled sites"), to: { href: dead } },
        { type: "page", key: "gone", declaration: "gone", name: "Ui.Page/gone", text: record("Gone") },
      ],
      resolve,
      (message) => told.push(message),
    );
    expect(told).toEqual(["the link 'Crawled sites' names gone, which nothing holds.", "the link 'Gone' names gone, which nothing holds."]);
    expect(done).toMatchObject([{ type: "error", code: "ERR_UI_PAGE_UNROUTED", message: told[0] }]);
  });

  it("names its declaration by module and name in what an address answers after the page", () => {
    const nodes = [
      { type: "link", fill: false, to: { href: { path: { declaration: "decl-1", name: "Ui.Page/order", of: "page", page: "Shop.order" }, pathParams: {} } } },
      { type: "page", key: "order", declaration: "decl-1", name: "Ui.Page/order", page: "Shop.order", text: record("Order") },
    ];
    expect(linkedByName(nodes)).toEqual([
      { type: "link", fill: false, to: { href: { path: { page: "Shop.order" }, pathParams: {} } } },
      { type: "page", key: "order", path: { page: "Shop.order" }, text: record("Order") },
    ]);
  });
});
