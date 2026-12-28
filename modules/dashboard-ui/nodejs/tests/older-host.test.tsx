import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardEditor } from "../src/editor/dashboard-editor.js";
import { HostContext } from "./page-host.js";

/** What `ui-react` gave a component before it could draw nodes. */
const older = { location: { path: "/-/edit", search: "", hash: "" }, href: (to: string) => to, fetch, navigate() {}, notifyChanged() {}, onChanged: () => () => {}, toast: () => ({ dismiss() {} }) };

it("says which version an application needs whose pages cannot draw a preview yet", () => {
  const olderHost = "Dashboards cannot be edited here yet: the application needs ui-react 0.28.0 or later.";
  const drawn = renderToStaticMarkup(createElement(HostContext.Provider, { value: older }, createElement(DashboardEditor, { basePath: "/api/analytics", texts: { olderHost } })));
  expect(drawn).toBe(`<p class="telo-dashboard-editor telo-dashboard-issue" role="alert">${olderHost}</p>`);
});
