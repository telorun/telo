import { sha256Base64Url, sourceFailureOf, type ManifestRead } from "@telorun/analyzer";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InMemoryTransport, IN_MEMORY_SCHEME } from "../src/transports/in-memory-transport.js";
import { OciTransport } from "../src/transports/oci/oci-transport.js";
import { TransportRegistry } from "../src/transports/transport-registry.js";

/** The registry's sources share downloads (`kernel/specs/runtime-seam.md` §7). */

const TOOL = "kind: Telo.Library\nmetadata: { name: Tool, version: 1.0.0 }\n";
const pinOf = async (text: string) => `sha256-${await sha256Base64Url(new TextEncoder().encode(text))}`;

let registry: InMemoryRegistry;
/** Every download the readers' wrapper ran around, by ref. */
let downloads: string[];
let read: (ref: string) => Promise<ManifestRead>;
let tag: string;

beforeEach(async () => {
  registry = await startInMemoryRegistry();
  tag = `oci://${registry.host}/acme/tool@1.0.0`;
  downloads = [];
  const transports = new TransportRegistry([new OciTransport()]);
  // Each reader takes sources of its own, as each kernel and check does.
  read = (ref) =>
    transports
      .sources((url, download) => {
        downloads.push(url);
        return download();
      })
      .find((source) => source.supports(ref))!
      .read(ref);
});

afterEach(() => registry.close());

const publish = () => new OciTransport().publish(`oci://${registry.host}/acme/tool`, { manifest: TOOL, layers: [] });
const manifestRequests = () =>
  registry.requests.filter((r) => r.method === "GET" && r.path.includes("/manifests/")).length;

describe("reads through a transport registry's sources", () => {
  it("of one ref that overlap are one download, its artifact answered to each", async () => {
    const { digest } = await publish();
    const answers = await Promise.all([read(tag), read(tag)]);
    const expected = { text: TOOL, source: tag, artifact: { digest, path: "telo.yaml" } };
    expect(answers).toEqual([expected, expected]);
    expect(manifestRequests()).toBe(1);
    expect(downloads).toEqual([tag]);
  });

  it("of a pinned ref are answered by the first download from then on", async () => {
    await publish();
    const pinned = `${tag}#${await pinOf(TOOL)}`;
    expect(await read(pinned)).toEqual(await read(pinned));
    expect(manifestRequests()).toBe(1);
    expect(downloads).toEqual([pinned]);
  });

  it("of an unpinned tag ask the registry again once the first is done", async () => {
    await publish();
    await read(tag);
    await read(tag);
    expect(manifestRequests()).toBe(2);
  });

  it("ask again after a failure, which every overlapping reader gets", async () => {
    const pinned = `${tag}#${await pinOf(TOOL)}`;
    const failed = await Promise.allSettled([read(pinned), read(pinned)]);
    expect(failed.map((each) => sourceFailureOf((each as PromiseRejectedResult).reason)?.sourceFailure)).toEqual(["not-found", "not-found"]);
    expect(downloads).toEqual([pinned]);
    await publish();
    expect((await read(pinned)).text).toBe(TOOL);
  });

  it("keep at most 64 MiB of text, dropping what was asked for longest ago", async () => {
    const transport = new InMemoryTransport();
    const pinned: Record<string, string> = {};
    for (const name of ["a", "b", "c"]) {
      const manifest = `kind: Telo.Library\nmetadata: { name: ${name}, version: 1.0.0 }\n#${" ".repeat(30 * 1024 * 1024)}\n`;
      await transport.publish(`${IN_MEMORY_SCHEME}acme/${name}`, { manifest, layers: [] });
      pinned[name] = `${IN_MEMORY_SCHEME}acme/${name}@1.0.0#${await pinOf(manifest)}`;
    }
    const asked: string[] = [];
    const [source] = new TransportRegistry([transport]).sources((url, download) => {
      asked.push(url);
      return download();
    });
    // `a` is asked for again before `c` fills the bound, so `b` is what goes.
    for (const name of ["a", "b", "a", "c", "a", "b"]) await source!.read(pinned[name]!);
    expect(asked).toEqual([pinned.a, pinned.b, pinned.c, pinned.b]);
  });
});
