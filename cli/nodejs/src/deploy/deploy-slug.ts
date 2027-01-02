import { violations } from "@telorun/deploy-protocol";

/** A slug from a name: `OrderService` is `order-service`. Empty where the name gives none. */
export function slugOf(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
}

/** Whether `text` is a slug by the deploy protocol's rule. */
export function isSlug(text: string): boolean {
  return violations("Slug", text).length === 0;
}
