import { describe, expect, it } from "vitest";
import { Passwords, type CharacterClass } from "../src/passwords.js";

// The internal is judged directly: each class over each script is a matrix no manifest test states
// legibly, and judging a new password calls neither the hasher nor the check.
const unreached = async (): Promise<never> => {
  throw new Error("judging a new password reaches neither the hasher nor the check");
};

const judged = (minLength: number, requiredCharacters: readonly CharacterClass[], password: string) =>
  new Passwords("realm", unreached, unreached, { minLength, requiredCharacters }).refuseNew("/password", password);

const PATTERNS: Record<CharacterClass, string> = {
  letter: "\\p{L}",
  uppercase: "\\p{Lu}",
  lowercase: "\\p{Ll}",
  digit: "\\p{Nd}",
  symbol: "[^\\p{L}\\p{M}\\p{Nd}]",
};

describe("the password policy", () => {
  it.each<[CharacterClass, string[], string[]]>([
    ["letter", ["a", "Ж", "ش"], ["1", "٣", " ", "!"]],
    ["uppercase", ["A", "Ж"], ["a", "ж", "ش", "1"]],
    ["lowercase", ["a", "ж"], ["A", "Ж", "ش", "1"]],
    ["digit", ["7", "٣"], ["a", "Ⅻ", "²", " "]],
    // A combining mark belongs to its letter, so it is no symbol.
    ["symbol", [" ", "!", "€", "😀"], ["a", "Ж", "٣", "é", "e\u0301"]],
  ])("asks for a %s by what Unicode calls one", (required, accepted, refused) => {
    expect(accepted.filter((password) => judged(0, [required], password).length > 0)).toEqual([]);
    expect(refused.filter((password) => judged(0, [required], password).length === 0)).toEqual([]);
  });

  it("answers every broken rule, the length first and the classes in their order, none holding the password", () => {
    expect(judged(8, ["symbol", "digit", "lowercase", "uppercase", "letter"], "\u0301\u0301")).toEqual([
      {
        issue: { pointer: "/password", keyword: "minLength", params: { limit: 8 } },
        says: "/password has fewer than 8 characters",
      },
      ...(
        [
          ["letter", "letter"],
          ["uppercase", "uppercase letter"],
          ["lowercase", "lowercase letter"],
          ["digit", "digit"],
          ["symbol", "symbol"],
        ] as const
      ).map(([name, called]) => ({
        issue: { pointer: "/password", keyword: "pattern", params: { pattern: PATTERNS[name] } },
        says: `/password has no ${called}`,
      })),
    ]);
  });

  it("counts the length in code points", () => {
    expect(judged(8, [], "😀".repeat(8))).toEqual([]);
    expect(judged(8, [], "😀".repeat(7)).map((refused) => refused.issue.keyword)).toEqual(["minLength"]);
  });
});
