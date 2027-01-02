import { randomBytes } from "node:crypto";
import { InvokeError, type InvokeContext } from "@telorun/sdk";
import { failedWith } from "./dispatched-failure.js";
import { refusedInput, type RefusedInput } from "./refused-input.js";

/** The kinds of character a policy may ask for, in the order they are judged and reported. */
const CHARACTER_CLASSES = [
  { name: "letter", pattern: "\\p{L}", called: "letter" },
  { name: "uppercase", pattern: "\\p{Lu}", called: "uppercase letter" },
  { name: "lowercase", pattern: "\\p{Ll}", called: "lowercase letter" },
  { name: "digit", pattern: "\\p{Nd}", called: "digit" },
  { name: "symbol", pattern: "[^\\p{L}\\p{M}\\p{Nd}]", called: "symbol" },
] as const;

export type CharacterClass = (typeof CHARACTER_CLASSES)[number]["name"];

/** What a realm asks of a new password, as `Accounts.PasswordPolicy` has it. */
export interface PasswordPolicy {
  readonly minLength: number;
  readonly requiredCharacters: readonly CharacterClass[];
}

export type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/** The caller a password check accepts, as `Auth.Principal` has it. */
export interface Principal {
  readonly subject: string;
  readonly [member: string]: unknown;
}

export type Verdict =
  | { readonly principal: Principal }
  | { readonly refused: true; readonly reason: "unknown" | "mismatch" | "disabled" | "throttled" };

/** A realm's passwords: its one hasher, its check within the budget, and its password policy. */
export class Passwords {
  constructor(
    private readonly describe: string,
    private readonly hasher: Dispatch,
    private readonly check: Dispatch,
    readonly policy: PasswordPolicy,
  ) {}

  /**
   * Every rule of the policy a new password breaks, the length first, counted in
   * characters as a schema counts them. Neither finding holds the password.
   */
  refuseNew(pointer: string, password: string): readonly RefusedInput[] {
    const { minLength, requiredCharacters } = this.policy;
    const refused: RefusedInput[] = [];
    if ([...password].length < minLength) {
      refused.push(refusedInput(pointer, "minLength", { limit: minLength }, `has fewer than ${minLength} characters`));
    }
    for (const { name, pattern, called } of CHARACTER_CLASSES) {
      if (requiredCharacters.includes(name) && !new RegExp(pattern, "u").test(password)) {
        refused.push(refusedInput(pointer, "pattern", { pattern }, `has no ${called}`));
      }
    }
    return refused;
  }

  async hash(password: string, invokeCtx?: InvokeContext): Promise<string> {
    const answer = (await this.hasher({ op: "hash", password }, invokeCtx)) as { hash: string };
    return answer.hash;
  }

  /** Whether a password is the one behind a stored hash; one the hasher cannot take is not. */
  async matches(password: string, hash: string | null, invokeCtx?: InvokeContext): Promise<boolean> {
    if (hash === null || password === "") return false;
    try {
      return ((await this.hasher({ op: "verify", password, hash }, invokeCtx)) as { valid: boolean }).valid;
    } catch (err) {
      if (failedWith(err, "ERR_PASSWORD_TOO_LONG")) return false;
      throw err;
    }
  }

  /** Judges a typed password within the budget; one the hasher cannot take, or none at all, is a wrong one and is counted as such. */
  async judge(identifier: string, password: string, invokeCtx?: InvokeContext): Promise<Verdict> {
    // No hash takes an empty password, so a guess nobody made stands in for it.
    const typed = password === "" ? randomBytes(24).toString("base64url") : password;
    try {
      return (await this.check({ identifier, password: typed }, invokeCtx)) as Verdict;
    } catch (err) {
      if (failedWith(err, "ERR_PASSWORD_TOO_LONG")) return { refused: true, reason: "mismatch" };
      // The check looks only into the realm's own store, so its lookup failing is that store failing.
      if (failedWith(err, "ERR_IDENTITY_LOOKUP_UNAVAILABLE")) {
        throw new InvokeError(
          "ERR_IDENTITY_STORE_UNAVAILABLE",
          `${this.describe}: the user store failed while a password was checked`,
          undefined,
          { cause: err },
        );
      }
      throw err;
    }
  }
}
