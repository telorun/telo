import type { ManifestSource } from "@telorun/analyzer";
import { makeTaggedSentinel } from "@telorun/templating";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { optionNames } from "../../test-support/choice-select";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadWorkspace } from "../../loader";
import { LocalStorageAdapter } from "../../loader/adapters/local-storage";
import type { ModuleViewData } from "../../model";
import { buildModuleViewData } from "../../view-data";
import { celEvalModeAtPointer } from "./cel-utils";
import { ResourceSchemaForm } from "./index";
import { openShapes } from "../../test-support/value-shapes";

afterEach(cleanup);

const APP = "/ws/app/telo.yaml";
const SERVER = "oci://example.test/acme/server@1.0.0";
const DISPATCH = "oci://example.test/acme/dispatch@1.0.0";

/** Its names are its own: an app importing only the server has no alias for it. */
const dispatch = `
kind: Telo.Library
metadata: { name: AcmeDispatch }
---
kind: Telo.Definition
metadata: { name: Outcomes }
extends: Telo.Type
schema:
  $defs:
    Catches:
      type: array
      items:
        type: object
        properties:
          status: { title: Status, type: integer }
          cookie: { title: Cookie, x-telo-ref: { kind: Self.Cookie, use: dependency } }
          body: { title: Body schema, $ref: "telo://manifest#/$defs/JsonSchema7" }
          retry: { title: Retry, $ref: "telo://Self/Retry" }
---
kind: Telo.JsonSchema
metadata: { name: Retry }
schema:
  anyOf:
    - { title: Forever, const: forever }
    - { title: Limited, type: object, properties: { limit: { title: Limit, type: integer } } }
---
kind: Telo.JsonSchema
metadata: { name: Tree }
schema:
  type: object
  properties:
    label: { title: Label, type: string }
    child: { title: Child, $ref: "#" }
---
kind: Telo.Definition
metadata: { name: Cookie }
extends: Telo.Provider
`;

const server = `
kind: Telo.Library
metadata: { name: AcmeServer }
imports: { Dispatch: ${DISPATCH} }
---
kind: Telo.JsonSchema
metadata: { name: Access }
schema:
  type: object
  properties:
    level: { title: Level, type: string, x-telo-eval: compile }
---
kind: Telo.Definition
metadata: { name: Api }
extends: Telo.Mount
schema:
  type: object
  properties:
    catches: { title: Catches, type: array, x-telo-schema-from: "Dispatch.Outcomes/$defs/Catches" }
    access: { title: Written title, $ref: "telo://Self/Access" }
    tree: { title: Tree, $ref: "telo://Dispatch/Tree" }
    lost: { title: Lost, $ref: "telo://Absent/Shape" }
    derived: { title: Derived, x-telo-schema-from: "Absent.Kind/$defs/X" }
    engine: { title: Engine, x-telo-ref: { kind: Self.Engine, use: dependency } }
    intent: { title: Intent, x-telo-schema-from: "engine/$defs/Intent" }
---
kind: Telo.Definition
metadata: { name: Engine }
extends: Telo.Provider
schema:
  type: object
  $defs:
    Intent:
      type: object
      properties: { seed: { title: Seed, $ref: "#/$defs/Seed" } }
    Seed: { type: integer }
`;

const registry: ManifestSource = {
  supports: (url) => url.startsWith("oci:"),
  read: async (url) => ({ source: url, text: url === SERVER ? server : dispatch }),
  resolveRelative: (_base, relative) => relative,
};

let viewData: ModuleViewData;
let api: Record<string, unknown>;

beforeAll(async () => {
  const adapter = new LocalStorageAdapter("/ws");
  await adapter.writeFile(
    APP,
    `kind: Telo.Application\nmetadata: { name: Shop }\nimports: { Server: ${SERVER} }\n---\nkind: Server.Engine\nmetadata: { name: fast }\n`,
  );
  const workspace = await loadWorkspace("/ws", adapter, adapter, [registry]);
  viewData = buildModuleViewData(workspace, workspace.modules.get(APP)!);
  api = viewData.kinds.get("Server.Api")!.schema;
});

function Harness({ initial }: { initial: Record<string, unknown> }) {
  const [values, setValues] = useState(initial);
  return (
    <>
      <ResourceSchemaForm
        schema={api}
        schemas={viewData.schemas}
        values={values}
        onChange={setValues}
        resolvedResources={[{ kind: "AcmeDispatch.Cookie", name: "session" }]}
      />
      <output data-testid="written">{JSON.stringify(values)}</output>
    </>
  );
}

const draw = (initial: Record<string, unknown> = {}) => render(<Harness initial={initial} />);
const written = () => JSON.parse(screen.getByTestId("written").textContent!);
const message = (text: string) => screen.getByText((_content, node) => node?.tagName === "P" && node.textContent === text);

describe("a field shaped by another module's schema", () => {
  it("draws a list, its entries' shapes, pickers and schema editors included", async () => {
    draw({ catches: [{ status: 404, retry: { limit: 3 }, body: { type: "object", properties: { reason: { type: "string" } } } }] });
    expect(screen.getByText("(array)")).toBeTruthy();
    expect(screen.getByDisplayValue("404")).toBeTruthy();
    // A reference slot offers what the shape's OWN module names by its alias.
    const offered: string[] = [];
    for (const select of screen.getAllByRole("combobox")) offered.push(...(await optionNames(select)));
    expect(offered).toContain("session (AcmeDispatch.Cookie)");
    // A union, through a shape of the dispatch module's own.
    expect((await openShapes(userEvent.setup(), 1)).chosen("Limited")).toBe(true);
    await userEvent.keyboard("{Escape}{Escape}");
    expect(screen.getByDisplayValue("3")).toBeTruthy();
    // A JSON Schema position lists the declared property.
    expect(screen.getByDisplayValue("reason")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "+ Add item" }));
    expect(written().catches).toHaveLength(2);
  });

  it("draws an object under the title written beside the reference, its eval modes read", async () => {
    draw();
    await userEvent.click(screen.getByRole("button", { name: /Written title/ }));
    expect(screen.getByText("Level")).toBeTruthy();
    expect(celEvalModeAtPointer(api, "/access/level")).toBe("compile");
  });

  it("draws a recursive shape one level at a time", async () => {
    draw({ tree: { label: "top", child: { label: "below" } } });
    await userEvent.click(screen.getByRole("button", { name: /^Tree/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Child/ }));
    expect(screen.getByDisplayValue("below")).toBeTruthy();
  });

  it("says where its shape comes from when that cannot be loaded, and offers no control", () => {
    draw();
    message("This field's shape comes from telo://Absent/Shape, which could not be loaded.");
    message("This field's shape comes from Absent.Kind/$defs/X, which could not be loaded.");
    expect(screen.getByText("Lost").textContent).toBe("Lost");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("is drawn from what a sibling reference names, and asks for it first", async () => {
    draw();
    message("This field's shape comes from engine/$defs/Intent: choose engine first.");
    cleanup();
    draw({ engine: makeTaggedSentinel("ref", "fast"), intent: { seed: 7 } });
    await userEvent.click(screen.getByRole("button", { name: /Intent/ }));
    expect(screen.getByDisplayValue("7")).toBeTruthy();
  });
});
