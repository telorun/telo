import { DiagnosticSeverity, type NormalizedDiagnostic } from "@telorun/ide-support";
import { makeTaggedSentinel } from "@telorun/templating";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModuleViewData, Selection } from "../model";
import { DetailPanel } from "./DetailPanel";
import { DiagnosticsProvider } from "./diagnostics/DiagnosticsContext";

// Monaco does not run under jsdom: a textarea stands in, counting its mounts.
const mounts = vi.hoisted(() => ({ count: 0 }));
vi.mock("./resource-schema-form/cel-expression-editor", () => ({
  CelExpressionEditor: ({
    value,
    onValueChange,
  }: {
    value: string;
    onValueChange: (next: string) => void;
  }) => {
    useEffect(() => {
      mounts.count += 1;
    }, []);
    return (
      <textarea
        data-testid="cel-editor"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
      />
    );
  },
}));

afterEach(() => {
  cleanup();
  mounts.count = 0;
});

const routeSchema = {
  type: "object",
  properties: {
    inputs: { title: "Inputs", type: "object", additionalProperties: true, "x-telo-eval": "runtime" },
  },
};
const route = { kind: "Acme.Route", name: "route" };
const selection: Selection = { resource: route, pointer: "", schema: routeSchema };

const diagnostic: NormalizedDiagnostic = {
  range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
  severity: DiagnosticSeverity.Error,
  code: "CEL_SYNTAX_ERROR",
  source: "telo",
  message: "unfinished expression",
  data: { resource: route, path: "inputs.name", filePath: "/t.yaml" },
};

function viewDataFor(fields: Record<string, unknown>): ModuleViewData {
  return {
    manifest: {
      kind: "Application",
      metadata: { name: "app" },
      resources: [{ ...route, fields, sourceFile: "/t.yaml" }],
      targets: [],
      imports: [],
    },
    kinds: new Map([
      ["Acme.Route", { fullKind: "Acme.Route", schema: routeSchema, capability: "Telo.Invocable" }],
    ]),
    importedConfig: new Map(),
    sourceFiles: [],
  } as unknown as ModuleViewData;
}

const initial = { inputs: { name: makeTaggedSentinel("cel", "r"), age: "1" } };
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 1000)));

/** A host that re-derives the way the editor does: every commit comes back as
 *  freshly parsed objects, a diagnostic follows, and the module is re-analysed
 *  (new view data, same content) on its own. */
function Host({ onHost }: { onHost: (api: { reanalyse: () => void }) => void }) {
  const [fields, setFields] = useState<Record<string, unknown>>(initial);
  const [analysis, setAnalysis] = useState(0);
  const [diagnosed, setDiagnosed] = useState(false);
  useEffect(() => {
    onHost({ reanalyse: () => setAnalysis((n) => n + 1) });
  }, [onHost]);
  void analysis;
  return (
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{
        byResource: new Map([["/t.yaml", new Map([["route", diagnosed ? [diagnostic] : []]])]]),
        byFile: new Map(),
      }}
      activeFilePaths={["/t.yaml"]}
    >
      <DetailPanel
        selectedResource={route}
        canvasResource={null}
        selection={selection}
        viewData={viewDataFor(fields)}
        registry={null}
        readOnly={false}
        onSourceEdit={() => undefined}
        onExtractInline={() => undefined}
        onInlineReference={() => undefined}
        onUpdateResource={(_kind, _name, next) => {
          // The answer comes back late, as the engine's does: the user has typed on.
          const parsed = structuredClone(next);
          setTimeout(() => {
            setFields(parsed);
            setDiagnosed(true);
          }, 400);
        }}
        onSelectResource={() => undefined}
        onSelect={() => undefined}
        onCreateAndLink={() => undefined}
      />
    </DiagnosticsProvider>
  );
}

describe("typing in a CEL editor inside a map", () => {
  it("is not interrupted by a commit, a diagnostic or a re-analysis", async () => {
    let host: { reanalyse: () => void } | undefined;
    render(<Host onHost={(api) => (host = api)} />);
    const editor = screen.getByTestId("cel-editor");
    const user = userEvent.setup({ delay: 70 });
    const reanalysing = setInterval(() => host?.reanalyse(), 90);

    const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await user.type(editor, "eq");
    await pause();
    await user.type(editor, "uest.bo");
    await pause();
    await user.type(editor, "dy.name");
    clearInterval(reanalysing);
    await settle();

    expect(screen.getByTestId("cel-editor")).toBe(editor);
    expect(mounts.count).toBe(1);
    expect(editor).toHaveValue("request.body.name");
    expect(screen.getByText("unfinished expression")).toBeInTheDocument();
  });
});
