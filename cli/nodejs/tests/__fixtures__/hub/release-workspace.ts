import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** A release workspace in a directory of its own, publishing to a registry on loopback. */
export class HubWorkspace {
  private constructor(
    readonly root: string,
    readonly registry: InMemoryRegistry,
  ) {}

  static async create(): Promise<HubWorkspace> {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-module-register-")));
    return new HubWorkspace(root, await startInMemoryRegistry());
  }

  async remove(): Promise<void> {
    await this.registry.close();
    fs.rmSync(this.root, { recursive: true, force: true });
  }

  /** An environment whose per-user directory, on every platform, is inside the workspace. */
  env(more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    const data = path.join(this.root, "data");
    return { HOME: this.root, XDG_DATA_HOME: data, LOCALAPPDATA: data, ...more };
  }

  /** The ref the workspace publishes `name` at. */
  ref(name: string): string {
    return `oci://${this.registry.host}/acme/${name}`;
  }

  /** Writes `telo-workspace.yaml`: the ecosystem's keys, and per-module `hubs` overrides. */
  marker(ecosystem: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): void {
    const telo = { registry: `oci://${this.registry.host}/acme`, ...ecosystem };
    const units = [
      `    - { path: modules/*, ecosystem: telo }`,
      ...Object.entries(overrides).map(
        ([name, settings]) => `    - { path: modules/${name}, ecosystem: { telo: { ".": ${JSON.stringify(settings)} } } }`,
      ),
    ];
    this.write("telo-workspace.yaml", `release:\n  ecosystems:\n    telo: ${JSON.stringify(telo)}\n  units:\n${units.join("\n")}\n`);
  }

  module(name: string, kind: "Library" | "Application" = "Library", version = "1.0.0"): string {
    const metadata = `metadata: { name: ${name.replace(/(^|-)(\w)/g, (_, __, c: string) => c.toUpperCase())}, version: ${version} }`;
    return this.write(`modules/${name}/telo.yaml`, `kind: Telo.${kind}\n${metadata}\n`);
  }

  /** Lists `version` as a tag of `name`'s repository. */
  async release(name: string, version = "1.0.0"): Promise<void> {
    const response = await fetch(`http://${this.registry.host}/v2/acme/${name}/manifests/${version}`, {
      method: "PUT",
      headers: { "content-type": "application/vnd.oci.image.manifest.v1+json" },
      body: JSON.stringify({ name, version }),
    });
    if (!response.ok) throw new Error(`the registry answered ${response.status}`);
  }

  write(relative: string, text: string): string {
    const file = path.join(this.root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  }
}
