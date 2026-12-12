import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoadedGraph } from "@telorun/analyzer";
import {
  computeAnalysisSignature,
  hasAnalysisStamp,
  writeAnalysisStamp,
} from "../src/manifest-sources/analysis-stamp.js";

/**
 * One verdict per signature, a content entry of the shared cache.
 *
 * A layout holding one verdict per file location loses verdicts whenever two
 * kernels sharing a cache root record different ones there — A stamps, B misses
 * and overwrites, forever: a permanent 100% miss that reports nothing and simply
 * makes every boot slower. Named by the signature, verdicts sit side by side.
 */

let analysisDir: string;

beforeEach(async () => {
  analysisDir = path.join(
    await fs.mkdtemp(path.join(os.tmpdir(), "telo-stamp-")),
    "analysis",
  );
});

afterEach(async () => {
  await fs.rm(path.dirname(analysisDir), { recursive: true, force: true });
});

describe("analysis stamp", () => {
  it("keeps one verdict when another is recorded", async () => {
    await writeAnalysisStamp("sig-a", analysisDir);
    await writeAnalysisStamp("sig-b", analysisDir);

    expect(await hasAnalysisStamp("sig-a", analysisDir)).toBe(true);
    expect(await hasAnalysisStamp("sig-b", analysisDir)).toBe(true);
    expect((await fs.readdir(analysisDir)).sort()).toEqual(["sig-a", "sig-b"]);
  });

  it("misses a signature never recorded, whatever else the directory holds", async () => {
    await writeAnalysisStamp("sig-a", analysisDir);
    // An entry-keyed stamp of an earlier kernel, and the pre-workspace-anchor file.
    await fs.writeFile(path.join(analysisDir, "0123abcd.json"), JSON.stringify({ version: 1, signature: "sig-b" }));
    await fs.writeFile(path.join(path.dirname(analysisDir), ".validated.json"), JSON.stringify({ version: 1, signature: "sig-b" }));

    expect(await hasAnalysisStamp("sig-b", analysisDir)).toBe(false);
  });

  describe("a packaged application's signature", () => {
    // A payload is unpacked at a digest-keyed path that has nothing to do with
    // where it was built, so the ordinary identity — each file's absolute source
    // URL — moves and every start re-runs the whole validation walk, silently.
    const graph = (root: string, body = "kind: Telo.Application\n"): LoadedGraph =>
      ({
        modules: new Map([
          [
            "app",
            {
              owner: { source: `${root}/telo.yaml`, text: body },
              partials: [{ source: `${root}/lib/telo.yaml`, text: "kind: Telo.Library\n" }],
            },
          ],
          [
            "console",
            {
              owner: {
                source: "/some/cache/manifests/oci/ghcr.io/telorun/console/1.0.0/telo.yaml",
                requestedUrl: "oci://ghcr.io/telorun/console@1.0.0#sha256-abc",
                text: "kind: Telo.Library\n",
              },
              partials: [],
            },
          ],
        ]),
      }) as unknown as LoadedGraph;

    const BUILT = "/build/app";
    const UNPACKED = "/home/u/.cache/telo/apps/App-abc/app";

    it("survives relocation, so the verdict is hit where the payload is unpacked", () => {
      expect(computeAnalysisSignature(graph(BUILT))).not.toBe(
        computeAnalysisSignature(graph(UNPACKED)),
      );
      expect(
        computeAnalysisSignature(graph(BUILT), {
          appKey: "payload-key",
          entryUrl: `${BUILT}/telo.yaml`,
        }),
      ).toBe(
        computeAnalysisSignature(graph(UNPACKED), {
          appKey: "payload-key",
          entryUrl: `${UNPACKED}/telo.yaml`,
        }),
      );
    });

    it("still covers file CONTENT, so an edited tree does not hit a stamp", () => {
      // The verdict is about the files the kernel actually loaded. Keyed on the
      // payload alone it would be a verdict about the PAYLOAD while the load is
      // from an unpacked TREE — and a tree truncated by a full disk or
      // half-restored from a backup would boot a manifest nothing validated.
      const key = { appKey: "payload-key", entryUrl: `${UNPACKED}/telo.yaml` };
      const clean = computeAnalysisSignature(graph(UNPACKED), key);
      const edited = computeAnalysisSignature(
        graph(UNPACKED, "kind: Telo.Application\n# edited after unpacking\n"),
        key,
      );
      expect(edited).not.toBe(clean);
    });

    it("is a verdict about one payload, not any payload", () => {
      const entryUrl = `${UNPACKED}/telo.yaml`;
      expect(computeAnalysisSignature(graph(UNPACKED), { appKey: "a", entryUrl })).not.toBe(
        computeAnalysisSignature(graph(UNPACKED), { appKey: "b", entryUrl }),
      );
    });
  });

  it("covers a child application's files, which the parent's verdict is checked against", () => {
    const withChild = (childText: string): LoadedGraph =>
      ({
        modules: new Map([["app", { owner: { source: "/ws/telo.yaml", text: "kind: Telo.Application\n" }, partials: [] }]]),
        applicationSources: new Map([
          [
            "/ws/telo.yaml",
            new Map([
              [
                "./child/telo.yaml",
                {
                  graph: {
                    modules: new Map([
                      ["child", { owner: { source: "/ws/child/telo.yaml", text: childText }, partials: [] }],
                    ]),
                  },
                },
              ],
            ]),
          ],
        ]),
      }) as unknown as LoadedGraph;
    expect(computeAnalysisSignature(withChild("kind: Telo.Application\n"))).not.toBe(
      computeAnalysisSignature(withChild("kind: Telo.Application\n# a variable renamed\n")),
    );
  });
});
