import { getByTooltip } from "./test-support/tooltip-queries";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ManifestSource } from "@telorun/analyzer";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { ResourceSchemaForm } from "./components/ResourceSchemaForm";
import { celEvalModeAtPointer } from "./components/resource-schema-form/cel-utils";
import { selectionSchema } from "./components/selection-schema";
import { ResourceCanvas } from "./components/views/resource-canvas/ResourceCanvas";
import { loadWorkspace } from "./loader";
import { LocalStorageAdapter } from "./loader/adapters/local-storage";
import { buildModuleViewData } from "./view-data";

afterEach(cleanup);

const REGISTRY = "oci://example.test/modules/";
const APP = "/ws/app/telo.yaml";

/** The checkout's modules, importing their siblings by relative path. */
const checkout: ManifestSource = {
  supports: (url) => url.startsWith(REGISTRY),
  read: async (url) => ({
    source: url,
    text: readFileSync(resolve(__dirname, "../../../modules", url.slice(REGISTRY.length), "telo.yaml"), "utf8"),
  }),
  resolveRelative: (_base, relative) => REGISTRY + relative.replace(/^\.\.\//, ""),
};

const fields = {
  routes: [
    {
      request: {
        path: "/hello",
        method: "GET",
        schema: { query: { type: "object", properties: { age: { type: "integer" } } } },
      },
      catches: [{ status: 404, when: true }],
    },
  ],
};

async function api() {
  const adapter = new LocalStorageAdapter("/ws");
  await adapter.writeFile(
    APP,
    `kind: Telo.Application\nmetadata: { name: Shop }\nimports: { Http: ${REGISTRY}http-server }\n`,
  );
  const workspace = await loadWorkspace("/ws", adapter, adapter, [checkout]);
  const viewData = buildModuleViewData(workspace, workspace.modules.get(APP)!);
  return { viewData, document: viewData.kinds.get("Http.Api")!.schema as any };
}

/** The form of one node of an `Http.Api`, as selecting it opens it. */
async function open(pointer: string, schemaOf: (route: any) => any, values: Record<string, unknown>) {
  const { viewData, document } = await api();
  const selection = { pointer, schema: schemaOf(document.properties.routes.items), document };
  render(
    <ResourceSchemaForm
      {...selectionSchema(selection, fields, values, viewData.schemas)}
      schemas={viewData.schemas}
      values={values}
      onChange={() => {}}
      rootCelEval={celEvalModeAtPointer(document, pointer)}
    />,
  );
}

it("draws a route's matcher as its method, path and request schemas", async () => {
  const route = fields.routes[0];
  await open("/routes/0/request", (items) => items.properties.request, route.request);
  expect(screen.getByDisplayValue("/hello")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: /^Method/ }).textContent).toContain("GET");
  await userEvent.click(screen.getByRole("button", { name: /^Schema/ }));
  expect(screen.getByDisplayValue("age")).toBeTruthy();
});

it("draws a route's catches as a list whose conditions take an expression, and its authentication as an object", async () => {
  await open("/routes/0", (items) => items, fields.routes[0]);
  expect(screen.getByDisplayValue("404")).toBeTruthy();
  const when = screen.getByText("When").parentElement!;
  expect(getByTooltip(when, "How this value is written")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Authentication/ })).toBeTruthy();
  expect(screen.queryByText(/could not be loaded/)).toBeNull();
});

it("draws the whole resource's form with the same shapes", async () => {
  const { viewData, document } = await api();
  render(
    <ResourceCanvas
      resource={{ kind: "Http.Api", name: "api", fields: { catches: [{ status: 503 }] } }}
      schema={document}
      schemas={viewData.schemas}
      resolvedResources={[]}
      onUpdateResource={() => {}}
      onCreateAndLink={() => {}}
      onSelectResource={() => {}}
      onBackgroundClick={() => {}}
      excludeFields={["routes"]}
    />,
  );
  expect(screen.getByDisplayValue("503")).toBeTruthy();
  expect(screen.queryByText("(string)")).toBeNull();
});
