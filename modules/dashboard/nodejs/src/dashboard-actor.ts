import type { Actor } from "./store-contract.js";

/** What a caller is known by, as `Auth.Principal` holds it; null is nobody signed in. */
export type Principal = (Readonly<Record<string, unknown>> & { subject: string; issuer: string | null; kind: "user" | "service" }) | null;

/** Who a caller is written down as. */
export function actorOf(principal: Principal): Actor | null {
  if (principal === null || principal.subject === "") return null;
  return { kind: principal.kind === "service" ? "system" : "user", issuer: principal.issuer ?? null, id: principal.subject };
}

/** Whether both are one known actor. Nobody is never the same as nobody, or every anonymous caller would own what one saved. */
export function sameActor(a: Actor | null, b: Actor | null): boolean {
  return a !== null && b !== null && a.kind === b.kind && a.issuer === b.issuer && a.id === b.id;
}
