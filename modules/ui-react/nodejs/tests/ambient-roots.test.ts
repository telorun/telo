import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setClockSource, setLocale } from "../src/browser/ambient-roots.js";
import { evaluate } from "../src/browser/delegated.js";
import { expressionOf, rootsOf } from "./delegated-support.js";

const value = (source: string) => evaluate(expressionOf(source), rootsOf());

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => {
  vi.restoreAllMocks();
  setClockSource(() => Date.now());
});

describe("the roots the renderer holds itself", () => {
  it("reads `clock.now` as one whole second of the page's clock, and the date in the viewer's zone from `locale`", () => {
    setLocale({ lang: "de", timeZone: "Asia/Tokyo" });
    setClockSource(() => Date.parse("2026-11-05T23:30:45.678Z"));
    expect(value("clock.now")).toEqual({ kind: "value", value: "2026-11-05T23:30:45Z" });
    expect(value("dateIn(clock.now, locale.timeZone)")).toEqual({ kind: "value", value: "2026-11-06" });
    expect(value("locale.lang")).toEqual({ kind: "value", value: "de" });
  });
});

describe("the libraries `Ui.Renderer` supplies", () => {
  it("binds `base64` and `json`", () => {
    expect(value("base64Encode('héllo')")).toEqual({ kind: "value", value: "aMOpbGxv" });
    expect(value("base64Decode('aMOpbGxv')")).toEqual({ kind: "value", value: "héllo" });
    expect(value("json({'a': 1, 'b': [true, null]})")).toEqual({ kind: "value", value: '{"a":1,"b":[true,null]}' });
  });

  it("leaves a function of a library it does not supply unknown", () => {
    expect(value("sha256('x')")).toMatchObject({ kind: "failure" });
    expect(value("uuidv4()")).toMatchObject({ kind: "failure" });
  });
});
