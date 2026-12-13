import { describe, expect, it } from "vitest";
import {
  bindingNameError,
  bindingChips,
  freshBindingName,
  withBinding,
  withoutBinding,
} from "./module-declarations";

describe("binding blocks", () => {
  const fields = {
    variables: {
      dbConnection: { env: "DB_CONNECTION", type: "string" },
      trackLoop: { env: "TRACK_LOOP", type: "boolean" },
    },
  };

  it("lists entries with the env var they bind", () => {
    expect(bindingChips(fields, "variables")).toEqual([
      { name: "dbConnection", detail: "DB_CONNECTION" },
      { name: "trackLoop", detail: "TRACK_LOOP" },
    ]);
  });

  it("shows no detail where nothing is bound — a library's variables bind nothing", () => {
    expect(bindingChips({ variables: { region: { type: "string" } } }, "variables")).toEqual([
      { name: "region" },
    ]);
  });

  it("reads an absent block as empty rather than throwing", () => {
    expect(bindingChips({}, "ports")).toEqual([]);
    expect(bindingChips({ ports: "nonsense" }, "ports")).toEqual([]);
  });

  it("numbers a fresh name off the ones already taken", () => {
    expect(freshBindingName(fields, "variables", "newVariable")).toBe("newVariable");
    expect(freshBindingName({ variables: { newVariable: {} } }, "variables", "newVariable")).toBe(
      "newVariable2",
    );
    expect(
      freshBindingName({ variables: { newVariable: {}, newVariable2: {} } }, "variables", "newVariable"),
    ).toBe("newVariable3");
  });

  it("adds an entry carrying only what its schema requires", () => {
    expect(withBinding({}, "variables", "region", true).variables).toEqual({
      region: { env: "", type: "string" },
    });
    // A library binds no host env, so there is no `env` to write.
    expect(withBinding({}, "variables", "region", false).variables).toEqual({
      region: { type: "string" },
    });
    // A port's value is implicitly an integer — no `type:` to declare.
    expect(withBinding({}, "ports", "http", true).ports).toEqual({
      http: { env: "PORT", protocol: "http", default: 8080 },
    });
  });

  it("derives a further port's env from its key and takes the next free number", () => {
    const first = withBinding({}, "ports", "http", true);
    expect(withBinding(first, "ports", "adminApi", true).ports).toEqual({
      http: { env: "PORT", protocol: "http", default: 8080 },
      adminApi: { env: "ADMIN_API_PORT", protocol: "http", default: 8081 },
    });
    // PORT is taken, so a second `http`-named port reads the longer form.
    expect(
      withBinding(
        { variables: { p: { env: "PORT", type: "integer" } }, secrets: { s: { env: "HTTP_PORT", type: "string" } } },
        "ports",
        "http",
        true,
      ).ports,
    ).toEqual({ http: { env: "HTTP_PORT_2", protocol: "http", default: 8080 } });
    expect(withBinding(first, "ports", "http2", true).ports).toMatchObject({
      http2: { env: "HTTP2_PORT", protocol: "http", default: 8081 },
    });
  });

  it("rejects a name no CEL expression could read", () => {
    // `db-connection` parses as subtraction, `in` is a keyword — the analyzer's
    // rule, not a pattern restated here.
    expect(bindingNameError(fields, "variables", "dbConnection", "db-connection")).toBeDefined();
    expect(bindingNameError(fields, "variables", "dbConnection", "in")).toBeDefined();
    expect(bindingNameError(fields, "variables", "dbConnection", "")).toBeDefined();
  });

  it("rejects a name already taken, and allows a no-op", () => {
    expect(bindingNameError(fields, "variables", "dbConnection", "trackLoop")).toBeDefined();
    expect(bindingNameError(fields, "variables", "dbConnection", "dbConnection")).toBeUndefined();
  });

  it("allows a PascalCase name — that tier is a warning in telo check too", () => {
    expect(bindingNameError(fields, "variables", "dbConnection", "DbConnection")).toBeUndefined();
  });

  it("removes an entry without disturbing its siblings", () => {
    expect(withoutBinding(fields, "variables", "trackLoop").variables).toEqual({
      dbConnection: { env: "DB_CONNECTION", type: "string" },
    });
  });

  it("drops the block with its last entry rather than leaving a null key", () => {
    // Left as `{}`, the diff deletes only the last child and the key survives
    // with no value — which reparses as `null`, not as an empty map.
    const one = { variables: { only: { env: "X", type: "string" } } };
    expect(withoutBinding(one, "variables", "only")).toEqual({});
    expect("variables" in withoutBinding(one, "variables", "only")).toBe(false);
  });
});
