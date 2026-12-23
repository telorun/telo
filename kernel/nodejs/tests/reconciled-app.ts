import * as fs from "fs/promises";
import { Agent, get } from "http";
import { createServer, type AddressInfo } from "net";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, beforeEach, expect } from "vitest";
import { Kernel, type KernelOptions } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * An application of the kinds `__fixtures__/reconcile-parts` declares, booted,
 * running its targets and edited by a test.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const KINDS = path.resolve(here, "__fixtures__/reconcile-parts");

interface Gate {
  arrive(): void;
  readonly arrived: Promise<void>;
  open(): void;
  readonly opened: Promise<void>;
}
interface Probe {
  log: string[];
  gates: Record<string, Gate>;
}
export const probe = () => (globalThis as unknown as { __acme: Probe }).__acme;

export function holdAt(name: string): Gate {
  let arrive!: () => void;
  let open!: () => void;
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  const opened = new Promise<void>((resolve) => (open = resolve));
  return (probe().gates[name] = { arrive, arrived, open, opened });
}

export const undo: (() => Promise<unknown> | unknown)[] = [];
beforeEach(() => {
  (globalThis as unknown as { __acme: Probe }).__acme = { log: [], gates: {} };
});
afterEach(async () => {
  for (const gate of Object.values(probe().gates)) gate.open();
  for (const each of undo.splice(0).reverse()) await each();
});

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** An application of `resources`, importing `imports`, booted and running its `targets`. */
export async function running(
  resources: string,
  application = "",
  files: Record<string, string | { readonly link: string }> = {},
  options: Partial<KernelOptions> = {},
  imports = "{ Acme: ./acme }",
) {
  const dir = await directory();
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await (typeof text === "string" ? fs.writeFile(path.join(dir, name), text) : fs.symlink(text.link, path.join(dir, name)));
  }
  const file = path.join(dir, "telo.yaml");
  const head = `kind: Telo.Application\nmetadata: { name: App }\nimports: ${imports}\n${application}`;
  await fs.writeFile(file, `${head}---\n${resources}`);
  return booted(dir, options);
}

/** The application of `__fixtures__/<name>`, booted and running its `targets`. */
export async function runningFixture(name: string, options: Partial<KernelOptions> = {}) {
  const dir = await directory();
  await fs.cp(path.resolve(here, "__fixtures__", name), dir, { recursive: true });
  return booted(dir, options);
}

/** A directory of its own, holding the kinds. */
async function directory(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-reconcile-parts-")));
  undo.push(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.cp(KINDS, path.join(dir, "acme"), { recursive: true });
  return dir;
}

async function booted(dir: string, options: Partial<KernelOptions>) {
  const file = path.join(dir, "telo.yaml");
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, watchGeneration: "g1", ...options });
  undo.push(() => kernel.teardown());
  await kernel.load(file);
  await kernel.boot();
  await kernel.runTargets();
  probe().log.length = 0;
  const root = (kernel as unknown as { rootContext: any }).rootContext;
  /** `name` with each `from` → `to` made. */
  const editFile = async (name: string, ...edits: (readonly [from: string, to: string])[]) => {
    let text = await fs.readFile(path.join(dir, name), "utf-8");
    for (const [from, to] of edits) {
      expect(text).toContain(from);
      text = text.replace(from, to);
    }
    await fs.writeFile(path.join(dir, name), text);
  };
  const edit = (...edits: (readonly [from: string, to: string])[]) => editFile("telo.yaml", ...edits);
  return {
    kernel,
    file,
    instance: (name: string): object => root.resourceInstances.get(name)?.instance,
    reading: (name: string) => root.context.resources[name],
    invoke: <T = { text: string }>(name: string): Promise<T> => kernel.invoke(`Acme.Greeter.${name}`, {}),
    edit,
    editFile,
    reconcile: async (...edits: Parameters<typeof edit>) => {
      await edit(...edits);
      return kernel.reconcile();
    },
  };
}

/** One request, on a connection `agent` keeps. */
export function request(port: number, url: string, agent?: Agent): Promise<{ status: number; body: string; reused: boolean }> {
  return new Promise((resolve, reject) => {
    const sent = get({ host: "127.0.0.1", port, path: url, agent: agent ?? false }, (response) => {
      let body = "";
      response.setEncoding("utf-8").on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode!, body, reused: sent.reusedSocket }));
    }).on("error", reject);
  });
}
