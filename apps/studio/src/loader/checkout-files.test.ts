import { ManifestNotFoundError } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { LocalStorageAdapter } from "./adapters/local-storage";
import { CheckoutFiles, CheckoutSource, checkoutLibraryName } from "./checkout-files";
import {
  CHECKOUT_FILE_CHANGED,
  checkoutDiskPath,
  checkoutPagePath,
  type CheckoutFileChange,
} from "./checkout-files-route";
import { createEditorLoader, loadImportClosure } from "./subgraph";

const FILES: Record<string, string> = {
  "/telo/modules/console/telo.yaml": [
    "kind: Telo.Library",
    "metadata:",
    "  name: Console",
    "  version: 1.0.0",
    "imports:",
    "  Format: ../format",
    "",
  ].join("\n"),
  "/telo/modules/format/telo.yaml": "kind: Telo.Library\nmetadata:\n  name: Format\n  version: 1.0.0\n",
  "/telo/apps/hub/telo.yaml": "kind: Telo.Application\nmetadata:\n  name: Hub\n  version: 1.0.0\n",
};

/** The dev server's route over `FILES`, as `checkout-files-route.ts` states it. */
function fakeRoute(status?: number): typeof fetch {
  return async (input, init) => {
    if (status !== undefined) return new Response("broken", { status });
    const path = decodeURIComponent(String(input).slice("/__telo/checkout".length));
    const head = init?.method === "HEAD";
    if (path in FILES) {
      return new Response(head ? null : FILES[path], { status: 200, headers: { "x-telo-entry": "file" } });
    }
    const children = new Map<string, "file" | "directory">();
    for (const file of Object.keys(FILES)) {
      if (!file.startsWith(`${path}/`)) continue;
      const [name, ...rest] = file.slice(path.length + 1).split("/");
      children.set(name!, rest.length > 0 ? "directory" : "file");
    }
    if (children.size === 0) return new Response("nothing there", { status: 404 });
    const listing = [...children].map(([name, kind]) => ({ name, kind }));
    return new Response(head ? null : JSON.stringify(listing), {
      status: 200,
      headers: { "x-telo-entry": "directory" },
    });
  };
}

function fakeHot() {
  const handlers: Array<(data: CheckoutFileChange) => void> = [];
  return {
    on: (event: string, handler: (data: CheckoutFileChange) => void) => {
      if (event === CHECKOUT_FILE_CHANGED) handlers.push(handler);
    },
    emit: (data: CheckoutFileChange) => handlers.forEach((h) => h(data)),
  };
}

describe("checkout page paths", () => {
  it("roots a Windows path at `/` and leaves a POSIX one alone", () => {
    expect(checkoutPagePath("C:\\acme\\telo.yaml")).toBe("/C:/acme/telo.yaml");
    expect(checkoutDiskPath("/C:/acme/telo.yaml")).toBe("C:/acme/telo.yaml");
    expect(checkoutPagePath("/acme/telo.yaml")).toBe("/acme/telo.yaml");
    expect(checkoutDiskPath("/acme/telo.yaml")).toBe("/acme/telo.yaml");
  });
});

describe("CheckoutFiles", () => {
  it("covers the checkout's paths alone", () => {
    const files = new CheckoutFiles("/telo/", fakeRoute());
    expect(files.covers("/telo")).toBe(true);
    expect(files.covers("/telo/modules/console/telo.yaml")).toBe(true);
    expect(files.covers("/telox/a.yaml")).toBe(false);
    expect(files.covers("/workspace/app/telo.yaml")).toBe(false);
    expect(files.covers("oci://ghcr.io/telorun/console")).toBe(false);
  });

  it("reads files and directories, and says when nothing is there", async () => {
    const files = new CheckoutFiles("/telo", fakeRoute());
    expect(await files.entryAt("/telo/modules")).toBe("directory");
    expect(await files.entryAt("/telo/modules/console/telo.yaml")).toBe("file");
    expect(await files.entryAt("/telo/modules/nope")).toBeUndefined();
    expect(await files.readText("/telo/modules/format/telo.yaml")).toBe(FILES["/telo/modules/format/telo.yaml"]);
    expect(await files.listDir("/telo/modules")).toEqual([
      { name: "console", kind: "directory" },
      { name: "format", kind: "directory" },
    ]);
    expect(await files.listDir("/telo/modules/nope")).toBeUndefined();
    await expect(files.readText("/telo/modules/nope/telo.yaml")).rejects.toBeInstanceOf(ManifestNotFoundError);
    await expect(files.readText("/telo/modules")).rejects.toThrow("is a directory of the checkout");
  });

  it("raises a refusal with the server's reason", async () => {
    const files = new CheckoutFiles("/telo", fakeRoute(403));
    await expect(files.readText("/telo/x.yaml")).rejects.toThrow("HTTP 403 — broken");
  });

  it("hands each change the dev server reports to every listener until it stops listening", () => {
    const hot = fakeHot();
    const files = new CheckoutFiles("/telo", fakeRoute(), hot);
    const heard: CheckoutFileChange[] = [];
    const stop = files.onChange((change) => heard.push(change));
    hot.emit({ path: "/telo/modules/console/telo.yaml", change: "changed" });
    stop();
    hot.emit({ path: "/telo/modules/console/telo.yaml", change: "deleted" });
    expect(heard).toEqual([{ path: "/telo/modules/console/telo.yaml", change: "changed" }]);
  });
});

describe("CheckoutSource", () => {
  it("resolves an absolute import to its telo.yaml and claims no workspace path", () => {
    const source = new CheckoutSource(new CheckoutFiles("/telo", fakeRoute()));
    expect(source.resolveRelative("/workspace/apps/blank/telo.yaml", "/telo/modules/console")).toBe(
      "/telo/modules/console/telo.yaml",
    );
    expect(source.supports("/telo/modules/console/telo.yaml")).toBe(true);
    expect(source.supports("/workspace/apps/blank/telo.yaml")).toBe(false);
  });

  it("lets the editor's loader read a checkout module a workspace module imports, with its own imports", async () => {
    const loader = createEditorLoader(new LocalStorageAdapter("/workspace"), [
      new CheckoutSource(new CheckoutFiles("/telo", fakeRoute())),
    ]);
    const closure = await loadImportClosure(loader, "/telo/modules/console/telo.yaml");
    expect(closure.errors).toEqual([]);
    expect(closure.modules.map((m) => m.owner.source).sort()).toEqual([
      "/telo/modules/console/telo.yaml",
      "/telo/modules/format/telo.yaml",
    ]);
  });
});

describe("checkoutLibraryName", () => {
  it("names the library at a directory, and nothing for an application or an empty place", async () => {
    const files = new CheckoutFiles("/telo", fakeRoute());
    expect(await checkoutLibraryName(files, "/telo/modules/console")).toBe("Console");
    expect(await checkoutLibraryName(files, "/telo/apps/hub")).toBeUndefined();
    expect(await checkoutLibraryName(files, "/telo/modules/nope")).toBeUndefined();
  });
});
