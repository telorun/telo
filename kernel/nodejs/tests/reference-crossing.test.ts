import { resolvedReference } from "@telorun/analyzer";
import type { ResourceInstance, ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { bindReferenceScope, recordDeclarationScope } from "../src/declaration-scope.js";
import { recordOutermostDeclaration } from "../src/instance-declaration.js";
import { crossReferences, crossedInstance, type ReferenceScope } from "../src/reference-crossing.js";
import { handleOfInstance, mintResourceHandle } from "../src/resource-handle.js";

/**
 * A zone key pointer `/store/connection` written on a library template's body
 * entry, walked through an application-declared store to its connection, ends
 * at the connection's handle — whichever shape the store slot holds.
 */

class Live {}

/** A context resolving its own names and, through `imports`, other modules'. */
function scope(
  declarations: Record<string, ResourceManifest>,
  instances: Record<string, ResourceInstance>,
  imports: Record<string, ReferenceScope> = {},
): ReferenceScope {
  const self: ReferenceScope = {
    resolveDeclaredManifest: (name, alias) =>
      alias && alias !== "Self" ? imports[alias]?.resolveDeclaredManifest?.(name) : declarations[name],
    injectionInstance: (name, alias) =>
      alias && alias !== "Self" ? imports[alias]?.injectionInstance(name) : instances[name],
    injectionPending: () => false,
    declaredBeyondReach: () => false,
  };
  for (const declaration of Object.values(declarations)) recordDeclarationScope(declaration, self);
  return self;
}

function live(kind: string, name: string, declaration?: ResourceManifest): ResourceInstance {
  const instance = new Live() as unknown as ResourceInstance;
  mintResourceHandle(instance as object, kind, name);
  if (declaration) recordOutermostDeclaration(instance as object, declaration);
  return instance;
}

const read = (declaration: ResourceManifest) => declaration;
const KEY = ["store", "connection"];

function application() {
  const db = live("Acme.Connection", "db");
  const store: ResourceManifest = {
    kind: "Acme.Store",
    metadata: { name: "store" },
    connection: resolvedReference("Acme.Connection", "db"),
  } as ResourceManifest;
  const app = scope({ store }, { db, store: live("Acme.Store", "store", store) });
  return { db, store, app };
}

describe("reference crossing — a zone key through an application's store", () => {
  it("continues past a live instance in its outermost declaration", () => {
    const { db, app } = application();
    const storeInstance = app.injectionInstance("store")!;
    const library = scope({}, {});
    const entry = { kind: "Acme.Sweeper", metadata: { name: "sweeper" }, store: storeInstance };

    const crossed = crossReferences(entry, KEY, library, read, entry);
    expect(handleOfInstance(crossedInstance(crossed!, library) as object)).toBe(handleOfInstance(db as object));
  });

  it("continues past a never-injected reference handed on bound to the scope that wrote it", () => {
    const { db, app } = application();
    const library = scope({}, {});
    const reference = resolvedReference("Acme.Store", "store");
    bindReferenceScope(reference, app);
    const entry = { kind: "Acme.Sweeper", metadata: { name: "sweeper" }, store: reference };

    const crossed = crossReferences(entry, KEY, library, read, entry);
    expect(handleOfInstance(crossedInstance(crossed!, library) as object)).toBe(handleOfInstance(db as object));
  });

  it("resolves a hop written through `<Alias>.<name>` in the writer's imports", () => {
    const { db, app } = application();
    const entry: ResourceManifest = {
      kind: "Acme.Sweeper",
      metadata: { name: "sweeper" },
      store: resolvedReference("Acme.Store", "store", "App"),
    } as ResourceManifest;
    const library = scope({ sweeper: entry }, {}, { App: app });

    const crossed = crossReferences(entry, KEY, library, read, entry);
    expect(handleOfInstance(crossedInstance(crossed!, library) as object)).toBe(handleOfInstance(db as object));
  });
});
