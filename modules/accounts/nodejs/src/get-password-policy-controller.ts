import { realmOperation } from "./realm-operation.js";

/** Accounts.GetPasswordPolicy — what the realm asks of a new password. */
export const create = realmOperation("GetPasswordPolicy", [], async ({ realm }) => {
  const { minLength, requiredCharacters } = realm.passwords.policy;
  return { minLength, requiredCharacters: [...requiredCharacters] };
});

export function register(): void {}
