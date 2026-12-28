import { getRefIdentity, refSentinelTarget, RuntimeError, type ResourceContext } from "@telorun/sdk";
import type { AddressSpec } from "./address-expansion.js";
import { qualifiedName } from "./declared-names.js";
import type { Binding } from "./row-binding.js";

/** An address as its author wrote it: a literal, or a path with its parameters.
 *  A delegated member arrives as a binding; `path` may also be a page. */
export type AddressConfig =
  | string
  | {
      path: unknown;
      pathParams?: Record<string, Binding> | null;
      queryParams?: Record<string, Binding> | null;
    };

const isBinding = (value: unknown): value is Binding => {
  const candidate = value as Record<string, unknown> | null;
  if (candidate === null || typeof candidate !== "object") return false;
  return ["value", "expression", "map", "list"].some((key) => key in candidate);
};

type Reference = { name: string; alias?: string };

/** What a written page reference names: a resolved reference, a `!ref` sentinel, or a declaration's identity. */
export function referenceOf(value: unknown): Reference | undefined {
  const written = value as { __ref?: unknown; name?: unknown; alias?: unknown } | null;
  if (written && typeof written === "object" && written.__ref === true && typeof written.name === "string") {
    return { name: written.name, ...(typeof written.alias === "string" ? { alias: written.alias } : {}) };
  }
  const sentinel = refSentinelTarget(value);
  if (sentinel) return sentinel;
  const identity = written && typeof written === "object" ? getRefIdentity(written as object) : undefined;
  return identity ? { name: identity.name } : undefined;
}

/** A page as its declaration says: its path relative to its router, its title as written, and its handle. */
export interface DeclaredPage {
  path: string;
  title?: unknown;
  /** Equal for every reference to the same declaration, and for the live page created from it. */
  handle: string;
  /** What a refusal names: `Kind/name`. */
  name: string;
  /** `<Module>.<name>`. */
  page?: string;
}

/** What a link by reference is held as until the application delivers the document. */
export interface DeclarationLink {
  declaration: string;
  name?: string;
  /** Whether it names a page or a router, which a refusal says. */
  of?: "page" | "router";
  /** The declaration's `<Module>.<name>`, by which an answer read after the page is delivered names it. */
  page?: string;
}

interface DeclaredTarget {
  manifest: { path?: unknown; title?: unknown; kind?: unknown; metadata?: { name?: unknown; module?: unknown } };
  handle: string;
  name: string;
}

/** The declaration a reference names, with its handle: a target is named, never held, so a page may place a link to itself and two pages may name each other. */
function declaredTarget(value: unknown, ctx: ResourceContext, where: string): DeclaredTarget {
  const reference = referenceOf(value);
  const lookup = ctx.resolveDeclaredManifest?.bind(ctx);
  const handleOf = ctx.declarationHandle?.bind(ctx);
  if (!lookup || !handleOf) {
    throw new RuntimeError(
      "ERR_CONTROLLER_HOST_INCOMPATIBLE",
      `${where}: this host cannot read declarations, which resolving a page or router reference needs.`,
    );
  }
  const manifest = reference && (lookup(reference.name, reference.alias) as DeclaredTarget["manifest"] | undefined);
  if (!manifest) {
    throw new RuntimeError("ERR_REF_UNRESOLVED", `${where}: '${reference?.name ?? "the value"}' names no declaration. Point it at a Ui.Page or a Ui.Router.`);
  }
  const written = typeof manifest.metadata?.name === "string" ? manifest.metadata.name : reference.name;
  return { manifest, handle: handleOf(manifest), name: `${String(manifest.kind ?? "")}/${written}` };
}

/** The page a reference names, read from its declaration. */
export function declaredPage(value: unknown, ctx: ResourceContext, where: string): DeclaredPage {
  const { manifest, handle, name } = declaredTarget(value, ctx, where);
  if (typeof manifest.path !== "string") {
    throw new RuntimeError("ERR_REF_UNRESOLVED", `${where}: '${name}' is no page: it has no 'path'. Point it at a Ui.Page.`);
  }
  const page = qualifiedName(manifest);
  return { path: manifest.path, ...(manifest.title == null ? {} : { title: manifest.title }), handle, name, ...(page === undefined ? {} : { page }) };
}

/**
 * An address or request target as a renderer receives it, every member present:
 * a literal string a literal path, a page or router reference the declaration
 * the application replaces with the address it serves it at, a chain data, and
 * the parameter maps empty when omitted.
 */
export function addressSpec(address: AddressConfig, ctx: ResourceContext, where: string): AddressSpec {
  if (typeof address === "string") return { path: { value: address }, pathParams: {}, queryParams: {} };
  const reference = referenceOf(address.path) ? address.path : (address.path as { value?: unknown } | null)?.value;
  let path: Binding | DeclarationLink;
  if (referenceOf(reference)) {
    const { manifest, handle, name } = declaredTarget(reference, ctx, where);
    const page = qualifiedName(manifest);
    path = { declaration: handle, name, of: typeof manifest.path === "string" ? "page" : "router", ...(page === undefined ? {} : { page }) };
  } else if (isBinding(address.path)) path = address.path;
  else path = { value: address.path };
  return { path, pathParams: { ...(address.pathParams ?? {}) }, queryParams: { ...(address.queryParams ?? {}) } } as AddressSpec;
}
