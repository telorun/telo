import { mintPublicId } from "./public-id.js";

/** A user's subject, `usr_…`. Never reused. */
export function mintSubject(): string {
  return mintPublicId("usr");
}
