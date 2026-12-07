import { describe, expect, it } from "vitest";

import {
  chooseDeployTelo,
  deployEnvironments,
  deployMarkerEdit,
  readDeployBlock,
  slugOf,
  writeDeployMarker,
} from "../deploy-block";

const LOCAL = "http://127.0.0.1:7600";
const ORG = "https://telo.apps.example.com";

describe("the marker's deploy block", () => {
  it("lists the default stage and every stage the marker maps, each with where it goes", () => {
    const { settings } = readDeployBlock(`deploy:
  controlPlane: ${LOCAL}
  project: prj_3Hs8Kd2q
  stages:
    production:
      controlPlane: ${ORG}
      project: prj_7Qk2Ab3x
`);
    expect(deployEnvironments(settings, ["staging"])).toEqual([
      { stage: null, controlPlane: LOCAL, project: "prj_3Hs8Kd2q", mapped: false },
      { stage: "production", controlPlane: ORG, project: "prj_7Qk2Ab3x", mapped: true },
      { stage: "staging", controlPlane: LOCAL, project: "prj_3Hs8Kd2q", mapped: false },
    ]);
  });

  it("reads a marker with no deploy block as none, and a broken one as a problem", () => {
    expect(readDeployBlock(null).settings).toBeUndefined();
    expect(readDeployBlock("release: {}\n").settings).toBeUndefined();
    expect(readDeployBlock("deploy: 3\n").problems).toHaveLength(1);
  });
});

describe("what a first deploy writes", () => {
  it("writes the block when there is none, then a production stage on another control plane, as the plan shows", () => {
    const first = deployMarkerEdit(undefined, { controlPlane: LOCAL, stage: null }, "prj_3Hs8Kd2q")!;
    const written = writeDeployMarker(null, first);
    expect(written).toBe(`deploy:\n  controlPlane: ${LOCAL}\n  project: prj_3Hs8Kd2q\n`);

    const second = deployMarkerEdit(readDeployBlock(written).settings, { controlPlane: ORG, stage: "production" }, "prj_7Qk2Ab3x")!;
    expect(writeDeployMarker(written, second)).toBe(
      `${written}  stages:\n    production:\n      controlPlane: ${ORG}\n      project: prj_7Qk2Ab3x\n`,
    );
  });

  it("writes nothing where the marker already sends the stage to a project, and only the project where it names none", () => {
    const settings = readDeployBlock(`deploy:\n  controlPlane: ${LOCAL}\n  project: prj_3Hs8Kd2q\n`).settings;
    expect(deployMarkerEdit(settings, { controlPlane: LOCAL, stage: "staging" }, "prj_3Hs8Kd2q")).toBeNull();
    const bare = readDeployBlock(`deploy:\n  controlPlane: ${LOCAL}\n`).settings;
    expect(deployMarkerEdit(bare, { controlPlane: LOCAL, stage: null }, "prj_new1")).toEqual({ deploy: { project: "prj_new1" } });
    expect(() => deployMarkerEdit(settings, { controlPlane: ORG, stage: null }, "prj_x1")).toThrow(/name a stage/);
  });
});

describe("naming", () => {
  it("makes a slug of an application's name", () => {
    expect(slugOf("OrderService")).toBe("order-service");
    expect(slugOf("***")).toBe("app");
  });

  it("takes the marker's telo before the version the module is edited against, and only a release of the latter", () => {
    const telo = readDeployBlock("telo: 0.150.0\n").telo;
    expect(chooseDeployTelo(telo, "api", "0.151.0")).toEqual({ version: "0.150.0", source: "telo.version" });
    expect(chooseDeployTelo(undefined, "api", "0.151.0")).toEqual({ version: "0.151.0", source: "the version edited against" });
    expect(chooseDeployTelo(undefined, "api", "0.151.0+unreleased")).toBeNull();
  });
});
