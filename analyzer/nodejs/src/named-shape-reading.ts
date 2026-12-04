/**
 * A declaration as a read ACROSS A REFERENCE sees it: a named shape with its
 * `extends` parents folded into its `schema` — the shape it IS, by the fold the
 * kernel's type controller registers it with — a derived shape with the shape
 * its kind's root synthesizes as its `schema`, and every other declaration as
 * written. A rule's `resolve:` and a template forward crossing a reference read
 * through it, on both halves, so `self.model.schema` and `this.model.schema`
 * hold the inherited properties wherever they are read, whether or not the shape
 * has been created.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { DeclarationRequests } from "./declaration-requests.js";
import { declaredShapeOf } from "./derived-shape.js";
import { isTypeKind, resolveTypeFieldToSchema } from "./validate-cel-context.js";

/** The reading over `requests`, the declarations a parent resolves against.
 *  A declaration with nothing to fold is returned by identity; a folded one is
 *  built once per declaration. `module` is the one an inline declaration — no
 *  metadata of its own — is written in, its kind and references read there. */
export function namedShapeReading(
  requests: DeclarationRequests,
): <T extends ResourceManifest | Record<string, any>>(declaration: T, module?: string) => T {
  const folded = new WeakMap<object, object>();
  const foldedInline = new WeakMap<object, Map<string, object>>();
  return <T extends ResourceManifest | Record<string, any>>(declaration: T, module?: string): T => {
    const shape = declaration as { kind?: unknown; schema?: unknown; extends?: unknown; metadata?: unknown };
    const derived = shape.schema === undefined;
    const inline = module !== undefined && shape.metadata === undefined;
    if (!shape.extends && !derived) return declaration;
    // An inline derived shape's kind is read by the derived-shape reader, in `module`.
    if (!(inline && derived) && !isTypeKind(shape.kind, requests)) return declaration;
    let byModule: Map<string, object> | undefined;
    if (inline && !(byModule = foldedInline.get(declaration))) foldedInline.set(declaration, (byModule = new Map()));
    let view = inline ? byModule!.get(module) : folded.get(declaration);
    if (!view) {
      const read = (inline ? { ...declaration, metadata: { module } } : declaration) as Record<string, any>;
      const own = declaredShapeOf(read, requests);
      const schema = own && shape.extends
        ? resolveTypeFieldToSchema({ schema: own, extends: shape.extends }, requests, read)
        : own;
      view = schema ? { ...declaration, schema } : declaration;
      if (inline) byModule!.set(module, view);
      else folded.set(declaration, view);
    }
    return view as T;
  };
}
