import { describe, expect, it } from "vitest";
import { requestNamed, requestUrl } from "../src/index.js";
import { TenRequestHost } from "../src/fixture-host/index.js";
import { fullHost } from "./full-host.js";
import { read } from "./vectors.js";

const address = "https://telo.example.com";
const at = (value: any, pointer: string): unknown => pointer.split("/").slice(1).reduce((node, name) => node?.[name], value);

describe("scenarios.json", () => {
  it.each(read("conformance/scenarios.json").map((scenario: any) => [scenario.name, scenario]) as [string, any][])("%s", async (_, { features, steps }: any) => {
    const host = features ? fullHost(address, features) : new TenRequestHost({ address, stages: ["production", "staging"] });
    const [environment, other] = [...host.environments.values()];
    const saved: Record<string, unknown> = { environment: environment!.id, other: other!.id, app: environment!.appId, project: environment!.projectId };
    const fill = (value: any): any => JSON.parse(JSON.stringify(value ?? {}).replace(/\$(\w+)/g, (_all, name) => String(saved[name])));
    for (const step of steps) {
      const response = await host.handle(
        new Request(requestUrl(`${address}/deploy/v1`, step.request, fill(step.parameters)), {
          method: requestNamed(step.request).method,
          headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json", ...fill(step.headers) },
          body: step.body === undefined ? undefined : JSON.stringify(fill(step.body)),
        }),
      );
      const body: any = await response.json();
      expect([response.status, response.status < 400 ? undefined : body.code]).toEqual([step.expect.status, step.expect.code]);
      for (const [pointer, value] of Object.entries({ ...step.expect.body, ...step.expect.problem })) expect(at(body, pointer)).toEqual(fill({ value }).value);
      for (const [pointer, value] of Object.entries(step.expect.not ?? {})) expect(at(body, pointer)).not.toEqual(fill({ value }).value);
      if (step.expect.count !== undefined) expect(body.items).toHaveLength(step.expect.count);
      for (const [name, pointer] of Object.entries(step.save ?? {})) saved[name] = at(body, pointer as string);
    }
  });
});
