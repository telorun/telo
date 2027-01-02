import { RuntimeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isRealm, type BlockName, type Realm, type RealmBlocks } from "./realm.js";

export interface OperationResource {
  metadata: { name: string };
  realm: unknown;
}

/** One call of an operation: the realm, the blocks its kind needs, and the operation's label for messages. */
export interface RealmCall<B extends BlockName> {
  readonly realm: Realm;
  readonly blocks: Pick<RealmBlocks, B>;
  readonly describe: string;
  readonly invokeCtx: InvokeContext | undefined;
}

/**
 * The controller of an operation over a realm: resolves the realm when the
 * resource is created, refuses one without the blocks the kind needs, and runs
 * the flow per call.
 */
export function realmOperation<B extends BlockName, Inputs>(
  kind: string,
  needs: readonly B[],
  flow: (call: RealmCall<B>, inputs: Inputs) => Promise<unknown>,
  /** What a kind needs beyond whole blocks, judged when the resource is created. */
  check?: (realm: Realm, describe: string) => void,
) {
  return async (resource: OperationResource, ctx: ResourceContext): Promise<ResourceInstance> => {
    const describe = `Accounts.${kind} '${resource.metadata.name}'`;
    const realm = ctx.resolveRef(resource.realm, isRealm, () => `${describe}: 'realm'`, "Accounts.Realm");
    const blocks = realm.require(describe, needs);
    check?.(realm, describe);
    return {
      invoke: (inputs: unknown, invokeCtx?: InvokeContext) => flow({ realm, blocks, describe, invokeCtx }, inputs as Inputs),
      snapshot: () => ({}),
    } as ResourceInstance;
  };
}

/** What the first-run operations need of a realm: `administration.setup`. */
export function requireSetup(realm: Realm, describe: string): void {
  if (realm.blocks.administration?.setup) return;
  throw new RuntimeError(
    "ERR_ACCOUNTS_CAPABILITY_MISSING",
    `${describe} needs \`administration.setup\` on the realm '${realm.resourceName}', which has none.`,
  );
}
