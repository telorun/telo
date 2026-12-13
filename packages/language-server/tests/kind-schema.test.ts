import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FIXTURES, HarnessHost, canonical } from "./harness.js";

const OWNER = join(FIXTURES, "inherited-kinds", "telo.yaml");
const TEXT = readFileSync(OWNER, "utf8");

function revisions(host: HarnessHost): number[] {
  return host.notifications
    .filter((n) => n.method === "telo/viewModelChanged" && n.params.owner === canonical(OWNER))
    .map((n) => n.params.revision);
}

async function opened(): Promise<HarnessHost> {
  const host = new HarnessHost();
  await host.start();
  host.open(OWNER);
  await host.until(() => revisions(host).length > 0, "telo/viewModelChanged");
  return host;
}

const kindSchema = (host: HarnessHost, kind: string) =>
  host.request("telo/kindSchema", { owner: canonical(OWNER), kind });

async function digestOf(host: HarnessHost, kind: string): Promise<string> {
  const model = await host.request("telo/viewModel", { owner: canonical(OWNER) });
  return model.moduleGraph.kinds.find((k: { id: string }) => k.id === kind).schemaDigest;
}

async function edited(host: HarnessHost, text: string): Promise<void> {
  const seen = revisions(host).length;
  host.change(OWNER, text);
  await host.until(() => revisions(host).length > seen, "telo/viewModelChanged after the edit");
}

it("serves a merge-form child's schema with its parent's properties, under the model's digest", async () => {
  const host = await opened();
  const answer = await kindSchema(host, "Shop.Banner");
  expect(Object.keys(answer.schema.properties).sort()).toEqual(["size", "title"]);
  expect(answer.digest).toBe(await digestOf(host, "Shop.Banner"));
});

it("serves a base: child's schema with its own properties only", async () => {
  const host = await opened();
  expect(Object.keys((await kindSchema(host, "Shop.Gearbox")).schema.properties)).toEqual(["gear"]);
});

it("keeps a kind's digest across an edit leaving its schema alone, and moves it with its parent", async () => {
  const host = await opened();
  const before = await digestOf(host, "Shop.Banner");
  await edited(host, TEXT.replace("title: Welcome", "title: Hello"));
  expect(await digestOf(host, "Shop.Banner")).toBe(before);
  await edited(host, TEXT.replace("enum: [small, large]", "enum: [small, medium, large]"));
  expect(await digestOf(host, "Shop.Banner")).not.toBe(before);
});

it("serves what a new declaration of the kind is written with", async () => {
  const host = await opened();
  expect((await kindSchema(host, "Shop.Menu")).newDeclaration).toEqual({ items: [] });
});

it("lists a declarable built-in kind in the model and serves its schema and new declaration under its digest", async () => {
  const host = await opened();
  const model = await host.request("telo/viewModel", { owner: canonical(OWNER) });
  const listed = model.moduleGraph.kinds.find((k: { id: string }) => k.id === "Telo.Sequence");
  expect(listed).toMatchObject({ name: "Sequence", module: "Telo", own: false, builtin: true, capability: "Telo.Runnable" });
  const answer = await kindSchema(host, "Telo.Sequence");
  expect(answer.schema.properties.steps).toBeDefined();
  expect(answer.newDeclaration).toEqual({ steps: [] });
  expect(answer.digest).toBe(listed.schemaDigest);
});

it("answers null for a kind no module declares", async () => {
  const host = await opened();
  expect(await kindSchema(host, "Shop.Missing")).toBeNull();
});
