/**
 * The context a CEL site is typed against, derived once per distinct context.
 *
 * A site's context is its regions merged over its module's kernel globals, whose
 * `resources` lists every declaration of the set; its derived forms — named
 * shapes inlined, fragments lifted, partial and nullable nodes marked — walk all
 * of it, so derived per site they cost the square of the resources. Each
 * derivation is keyed here by the content of what it reads, every node with the
 * place it was written (a finding placed through a derived node is placed where
 * that site's own node is), and computed on its first request.
 *
 * Browser-safe.
 */
import { reportKeyCost } from "./cel-site-judgements.js";
import { ContentKeys } from "./content-keys.js";
import { recordedPlaceOf } from "./schema-provenance.js";

export class SiteContexts {
  private readonly derived = new Map<string, unknown>();
  private readonly keys = new ContentKeys(recordedPlaceOf);

  /** What `derive` makes of `inputs`, derived on the first request for their content. */
  derive<T>(inputs: readonly unknown[], derive: () => T): T {
    const key = this.keys.keyOf(inputs);
    if (this.derived.has(key)) return this.derived.get(key) as T;
    const out = derive();
    this.derived.set(key, out);
    reportKeyCost({ kind: "context-derivation", content: key });
    return out;
  }
}
