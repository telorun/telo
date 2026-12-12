import { describe, expect, it } from "vitest";
import { MutationRunner, type CallEnvironment, type MutationCallSpec } from "../src/browser/mutation-call.js";
import { formatOwn } from "../src/browser/texts.js";
import { uiTexts } from "./ui-texts.js";

const texts = uiTexts();
const call = {
  mutation: {
    id: "tick",
    schema: { type: "object", properties: { done: { type: "boolean" } } },
    method: "PATCH",
    url: { path: { value: "/api/tasks/7" }, pathParams: {}, queryParams: {} },
    consumed: [],
    invalidates: [],
  },
  onSuccess: [],
} as unknown as Pick<MutationCallSpec, "mutation" | "onSuccess" | "result">;

describe("a held write whose record fails at its turn", () => {
  it("sends nothing and drops nothing: the write behind it is sent", async () => {
    const requests: string[] = [];
    const answers: ((response: Response) => void)[] = [];
    // Resolves once the nth request is made.
    const made = [0, 1].map(() => {
      let reach!: () => void;
      return { reached: new Promise<void>((resolve) => (reach = resolve)), reach };
    });
    const env = {
      host: {
        fetch: (target: string, init: RequestInit) => {
          requests.push(`${init.method} ${target} ${String(init.body)}`);
          made[requests.length - 1].reach();
          return new Promise<Response>((resolve) => answers.push(resolve));
        },
      },
      prefix: "",
      say: (key: string, values?: Record<string, never>) => formatOwn(texts, key, values),
      destinations: {},
      naming: "tick",
    } as unknown as CallEnvironment;
    const runner = new MutationRunner();
    const first = runner.send(call, { done: true }, env);
    const held = runner.send(call, { done: true }, env, () => ({ done: "not a boolean" }));
    const behind = runner.send(call, { done: false }, env);
    await made[0].reached;
    answers[0](new Response(null, { status: 204 }));
    await made[1].reached;
    answers[1](new Response(null, { status: 204 }));
    const outcomes = await Promise.all([first, held, behind]);
    expect([requests, outcomes.map((outcome) => (outcome.ok ? "ok" : outcome.error.code))]).toEqual([
      ['PATCH /api/tasks/7 {"done":true}', 'PATCH /api/tasks/7 {"done":false}'],
      ["ok", "ERR_UI_MUTATION_INPUT_INVALID", "ok"],
    ]);
  });
});
